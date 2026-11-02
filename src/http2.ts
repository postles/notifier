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
  /** Limit for the whole request, including the wait for a new connection's settings. */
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
  session: http2.ClientHttp2Session
  /** Settles on the server's first SETTINGS, so node:http2 queues streams at its limit. */
  ready: Promise<void>
}

const lastStreamIds = new WeakMap<http2.ClientHttp2Session, number>()

export class Http2Client {
  private readonly connections = new Map<string, Connection>()
  private readonly connectOptions: http2.SecureClientSessionOptions
  private readonly timeoutMs: number

  constructor(options: Http2ClientOptions = {}) {
    this.connectOptions = options.connect ?? {}
    this.timeoutMs = options.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS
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
    const attempt = async () => {
      const { session, ready } = this.connection(origin)
      await abortable(ready, signal)
      if (!isOpen(session)) {
        throw new TransportError("refused_stream", "HTTP/2 session closed")
      }
      return exchange(session, headers, request.body, signal)
    }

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
    const sessions = [...this.connections.values()].map((c) => c.session)
    this.connections.clear()
    await Promise.all(
      sessions.map(
        (session) => new Promise<void>((resolve) => session.close(resolve)),
      ),
    )
  }

  private connection(origin: string): Connection {
    const current = this.connections.get(origin)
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
      if (this.connections.get(origin)?.session === session) {
        this.connections.delete(origin)
      }
    }
    session.on("goaway", (_code: number, lastStreamId: number) => {
      lastStreamIds.set(session, lastStreamId)
      drop()
    })
    session.on("error", drop)
    session.on("close", drop)
    const connection = { session, ready }
    this.connections.set(origin, connection)
    return connection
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
