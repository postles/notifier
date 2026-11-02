import http2 from "node:http2"
import { performance } from "node:perf_hooks"

import { TransportError } from "./errors"

export const DEFAULT_REQUEST_TIMEOUT_MS = 30_000
export const DEFAULT_QUEUE_TIMEOUT_MS = 30_000
export const DEFAULT_MAX_CONNECTIONS = 4
export const DEFAULT_PING_INTERVAL_MS = 30_000
export const DEFAULT_PING_TIMEOUT_MS = 5_000
export const DEFAULT_IDLE_TIMEOUT_MS = 5 * 60_000
export const DEFAULT_MAX_STREAMS_PER_CONNECTION = 2 ** 29
export const DEFAULT_CLOSE_TIMEOUT_MS = 10_000
export const ASSUMED_MAX_CONCURRENT_STREAMS = 100

const { NGHTTP2_CANCEL, NGHTTP2_REFUSED_STREAM } = http2.constants

const CONNECTION_FAILED = new Set([
  "ECONNREFUSED",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "EAI_AGAIN",
  "ETIMEDOUT",
])

const RESET = new Set([
  "ECONNRESET",
  "EPIPE",
  "ERR_HTTP2_STREAM_ERROR",
  "ERR_HTTP2_STREAM_CANCEL",
  "ERR_HTTP2_SESSION_ERROR",
])

const SESSION_GONE = new Set([
  "ERR_HTTP2_INVALID_SESSION",
  "ERR_HTTP2_GOAWAY_SESSION",
])

export interface Http2ClientOptions {
  /** TLS and HTTP/2 settings passed to `http2.connect`, e.g. `ca` for a test server. */
  connect?: http2.SecureClientSessionOptions
  /** Limit for a request once it has a stream; waiting for a free stream has its own limit. */
  timeoutMs?: number
  /** Limit for waiting until a session has a free stream. */
  queueTimeoutMs?: number
  /** Sessions opened per origin when every open one is full. */
  maxConnections?: number
  /** Time without traffic before a session is checked with a PING. */
  pingIntervalMs?: number
  /** Time a PING may go unanswered before its session is destroyed. */
  pingTimeoutMs?: number
  /** Time without streams before a session is closed. */
  idleTimeoutMs?: number
  /** Streams after which a session is retired, well before it runs out of stream IDs. */
  maxStreamsPerConnection?: number
  onEvent?: (event: Http2Event) => void
}

export type Http2Event =
  | { type: "connect"; origin: string }
  | { type: "settings"; origin: string; maxConcurrentStreams: number }
  | { type: "goaway"; origin: string; code: number }
  | {
      type: "ping_timeout" | "idle_close" | "rotate" | "close"
      origin: string
    }

export interface Http2OriginStats {
  sessions: number
  /** Streams in flight, including ones reserved for a request about to start. */
  streams: number
  waiting: number
}

export interface Http2CloseOptions {
  /** Time in-flight streams get to finish before their sessions are destroyed. */
  timeoutMs?: number
}

export interface Http2Request {
  method?: string
  headers?: http2.OutgoingHttpHeaders
  body?: string | Uint8Array
  timeoutMs?: number
  signal?: AbortSignal
}

export interface Http2Response {
  status: number
  headers: http2.IncomingHttpHeaders
  body: string
}

interface Connection {
  origin: Origin
  session: http2.ClientHttp2Session
  ready: boolean
  retired: boolean
  maxStreams: number
  active: number
  opened: number
  lastStreamId?: number
  lastUsed: number
  lastSeen: number
  pinging: boolean
  timer?: NodeJS.Timeout
  due: number
  done: Promise<void>
  markDone: () => void
  error?: Error
}

interface Waiter {
  settled: boolean
  resolve(connection: Connection): void
  reject(error: unknown): void
}

interface Origin {
  name: string
  connections: Set<Connection>
  waiters: Waiter[]
  waiting: number
}

export class Http2Client {
  private readonly origins = new Map<string, Origin>()
  private readonly connectOptions: http2.SecureClientSessionOptions
  private readonly timeoutMs: number
  private readonly queueTimeoutMs: number
  private readonly maxConnections: number
  private readonly pingIntervalMs: number
  private readonly pingTimeoutMs: number
  private readonly idleTimeoutMs: number
  private readonly maxStreamsPerConnection: number
  private readonly onEvent?: (event: Http2Event) => void
  private closing = false

