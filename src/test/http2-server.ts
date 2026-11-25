import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import http2 from "node:http2"
import net, { type AddressInfo } from "node:net"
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
  /** Drops everything clients send on their open connections; needs `proxy`. */
  silence(): void
  /** Sends GOAWAY on every open session and lets their streams finish. */
  goaway(): void
  close(): Promise<void>
}

export interface ListenOptions {
  host?: string
  port?: number
  tls?: { key: string; cert: string }
}

export interface FakeHttp2ServerOptions extends ListenOptions {
  /** Routes clients through a TCP proxy so `silence()` can drop their bytes. */
  proxy?: boolean
}

export async function startFakeHttp2Server(
  handler: StreamHandler,
  settings?: http2.Settings,
  options: FakeHttp2ServerOptions = {},
): Promise<FakeHttp2Server> {
  const { host = "127.0.0.1", port: listenPort = 0 } = options
  const { key, cert } = options.tls ?? selfSignedCertificate()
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

  await new Promise<void>((resolve) => server.listen(listenPort, host, resolve))
  const { port } = server.address() as AddressInfo
  const proxy = options.proxy ? await startProxy(port) : undefined

  return {
    origin: `https://${host}:${proxy?.port ?? port}`,
    ca: cert,
    sessionCount: () => count,
    silence: () => {
      if (!proxy) throw new Error("silence() needs the proxy option")
      proxy.silence()
    },
    goaway: () => {
      for (const session of sessions) session.close()
    },
    close: async () => {
      await proxy?.close()
      await new Promise<void>((resolve) => {
        for (const session of sessions) session.destroy()
        server.close(() => resolve())
      })
    },
  }
}

async function startProxy(target: number) {
  const silenced = new WeakSet<net.Socket>()
  const sockets = new Set<net.Socket>()
  const proxy = net.createServer((client) => {
    const upstream = net.connect(target, "127.0.0.1")
    for (const socket of [client, upstream]) {
      sockets.add(socket)
      socket.on("error", () => {})
      socket.on("close", () => {
        sockets.delete(socket)
        client.destroy()
        upstream.destroy()
      })
    }
    client.on("data", (chunk) => {
      if (!silenced.has(client)) upstream.write(chunk)
    })
    upstream.pipe(client)
  })
  await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve))

  return {
    port: (proxy.address() as AddressInfo).port,
    silence: () => {
      for (const socket of sockets) silenced.add(socket)
    },
    close: () =>
      new Promise<void>((resolve) => {
        for (const socket of sockets) socket.destroy()
        proxy.close(() => resolve())
      }),
  }
}

export function selfSignedCertificate(altNames = ["IP:127.0.0.1"]): {
  key: string
  cert: string
} {
  const dir = mkdtempSync(join(tmpdir(), "push-cert-"))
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
        `subjectAltName=${altNames.join(",")}`,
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
