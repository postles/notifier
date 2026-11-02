import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import http2 from "node:http2"
import { type AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"

export type StreamHandler = (
  stream: http2.ServerHttp2Stream,
  headers: http2.IncomingHttpHeaders,
) => void

export interface FakeHttp2Server {
  origin: string
  /** Pass as `connect.ca` so clients trust the self-signed certificate. */
  ca: string
  sessionCount(): number
  close(): Promise<void>
}

export async function startFakeHttp2Server(
  handler: StreamHandler,
  settings?: http2.Settings,
): Promise<FakeHttp2Server> {
  const { key, cert } = selfSignedCertificate()
  const server = http2.createSecureServer({ key, cert, settings })
  const sessions = new Set<http2.ServerHttp2Session>()
  let count = 0

  server.on("session", (session) => {
    count++
    sessions.add(session)
    session.on("close", () => sessions.delete(session))
  })
  server.on("stream", (stream, headers) => {
    // Clients refuse and cancel streams on purpose; tests assert on the client side.
    stream.on("error", () => {})
    handler(stream, headers)
  })

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const { port } = server.address() as AddressInfo

  return {
    origin: `https://127.0.0.1:${port}`,
    ca: cert,
    sessionCount: () => count,
    close: () =>
      new Promise((resolve) => {
        for (const session of sessions) session.destroy()
        server.close(() => resolve())
      }),
  }
}

function selfSignedCertificate(): { key: string; cert: string } {
  const dir = mkdtempSync(join(tmpdir(), "notifier-cert-"))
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
        "subjectAltName=IP:127.0.0.1",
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