  constructor(options: Http2ClientOptions = {}) {
    this.connectOptions = options.connect ?? {}
    this.timeoutMs = options.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS
    this.queueTimeoutMs = options.queueTimeoutMs ?? DEFAULT_QUEUE_TIMEOUT_MS
    this.maxConnections = options.maxConnections ?? DEFAULT_MAX_CONNECTIONS
    this.pingIntervalMs = options.pingIntervalMs ?? DEFAULT_PING_INTERVAL_MS
    this.pingTimeoutMs = options.pingTimeoutMs ?? DEFAULT_PING_TIMEOUT_MS
    this.idleTimeoutMs = options.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS
    this.maxStreamsPerConnection =
      options.maxStreamsPerConnection ?? DEFAULT_MAX_STREAMS_PER_CONNECTION
    this.onEvent = options.onEvent
  }

  /** Sends one request, re-sending it once if the server refused it unprocessed. */
  async request(
    url: string | URL,
    request: Http2Request = {},
  ): Promise<Http2Response> {
    const { origin, pathname, search } = new URL(url)
    const headers = {
      ...request.headers,
      ":method": request.method ?? "POST",
      ":path": pathname + search,
    }
    const timeoutMs = request.timeoutMs ?? this.timeoutMs
    const attempt = async () => {
      const connection = await this.acquire(origin, request.signal)
      return this.exchange(
        connection,
        headers,
        request.body,
        timeoutMs,
        request.signal,
      )
    }

    return attempt().catch((error: unknown) => {
      if (isRefused(error)) return attempt()
      throw error
    })
  }

  stats(): Record<string, Http2OriginStats> {
    const stats: Record<string, Http2OriginStats> = {}
    for (const [name, origin] of this.origins) {
      let streams = 0
      for (const connection of origin.connections) streams += connection.active
      stats[name] = {
        sessions: origin.connections.size,
        streams,
        waiting: origin.waiting,
      }
    }
    return stats
  }

  /** Stops new requests and lets in-flight streams finish, destroying sessions after `timeoutMs`. */
  async close(options: Http2CloseOptions = {}): Promise<void> {
    this.closing = true
    const connections: Connection[] = []
    for (const origin of this.origins.values()) {
      this.rejectWaiters(origin, closedError())
      connections.push(...origin.connections)
    }
    for (const connection of connections) this.retire(connection)
    const timer = setTimeout(() => {
      for (const { session } of connections) session.destroy()
    }, options.timeoutMs ?? DEFAULT_CLOSE_TIMEOUT_MS)
    await Promise.all(connections.map((connection) => connection.done))
    clearTimeout(timer)
  }

  private acquire(name: string, signal?: AbortSignal): Promise<Connection> {
    if (this.closing) return Promise.reject(closedError())
    if (signal?.aborted) return Promise.reject(signal.reason)
    const origin = this.origins.get(name) ?? emptyOrigin(name)
    this.origins.set(name, origin)
    const free = origin.waiting === 0 ? pick(origin) : undefined
    if (free) {
      this.reserve(free)
      return Promise.resolve(free)
    }

    return new Promise((resolve, reject) => {
      const settle = () => {
        waiter.settled = true
        if (--origin.waiting === 0) origin.waiters.length = 0
        clearTimeout(timer)
        signal?.removeEventListener("abort", onAbort)
        this.forgetIfEmpty(origin)
      }
      const waiter: Waiter = {
        settled: false,
        resolve: (connection) => {
          settle()
          resolve(connection)
        },
        reject: (error) => {
          settle()
          reject(error)
        },
      }
      const onAbort = () => waiter.reject(signal?.reason)
      const timer = setTimeout(() => {
        const message = "Timed out waiting for a free HTTP/2 stream"
        const error = new TransportError("timeout", message, { written: false })
        waiter.reject(error)
      }, this.queueTimeoutMs)
      signal?.addEventListener("abort", onAbort, { once: true })
      origin.waiters.push(waiter)
      origin.waiting++
      this.pump(origin)
    })
  }

