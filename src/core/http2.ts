import {
  connect,
  constants,
  type ClientHttp2Session,
  type ClientHttp2Stream,
  type IncomingHttpHeaders,
  type OutgoingHttpHeaders,
  type SecureClientSessionOptions,
} from "node:http2"

const { NGHTTP2_CANCEL, NGHTTP2_REFUSED_STREAM } = constants

const unprocessedSessionErrors = new Set([
  "ERR_HTTP2_GOAWAY_SESSION",
  "ERR_HTTP2_INVALID_SESSION",
])

export interface Http2ClientOptions {
  origin: string
  connectOptions?: SecureClientSessionOptions
  idleTimeoutMs?: number
  requestTimeoutMs?: number
}

export interface Http2Request {
  method?: string
  path: string
  headers?: OutgoingHttpHeaders
  body?: string | Uint8Array
  signal?: AbortSignal
}

export interface Http2Response {
  status: number
  headers: IncomingHttpHeaders
  body: string
}

export class Http2RequestTimeoutError extends Error {
  override readonly name = "Http2RequestTimeoutError"

  constructor(readonly timeoutMs: number) {
    super(`HTTP/2 request timed out after ${timeoutMs}ms`)
  }
}

class RefusedStreamError extends Error {
  override readonly name = "RefusedStreamError"

  constructor(cause: unknown) {
    super("HTTP/2 stream was refused before the server processed it", {
      cause,
    })
  }
}

export class Http2Client {
  private session: ClientHttp2Session | undefined
  private connecting: Promise<ClientHttp2Session> | undefined
  private active = 0
  private waiting: Array<() => void> = []
  private closed = false

  constructor(private readonly options: Http2ClientOptions) {}

  private get requestTimeoutMs(): number {
    return this.options.requestTimeoutMs ?? 30_000
  }

  async request(request: Http2Request): Promise<Http2Response> {
    try {
      return await this.attempt(request)
    } catch (error) {
      if (!(error instanceof RefusedStreamError)) throw error
      return this.attempt(request)
    }
  }

  async close(): Promise<void> {
    this.closed = true
    this.wakeAll()
    const session =
      this.session ?? (await this.connecting?.catch(() => undefined))
    this.session = undefined
    if (session && !session.closed) {
      await new Promise<void>((resolve) => session.close(resolve))
    }
  }

  private async attempt(request: Http2Request): Promise<Http2Response> {
    const session = await this.acquire(request.signal)
    try {
      return await this.dispatch(session, request)
    } finally {
      this.active--
      this.wakeAll()
    }
  }

  private async acquire(signal?: AbortSignal): Promise<ClientHttp2Session> {
    for (;;) {
      if (this.closed) throw new Error("Http2Client is closed")
      signal?.throwIfAborted()
      const session = await this.connect()
      const limit = session.remoteSettings.maxConcurrentStreams ?? 100
      if (this.active < limit) {
        this.active++
        return session
      }
      await new Promise<void>((resolve) => this.waiting.push(resolve))
    }
  }

  private wakeAll(): void {
    for (const wake of this.waiting.splice(0)) wake()
  }

  private connect(): Promise<ClientHttp2Session> {
    const current = this.session
    if (current && !current.closed && !current.destroyed) {
      return Promise.resolve(current)
    }
    this.connecting ??= this.open().finally(() => {
      this.connecting = undefined
    })
    return this.connecting
  }

  private open(): Promise<ClientHttp2Session> {
    const timeoutMs = this.requestTimeoutMs
    return new Promise((resolve, reject) => {
      const session = connect(this.options.origin, this.options.connectOptions)
      const timer = setTimeout(
        () => session.destroy(new Http2RequestTimeoutError(timeoutMs)),
        timeoutMs,
      )
      const detach = () => {
        clearTimeout(timer)
        if (this.session === session) this.session = undefined
        this.wakeAll()
      }
      session.once("remoteSettings", () => {
        clearTimeout(timer)
        this.session = session
        resolve(session)
      })
      session.on("remoteSettings", () => this.wakeAll())
      session.on("error", (error) => {
        detach()
        reject(error)
      })
      session.once("goaway", () => {
        detach()
        session.close()
      })
      session.once("close", () => {
        detach()
        reject(new Error("HTTP/2 session closed before it was ready"))
      })
      session.setTimeout(this.options.idleTimeoutMs ?? 60_000, () =>
        session.close(),
      )
    })
  }

  private dispatch(
    session: ClientHttp2Session,
    request: Http2Request,
  ): Promise<Http2Response> {
    const timeoutMs = this.requestTimeoutMs
    return new Promise((resolve, reject) => {
      let stream: ClientHttp2Stream
      try {
        stream = session.request(
          {
            ":method": request.method ?? "POST",
            ":path": request.path,
            ...request.headers,
          },
          { signal: request.signal },
        )
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code
        reject(
          code && unprocessedSessionErrors.has(code)
            ? new RefusedStreamError(error)
            : error,
        )
        return
      }

      const chunks: Buffer[] = []
      let headers: IncomingHttpHeaders = {}
      let failure: unknown
      let ended = false
      let timedOut = false

      stream.setTimeout(timeoutMs, () => {
        timedOut = true
        stream.close(NGHTTP2_CANCEL)
      })
      stream.on("response", (responseHeaders) => {
        headers = responseHeaders
      })
      stream.on("data", (chunk: Buffer) => chunks.push(chunk))
      stream.on("end", () => {
        ended = true
      })
      stream.on("error", (error) => {
        failure = error
      })
      stream.on("close", () => {
        if (timedOut) {
          reject(new Http2RequestTimeoutError(timeoutMs))
        } else if (request.signal?.aborted) {
          reject(request.signal.reason)
        } else if (stream.rstCode === NGHTTP2_REFUSED_STREAM) {
          reject(new RefusedStreamError(failure))
        } else if (failure !== undefined || !ended) {
          reject(
            failure ??
              new Error(`HTTP/2 stream closed with code ${stream.rstCode}`),
          )
        } else {
          resolve({
            status: Number(headers[":status"]),
            headers,
            body: Buffer.concat(chunks).toString("utf8"),
          })
        }
      })
      stream.end(request.body)
    })
  }
}
