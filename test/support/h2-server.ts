import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import {
  constants,
  createSecureServer,
  type IncomingHttpHeaders,
  type OutgoingHttpHeaders,
  type ServerHttp2Session,
} from "node:http2"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"

export interface RecordedRequest {
  headers: IncomingHttpHeaders
  body: string
}

export interface ReplayResponse {
  status: number
  headers?: OutgoingHttpHeaders
  body?: string
}

export type ReplayHandler = (
  request: RecordedRequest,
) => ReplayResponse | Promise<ReplayResponse>

export interface H2TestServer {
  origin: string
  cert: string
  requests: RecordedRequest[]
  readonly sessionCount: number
  goaway(): Promise<void>
  close(): Promise<void>
}

function selfSignedCert(): { key: string; cert: string } {
  const dir = mkdtempSync(join(tmpdir(), "notifier-h2-"))
  const keyPath = join(dir, "key.pem")
  const certPath = join(dir, "cert.pem")
  try {
    execFileSync(
      "openssl",
      [
        "req",
        "-x509",
        "-newkey",
        "ec",
        "-pkeyopt",
        "ec_paramgen_curve:prime256v1",
        "-nodes",
        "-days",
        "1",
        "-subj",
        "/CN=localhost",
        "-addext",
        "subjectAltName=DNS:localhost,IP:127.0.0.1",
        "-keyout",
        keyPath,
        "-out",
        certPath,
      ],
      { stdio: "ignore" },
    )
    return {
      key: readFileSync(keyPath, "utf8"),
      cert: readFileSync(certPath, "utf8"),
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

export async function startH2Server(
  handler: ReplayHandler = () => ({ status: 200 }),
): Promise<H2TestServer> {
  const { key, cert } = selfSignedCert()
  const server = createSecureServer({ key, cert })
  const sessions = new Set<ServerHttp2Session>()
  const requests: RecordedRequest[] = []
  let sessionCount = 0

  server.on("session", (session) => {
    sessionCount++
    sessions.add(session)
    session.on("close", () => sessions.delete(session))
  })
  server.on("stream", (stream, headers) => {
    const chunks: Buffer[] = []
    stream.on("data", (chunk: Buffer) => chunks.push(chunk))
    stream.on("end", () => {
      const request = { headers, body: Buffer.concat(chunks).toString("utf8") }
      requests.push(request)
      void Promise.resolve(handler(request)).then((response) => {
        stream.respond({ ":status": response.status, ...response.headers })
        stream.end(response.body)
      })
    })
  })

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const { port } = server.address() as AddressInfo

  return {
    origin: `https://127.0.0.1:${port}`,
    cert,
    requests,
    get sessionCount() {
      return sessionCount
    },
    goaway() {
      const closed = [...sessions].map(
        (session) =>
          new Promise<void>((resolve) => session.once("close", resolve)),
      )
      for (const session of sessions) session.goaway(constants.NGHTTP2_NO_ERROR)
      return Promise.all(closed).then(() => undefined)
    },
    async close() {
      for (const session of sessions) session.destroy()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    },
  }
}