  private async exchange(
    connection: Connection,
    headers: http2.OutgoingHttpHeaders,
    body: string | Uint8Array | undefined,
    timeoutMs: number,
    signal: AbortSignal | undefined,
  ): Promise<Http2Response> {
    let stream: http2.ClientHttp2Stream | undefined
    let timer: NodeJS.Timeout | undefined
    let onAbort: (() => void) | undefined
    try {
      return await new Promise<Http2Response>((resolve, reject) => {
        signal?.throwIfAborted()
        const opened = open(connection.session, headers)
        stream = opened
        const chunks: Buffer[] = []
        let response: http2.IncomingHttpHeaders | undefined
        let failure: Error | undefined
        let done = false
        const cancel = (error: unknown) => {
          reject(error)
          opened.close(NGHTTP2_CANCEL)
        }

        timer = setTimeout(() => {
          const written = opened.id !== undefined
          const message = "HTTP/2 request timed out"
          cancel(new TransportError("timeout", message, { written }))
        }, timeoutMs)
        onAbort = () => cancel(signal?.reason)
        signal?.addEventListener("abort", onAbort, { once: true })

        opened.on("response", (received) => {
          response = received
        })
        opened.on("data", (chunk: Buffer) => chunks.push(chunk))
        opened.on("end", () => {
          if (!response) return
          done = true
          resolve({
            status: Number(response[":status"]),
            headers: response,
            body: Buffer.concat(chunks).toString("utf8"),
          })
        })
        opened.on("error", (error) => {
          failure = error
        })
        opened.on("close", () => {
          this.release(connection)
          if (done) return
          if (isOutOfStreams(failure)) this.retire(connection, "rotate")
          reject(streamError(opened, failure, connection.lastStreamId))
        })
        opened.end(body)
      })
    } finally {
      clearTimeout(timer)
      if (onAbort) signal?.removeEventListener("abort", onAbort)
      if (!stream) this.release(connection)
    }
  }

  private pump(origin: Origin): void {
    while (origin.waiting > 0) {
      const connection = pick(origin)
      if (!connection) break
      const waiter = nextWaiter(origin)
      this.reserve(connection)
      waiter.resolve(connection)
    }
    if (this.closing || origin.waiting === 0) return

    let live = 0
    let expected = 0
    for (const connection of origin.connections) {
      if (connection.retired) continue
      live++
      if (!connection.ready) expected += connection.maxStreams
    }
    while (origin.waiting > expected && live < this.maxConnections) {
      expected += this.connect(origin).maxStreams
      live++
    }
  }

  private connect(origin: Origin): Connection {
    const session = http2.connect(origin.name, this.connectOptions)
    const now = performance.now()
    let markDone = () => {}
    const done = new Promise<void>((resolve) => (markDone = resolve))
    const connection: Connection = {
      origin,
      session,
      ready: false,
      retired: false,
      maxStreams: ASSUMED_MAX_CONCURRENT_STREAMS,
      active: 0,
      opened: 0,
      lastUsed: now,
      lastSeen: now,
      pinging: false,
      due: Infinity,
      done,
      markDone,
    }
    origin.connections.add(connection)

    session.on("connect", () => {
      this.emit({ type: "connect", origin: origin.name })
      this.schedule(connection)
    })
    session.on("remoteSettings", (settings: http2.Settings) => {
      const maxConcurrentStreams =
        settings.maxConcurrentStreams ?? ASSUMED_MAX_CONCURRENT_STREAMS
      connection.maxStreams = maxConcurrentStreams
      connection.ready = true
      this.emit({ type: "settings", origin: origin.name, maxConcurrentStreams })
      this.pump(origin)
    })
    session.on("goaway", (code: number, lastStreamId: number) => {
      connection.lastStreamId = lastStreamId
      this.emit({ type: "goaway", origin: origin.name, code })
      this.retire(connection)
      this.pump(origin)
    })
    session.on("error", (error: Error) => {
      connection.error = error
    })
    session.on("close", () => this.closed(connection))
    return connection
  }

  private closed(connection: Connection): void {
    const { origin } = connection
    if (!origin.connections.delete(connection)) return
    clearTimeout(connection.timer)
    connection.markDone()
    this.emit({ type: "close", origin: origin.name })
    if (!connection.ready && origin.connections.size === 0) {
      const message = "HTTP/2 session closed"
      const error = connection.error
        ? toTransportError(connection.error, false)
        : new TransportError("reset", message, { written: false })
      this.rejectWaiters(origin, error)
    } else {
      this.pump(origin)
    }
    this.forgetIfEmpty(origin)
  }

  private reserve(connection: Connection): void {
    connection.active++
    connection.opened++
    connection.lastUsed = connection.lastSeen = performance.now()
    if (connection.opened >= this.maxStreamsPerConnection) {
      this.retire(connection, "rotate")
    }
  }

  private release(connection: Connection): void {
    connection.active--
    connection.lastUsed = connection.lastSeen = performance.now()
    if (connection.active > 0) {
      this.pump(connection.origin)
    } else if (connection.retired) {
      this.finish(connection)
    } else {
      this.schedule(connection)
      this.pump(connection.origin)
    }
  }

  private retire(connection: Connection, type?: "rotate" | "idle_close"): void {
    if (connection.retired) return
    connection.retired = true
    if (type) this.emit({ type, origin: connection.origin.name })
    if (connection.active === 0) this.finish(connection)
  }

  private finish(connection: Connection): void {
    connection.session.close()
    this.closed(connection)
  }

