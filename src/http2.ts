import http2 from "node:http2"

import { type TransportReason } from "./types"

export const DEFAULT_REQUEST_TIMEOUT_MS = 30_000

export interface Http2ClientOptions {
  /** TLS and HTTP/2 settings passed to `http2.connect`, e.g. `ca` for a test server. */
  connect?: http2.SecureClientSessionOptions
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

interface Origin {
  session?: http2.ClientHttp2Session
  active: number
  waiters: Array<() => void>
}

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

  async request(
    url: string | URL,
    request: Http2Request = {},
  ): Promise<Http2Response> {
    request.signal?.throwIfAborted()
    const { origin, pathname, search } = new URL(url)
    const state = this.origin(origin)
    await this.acquire(state, request.signal)
    const headers = {
      ...request.headers,
      ":method": request.method ?? "POST",
      ":path": pathname + search,
    }
    try {
      return await this.send(origin, headers, request)
    } finally {
      this.release(state)
    }
  }

  async close(): Promise<void> {
    const sessions = [...this.origins.values()].flatMap((state) =>
      state.session ? [state.session] : [],
    )
    this.origins.clear()
    await Promise.all(
      sessions.map(
        (session) => new Promise<void>((resolve) => session.close(resolve)),
      ),
    )
  }

  private origin(origin: string): Origin {
    let state = this.origins.get(origin)
    if (!state) {
      state = { active: 0, waiters: [] }
      this.origins.set(origin, state)
    }
    return state
  }

  private session(origin: string): http2.ClientHttp2Session {
    const state = this.origin(origin)
    const existing = state.session
    if (existing && !existing.closed && !existing.destroyed) return existing

    const session = http2.connect(origin, this.connectOptions)
    const drop = () => {
      if (state.session === session) state.session = undefined
    }
    session.on("goaway", drop)
    session.on("error", drop)
    session.on("close", drop)
    state.session = session
    return session
  }

  private limit(state: Origin): number {
    const remote = state.session?.remoteSettings.maxConcurrentStreams
    return Math.max(1, Math.min(this.maxConcurrentStreams, remote ?? Infinity))
  }

  private async acquire(state: Origin, signal?: AbortSignal): Promise<void> {
    if (state.active < this.limit(state)) {
      state.active++
      return
    }
    await new Promise<void>((resolve, reject) => {
      const onAbort = () => {
        state.waiters.splice(state.waiters.indexOf(waiter), 1)
        reject(signal?.reason)
      }
      const waiter = () => {
        signal?.removeEventListener("abort", onAbort)
        resolve()
      }
      state.waiters.push(waiter)
      signal?.addEventListener("abort", onAbort, { once: true })
    })
  }

  private release(state: Origin): void {
    const next = state.waiters.shift()
    if (next) next()
    else state.active--
  }

  private open(
    origin: string,
    headers: http2.OutgoingHttpHeaders,
    signal?: AbortSignal,
  ): http2.ClientHttp2Stream {
    try {
      return this.session(origin).request(headers, { signal })
    } catch (error) {
      if (!isClosedSessionError(error)) throw error
      this.origin(origin).session = undefined
      return this.session(origin).request(headers, { signal })
    }
  }

  private send(
    origin: string,
    headers: http2.OutgoingHttpHeaders,
    request: Http2Request,
  ): Promise<Http2Response> {
    return new Promise((resolve, reject) => {
      const stream = this.open(origin, headers, request.signal)
      const chunks: Buffer[] = []
      let response: http2.IncomingHttpHeaders | undefined

      const finish = () => {
        if (!response) return
        resolve({
          status: Number(response[":status"]),
          headers: response,
          body: Buffer.concat(chunks).toString("utf8"),
        })
      }

      stream.setTimeout(request.timeoutMs ?? this.timeoutMs, () => {
        reject(new DOMException("HTTP/2 request timed out", "TimeoutError"))
        stream.close(http2.constants.NGHTTP2_CANCEL)
      })
      stream.on("response", (headers) => {
        response = headers
      })
      stream.on("data", (chunk: Buffer) => chunks.push(chunk))
      stream.on("end", finish)
      stream.on("error", reject)
      stream.on("close", () => {
        if (stream.rstCode === http2.constants.NGHTTP2_NO_ERROR) finish()
        reject(streamClosedError(stream.rstCode))
      })
      stream.end(request.body)
    })
  }
}

const CONNECTION_FAILED = [
  "econnrefused",
  "ehostunreach",
  "enetunreach",
  "eai_again",
]

const RESET = [
  "econnreset",
  "epipe",
  "socket hang up",
  "stream closed",
  "err_http2_stream_error",
  "err_http2_session_error",
  "err_http2_invalid_session",
]

function isClosedSessionError(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code
  return (
    code === "ERR_HTTP2_GOAWAY_SESSION" || code === "ERR_HTTP2_INVALID_SESSION"
  )
}

function streamClosedError(rstCode: number): Error {
  const refused = rstCode === http2.constants.NGHTTP2_REFUSED_STREAM
  const error = new Error(`HTTP/2 stream closed with code ${rstCode}`)
  return Object.assign(error, {
    code: refused ? "NGHTTP2_REFUSED_STREAM" : "ERR_HTTP2_STREAM_ERROR",
  })
}

/** Maps a transport failure to a retryable reason, or `undefined` when it is not one. */
export function classifyTransportError(
  error: unknown,
): TransportReason | undefined {
  if (!(error instanceof Error) || error.name === "AbortError") return undefined
  if (error.name === "TimeoutError") return "timeout"
  const code = String((error as { code?: unknown }).code ?? "")
  const text = `${code} ${error.message}`.toLowerCase()
  const has = (patterns: string[]) => patterns.some((p) => text.includes(p))
  if (text.includes("refused_stream")) return "refused_stream"
  if (text.includes("goaway")) return "goaway"
  if (has(["timeout", "etimedout"])) return "timeout"
  if (has(CONNECTION_FAILED)) return "connection_failed"
  if (has(RESET)) return "reset"
  return undefined
}
