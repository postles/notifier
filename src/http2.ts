import http2 from "node:http2"

import { TransportError } from "./errors"

export const DEFAULT_REQUEST_TIMEOUT_MS = 30_000

const { NGHTTP2_REFUSED_STREAM } = http2.constants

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

export interface Http2ClientOptions {
  /** TLS and HTTP/2 settings passed to `http2.connect`, e.g. `ca` for a test server. */
  connect?: http2.SecureClientSessionOptions
  /** Limit for the whole request, including time spent waiting for a stream. */
  timeoutMs?: number
  /** Upper bound on streams per session; the server's own limit also applies. */
  maxConcurrentStreams?: number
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
  session: http2.ClientHttp2Session
  ready: Promise<void>
}

interface Origin {
  connection?: Connection
  active: number
  waiters: Set<() => void>
}

const lastStreamIds = new WeakMap<http2.ClientHttp2Session, number>()

export class Http2Client {
  private readonly origins = new Map<string, Origin>()
  private readonly connectOptions: http2.SecureClientSessionOptions
  private readonly timeoutMs: number
  private readonly maxConcurrentStreams: number

  constructor(options: Http2ClientOptions = {}) {
    this.connectOptions = options.connect ?? {}
    this.timeoutMs = options.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS
    this.maxConcurrentStreams = options.maxConcurrentStreams ?? Infinity
  }

  /** Sends one request, re-sending it once if the server refused it unprocessed. */
  async request(
    url: string | URL,
    request: Http2Request = {},
  ): Promise<Http2Response> {
    const timeout = AbortSignal.timeout(request.timeoutMs ?? this.timeoutMs)
    const signal = request.signal
      ? AbortSignal.any([request.signal, timeout])
      : timeout
    const { origin, pathname, search } = new URL(url)
    const headers = {
      ...request.headers,
      ":method": request.method ?? "POST",
      ":path": pathname + search,
    }
    const attempt = () => this.attempt(origin, headers, request.body, signal)

    try {
      return await attempt().catch((error: unknown) => {
        if (isRefused(error)) return attempt()
        throw error
      })
    } catch (error) {
      if (!timeout.aborted || request.signal?.aborted) throw error
      throw new TransportError("timeout", "HTTP/2 request timed out", {
        cause: error,
      })
    }
  }

  async close(): Promise<void> {
    const sessions = [...this.origins.values()].flatMap((state) =>
      state.connection ? [state.connection.session] : [],
    )
    this.origins.clear()
    await Promise.all(
      sessions.map(
        (session) => new Promise<void>((resolve) => session.close(resolve)),
      ),
    )
  }

  private async attempt(
    origin: string,
    headers: http2.OutgoingHttpHeaders,
    body: string | Uint8Array | undefined,
    signal: AbortSignal,
  ): Promise<Http2Response> {
    signal.throwIfAborted()
    const state = this.origin(origin)
    const session = await this.acquire(state, origin, signal)
    try {
      return await exchange(session, headers, body, signal)
    } finally {
      this.release(state)
    }
  }

  private origin(origin: string): Origin {
    let state = this.origins.get(origin)
    if (!state) {
      state = { active: 0, waiters: new Set() }
      this.origins.set(origin, state)
    }
    return state
  }

  private connection(state: Origin, origin: string): Connection {
    const current = state.connection
    if (current && isOpen(current.session)) return current

    const session = http2.connect(origin, this.connectOptions)
    const ready = new Promise<void>((resolve, reject) => {
      session.once("remoteSettings", () => resolve())
      session.once("error", (error) => reject(toTransportError(error)))
      session.once("close", () =>
        reject(new TransportError("reset", "HTTP/2 session closed")),
      )
    })
    ready.catch(() => {})

    const drop = () => {
      if (state.connection?.session === session) state.connection = undefined
    }
    session.on("goaway", (_code: number, lastStreamId: number) => {
      lastStreamIds.set(session, lastStreamId)
      drop()
    })
    session.on("error", drop)
    session.on("close", drop)
    state.connection = { session, ready }
    return state.connection
  }

  private async acquire(
    state: Origin,
    origin: string,
    signal: AbortSignal,
  ): Promise<http2.ClientHttp2Session> {
    while (true) {
      const { session, ready } = this.connection(state, origin)
      await abortable(ready, signal)
      if (!isOpen(session)) continue
      if (state.active < this.limit(session)) {
        state.active++
        return session
      }
      await this.waitForSlot(state, signal)
    }
  }

  private limit(session: http2.ClientHttp2Session): number {
    const remote = session.remoteSettings.maxConcurrentStreams ?? Infinity
    return Math.max(1, Math.min(this.maxConcurrentStreams, remote))
  }

  private waitForSlot(state: Origin, signal: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      signal.throwIfAborted()
      const wake = () => {
        signal.removeEventListener("abort", onAbort)
        resolve()
      }
      const onAbort = () => {
        state.waiters.delete(wake)
        reject(signal.reason)
      }
      state.waiters.add(wake)
      signal.addEventListener("abort", onAbort, { once: true })
    })
  }

  private release(state: Origin): void {
    state.active--
    const [next] = state.waiters
    if (!next) return
    state.waiters.delete(next)
    next()
  }
}

function exchange(
  session: http2.ClientHttp2Session,
  headers: http2.OutgoingHttpHeaders,
  body: string | Uint8Array | undefined,
  signal: AbortSignal,
): Promise<Http2Response> {
  return new Promise((resolve, reject) => {
    const stream = session.request(headers, { signal })
    const chunks: Buffer[] = []
    let response: http2.IncomingHttpHeaders | undefined
    let failure: Error | undefined

    stream.on("response", (received) => {
      response = received
    })
    stream.on("data", (chunk: Buffer) => chunks.push(chunk))
    stream.on("end", () => {
      if (!response) return
      resolve({
        status: Number(response[":status"]),
        headers: response,
        body: Buffer.concat(chunks).toString("utf8"),
      })
    })
    stream.on("error", (error) => {
      failure = error
    })
    stream.on("close", () => {
      reject(streamError(stream, failure, lastStreamIds.get(session)))
    })
    stream.end(body)
  })
}

function streamError(
  stream: http2.ClientHttp2Stream,
  failure: Error | undefined,
  lastStreamId: number | undefined,
): Error {
  if (failure?.name === "AbortError") return failure
  const unprocessed =
    lastStreamId !== undefined && (stream.id ?? Infinity) > lastStreamId
  if (stream.rstCode === NGHTTP2_REFUSED_STREAM || unprocessed) {
    return new TransportError("refused_stream", "HTTP/2 stream was refused", {
      cause: failure,
    })
  }
  if (failure) return toTransportError(failure)
  const message = `HTTP/2 stream closed with code ${stream.rstCode}`
  return new TransportError("reset", message)
}

function toTransportError(error: Error): Error {
  const code = (error as NodeJS.ErrnoException).code ?? ""
  if (CONNECTION_FAILED.has(code)) {
    return new TransportError("connection_failed", error.message, {
      cause: error,
    })
  }
  if (RESET.has(code)) {
    return new TransportError("reset", error.message, { cause: error })
  }
  return error
}

function isRefused(error: unknown): boolean {
  return error instanceof TransportError && error.reason === "refused_stream"
}

function isOpen(session: http2.ClientHttp2Session): boolean {
  return !session.closed && !session.destroyed
}

function abortable(promise: Promise<void>, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted()
    const onAbort = () => reject(signal.reason)
    signal.addEventListener("abort", onAbort, { once: true })
    promise
      .then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", onAbort))
  })
}