  private schedule(connection: Connection): void {
    if (connection.retired) return
    const { active, lastSeen, lastUsed, pinging } = connection
    const pingDue = pinging ? Infinity : lastSeen + this.pingIntervalMs
    const idleDue = active === 0 ? lastUsed + this.idleTimeoutMs : Infinity
    const due = Math.min(pingDue, idleDue)
    if (due >= connection.due) return
    clearTimeout(connection.timer)
    connection.due = due
    const delay = Math.max(0, due - performance.now())
    connection.timer = setTimeout(() => this.check(connection), delay)
    connection.timer.unref()
  }

  private check(connection: Connection): void {
    connection.due = Infinity
    if (connection.retired || connection.session.destroyed) return
    const now = performance.now()
    if (
      connection.active === 0 &&
      now - connection.lastUsed >= this.idleTimeoutMs
    ) {
      this.retire(connection, "idle_close")
      return
    }
    if (now - connection.lastSeen >= this.pingIntervalMs) this.ping(connection)
    this.schedule(connection)
  }

  private ping(connection: Connection): void {
    const { session, origin } = connection
    connection.pinging = true
    const timer = setTimeout(() => {
      this.emit({ type: "ping_timeout", origin: origin.name })
      session.destroy()
      this.closed(connection)
    }, this.pingTimeoutMs)
    timer.unref()
    session.ping((error) => {
      clearTimeout(timer)
      connection.pinging = false
      if (error) return
      connection.lastSeen = performance.now()
      this.schedule(connection)
    })
  }

  private rejectWaiters(origin: Origin, error: unknown): void {
    while (origin.waiting > 0) nextWaiter(origin).reject(error)
  }

  private forgetIfEmpty(origin: Origin): void {
    if (origin.connections.size > 0 || origin.waiting > 0) return
    if (this.origins.get(origin.name) !== origin) return
    this.origins.delete(origin.name)
  }

  private emit(event: Http2Event): void {
    try {
      this.onEvent?.(event)
    } catch {
      // A throwing listener must not take the session down with it.
    }
  }
}

function emptyOrigin(name: string): Origin {
  return { name, connections: new Set(), waiters: [], waiting: 0 }
}

function pick(origin: Origin): Connection | undefined {
  let best: Connection | undefined
  let bestFree = 0
  for (const connection of origin.connections) {
    if (!connection.ready || connection.retired) continue
    const free = connection.maxStreams - connection.active
    if (free > bestFree) {
      best = connection
      bestFree = free
    }
  }
  return best
}

function nextWaiter(origin: Origin): Waiter {
  let waiter = origin.waiters.shift()
  while (waiter?.settled) waiter = origin.waiters.shift()
  if (!waiter) throw new Error("HTTP/2 waiter count is out of sync")
  return waiter
}

function open(
  session: http2.ClientHttp2Session,
  headers: http2.OutgoingHttpHeaders,
): http2.ClientHttp2Stream {
  try {
    return session.request(headers)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? ""
    if (!SESSION_GONE.has(code)) throw error
    throw new TransportError("refused_stream", "HTTP/2 session closed", {
      cause: error,
      written: false,
    })
  }
}

function streamError(
  stream: http2.ClientHttp2Stream,
  failure: Error | undefined,
  lastStreamId: number | undefined,
): Error {
  const unprocessed =
    lastStreamId !== undefined && (stream.id ?? Infinity) > lastStreamId
  if (
    stream.rstCode === NGHTTP2_REFUSED_STREAM ||
    unprocessed ||
    isOutOfStreams(failure)
  ) {
    return new TransportError("refused_stream", "HTTP/2 stream was refused", {
      cause: failure,
      written: false,
    })
  }
  const written = stream.id !== undefined
  if (failure) return toTransportError(failure, written)
  const message = `HTTP/2 stream closed with code ${stream.rstCode}`
  return new TransportError("reset", message, { written })
}

function toTransportError(error: Error, written: boolean): Error {
  const code = (error as NodeJS.ErrnoException).code ?? ""
  if (CONNECTION_FAILED.has(code)) {
    return new TransportError("connection_failed", error.message, {
      cause: error,
      written,
    })
  }
  if (RESET.has(code)) {
    return new TransportError("reset", error.message, { cause: error, written })
  }
  return error
}

function closedError(): TransportError {
  return new TransportError("refused_stream", "HTTP/2 client is closed", {
    written: false,
  })
}

function isOutOfStreams(error: Error | undefined): boolean {
  const code = (error as NodeJS.ErrnoException | undefined)?.code
  return code === "ERR_HTTP2_OUT_OF_STREAMS"
}

function isRefused(error: unknown): boolean {
  return error instanceof TransportError && error.reason === "refused_stream"
}
