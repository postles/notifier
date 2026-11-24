import { readFileSync } from "node:fs"
import http2 from "node:http2"
import net, { type AddressInfo } from "node:net"
import { performance } from "node:perf_hooks"
import v8 from "node:v8"
import tls from "node:tls"
import { runInNewContext } from "node:vm"
import { afterEach, describe, expect, it, vi } from "vitest"

import { type Http2Event, Http2Client } from "./http2"
import {
  type FakeHttp2Server,
  type StreamHandler,
  startFakeHttp2Server,
} from "./test/http2-server"

let server: FakeHttp2Server | undefined
let client: Http2Client | undefined

const respondOk: StreamHandler = (stream) => {
  if (stream.destroyed) return
  stream.respond({ ":status": 200 })
  stream.end()
}

afterEach(async () => {
  await client?.close()
  await server?.close()
})

describe("Http2Client", () => {
  it("reconnects after the server sends GOAWAY", async () => {
    server = await startFakeHttp2Server((stream) => {
      stream.session?.goaway(0, stream.id ?? 0)
      stream.respond({ ":status": 200 })
      stream.end("ok")
    })
    client = new Http2Client({ connect: { ca: server.ca } })

    const first = await client.request(`${server.origin}/one`)
    const second = await client.request(`${server.origin}/two`)

    expect([first.status, second.status]).toEqual([200, 200])
    expect(server.sessionCount()).toBe(2)
  })

  it("re-sends requests the server refused with GOAWAY during a burst", async () => {
    let lastStreamId: number | undefined
    server = await startFakeHttp2Server((stream) => {
      if (lastStreamId === undefined) {
        lastStreamId = stream.id ?? 0
        stream.session?.goaway(0, lastStreamId)
      }
      setTimeout(() => {
        if (stream.destroyed) return
        stream.respond({ ":status": 200 })
        stream.end()
      }, 5)
    })
    const { origin, ca } = server
    const burst = new Http2Client({ connect: { ca } })
    client = burst

    const responses = await Promise.all(
      Array.from({ length: 50 }, (_, i) => burst.request(`${origin}/${i}`)),
    )

    expect(responses.map((response) => response.status)).toEqual(
      Array(50).fill(200),
    )
  })

  it("keeps a burst on a new connection within the server's stream limit", async () => {
    let open = 0
    let maxOpen = 0
    server = await startFakeHttp2Server(
      (stream) => {
        open++
        maxOpen = Math.max(maxOpen, open)
        stream.on("close", () => open--)
        setTimeout(() => {
          stream.respond({ ":status": 200 })
          stream.end()
        }, 5)
      },
      { maxConcurrentStreams: 2 },
    )
    const { origin, ca } = server
    const burst = new Http2Client({ connect: { ca }, maxConnections: 1 })
    client = burst

    const responses = await Promise.all(
      Array.from({ length: 20 }, (_, i) => burst.request(`${origin}/${i}`)),
    )

    expect(responses.map((response) => response.status)).toEqual(
      Array(20).fill(200),
    )
    expect(maxOpen).toBeLessThanOrEqual(2)
  })

  it("rejects with AbortError when the signal aborts", async () => {
    server = await startFakeHttp2Server(() => {})
    client = new Http2Client({ connect: { ca: server.ca } })
    const controller = new AbortController()

    const pending = client.request(`${server.origin}/hang`, {
      signal: controller.signal,
    })
    setTimeout(() => controller.abort(), 20)

    await expect(pending).rejects.toMatchObject({ name: "AbortError" })
  })

  it("moves streams above GOAWAY's last stream to a new session after the limit drops", async () => {
    const sessionNumbers = new Map<http2.ServerHttp2Session, number>()
    const held: (() => void)[] = []
    server = await startFakeHttp2Server(
      (stream, headers) => {
        const session = stream.session as http2.ServerHttp2Session
        if (!sessionNumbers.has(session)) {
          sessionNumbers.set(session, sessionNumbers.size + 1)
        }
        const number = sessionNumbers.get(session)
        if (headers[":path"] === "/refuse") {
          stream.close(http2.constants.NGHTTP2_REFUSED_STREAM)
          return
        }
        const reply = () => {
          if (stream.destroyed) return
          stream.respond({ ":status": 200 })
          stream.end(String(number))
        }
        if (number === 1 && headers[":path"] !== "/warm") held.push(reply)
        else reply()
      },
      { maxConcurrentStreams: 500 },
    )
    const { origin, ca } = server
    const events: Http2Event[] = []
    const pool = new Http2Client({
      connect: { ca },
      onEvent: (event) => events.push(event),
    })
    client = pool

    await pool.request(`${origin}/warm`)
    const burst = Array.from({ length: 50 }, (_, i) =>
      pool.request(`${origin}/${i}`),
    )
    await vi.waitFor(() => expect(held).toHaveLength(50))
    const [first] = sessionNumbers.keys()
    await new Promise<void>((resolve) =>
      first?.settings({ maxConcurrentStreams: 1 }, () => resolve()),
    )
    const late = await pool.request(`${origin}/late`)
    first?.goaway(0, 51)
    await vi.waitFor(() =>
      expect(events).toContainEqual({ type: "goaway", origin, code: 0 }),
    )
    for (const reply of held) reply()
    const bodies = (await Promise.all(burst)).map((response) => response.body)

    expect(late.body).toBe("2")
    expect(bodies).toEqual([...Array(25).fill("1"), ...Array(25).fill("2")])
    expect(server.sessionCount()).toBe(2)
    await expect(pool.request(`${origin}/refuse`)).rejects.toMatchObject({
      reason: "refused_stream",
      written: false,
    })
  })

  it("destroys a session whose PINGs go unanswered and opens a new one", async () => {
    server = await startFakeHttp2Server(respondOk, undefined, { proxy: true })
    let timedOutAt: number | undefined
    client = new Http2Client({
      connect: { ca: server.ca },
      pingIntervalMs: 100,
      pingTimeoutMs: 100,
      onEvent: (event) => {
        if (event.type === "ping_timeout") timedOutAt = performance.now()
      },
    })

    await client.request(`${server.origin}/first`)
    const silenced = performance.now()
    server.silence()
    await vi.waitFor(() => expect(timedOutAt).toBeDefined())
    const elapsed = (timedOutAt ?? Infinity) - silenced
    const second = await client.request(`${server.origin}/second`)

    expect(elapsed).toBeLessThan(100 + 100 + 100)
    expect(second.status).toBe(200)
    expect(server.sessionCount()).toBe(2)
  })

  it("rotates sessions after maxStreamsPerConnection without failing a request", async () => {
    const streams = new Map<http2.ServerHttp2Session, number>()
    server = await startFakeHttp2Server((stream) => {
      const session = stream.session as http2.ServerHttp2Session
      streams.set(session, (streams.get(session) ?? 0) + 1)
      respondOk(stream, {})
    })
    const { origin, ca } = server
    const events: Http2Event[] = []
    const pool = new Http2Client({
      connect: { ca },
      maxStreamsPerConnection: 100,
      onEvent: (event) => events.push(event),
    })
    client = pool

    const responses = await Promise.all(
      Array.from({ length: 1_000 }, (_, i) => pool.request(`${origin}/${i}`)),
    )

    expect(responses.map((response) => response.status)).toEqual(
      Array(1_000).fill(200),
    )
    expect(events.filter((event) => event.type === "rotate")).toHaveLength(10)
    expect(Math.max(...streams.values())).toBe(100)
  })

  it("opens maxConnections sessions for a burst and keeps each within the server's limit", async () => {
    const open = new Map<http2.ServerHttp2Session, number>()
    let maxOpen = 0
    server = await startFakeHttp2Server(
      (stream) => {
        const session = stream.session as http2.ServerHttp2Session
        const count = (open.get(session) ?? 0) + 1
        open.set(session, count)
        maxOpen = Math.max(maxOpen, count)
        stream.on("close", () => {
          open.set(session, (open.get(session) ?? 1) - 1)
        })
        setTimeout(() => respondOk(stream, {}), 20)
      },
      { maxConcurrentStreams: 10 },
    )
    const { origin, ca } = server
    const pool = new Http2Client({ connect: { ca }, maxConnections: 4 })
    client = pool

    const pending = Array.from({ length: 100 }, (_, i) =>
      pool.request(`${origin}/${i}`),
    )
    const queued = pool.stats()[origin]
    const responses = await Promise.all(pending)

    expect(queued).toEqual({ sessions: 4, streams: 0, waiting: 100 })
    expect(responses.map((response) => response.status)).toEqual(
      Array(100).fill(200),
    )
    expect(server.sessionCount()).toBe(4)
    expect(maxOpen).toBe(10)
    await vi.waitFor(() =>
      expect(pool.stats()[origin]).toEqual({
        sessions: 4,
        streams: 0,
        waiting: 0,
      }),
    )
  })

  it("closes a session left idle past idleTimeoutMs", async () => {
    server = await startFakeHttp2Server(respondOk)
    const events: Http2Event[] = []
    client = new Http2Client({
      connect: { ca: server.ca },
      idleTimeoutMs: 50,
      onEvent: (event) => events.push(event),
    })

    const types = () => events.map((event) => event.type)

    await client.request(`${server.origin}/once`)
    await vi.waitFor(() => expect(types().at(-1)).toBe("close"))

    expect(types()).toEqual(["connect", "idle_close", "close"])
    expect(client.stats()).toEqual({})
  })

  it("closes every session a cold burst opened once they go idle", async () => {
    server = await startFakeHttp2Server(respondOk)
    const { origin, ca } = server
    const events: Http2Event[] = []
    const pool = new Http2Client({
      connect: { ca },
      idleTimeoutMs: 100,
      onEvent: (event) => events.push(event),
    })
    client = pool
    const count = (type: string) =>
      events.filter((event) => event.type === type).length

    await Promise.all(
      Array.from({ length: 10 }, (_, i) => pool.request(`${origin}/${i}`)),
    )
    await vi.waitFor(() => expect(pool.stats()).toEqual({}))

    expect(count("connect")).toBe(4)
    expect(count("idle_close")).toBe(4)
  })

  it("keeps the heap flat across 100,000 requests sharing one AbortSignal", async () => {
    v8.setFlagsFromString("--expose-gc")
    const gc = runInNewContext("gc") as () => void
    server = await startFakeHttp2Server(respondOk)
    const { origin, ca } = server
    const pool = new Http2Client({ connect: { ca } })
    client = pool
    const controller = new AbortController()
    const { signal } = controller
    const batch = async () => {
      const requests = Array.from({ length: 1_000 }, (_, i) =>
        pool.request(`${origin}/${i}`, { signal }),
      )
      await Promise.all(requests)
    }

    await batch()
    gc()
    const before = process.memoryUsage().heapUsed
    for (let i = 0; i < 100; i++) await batch()
    gc()
    const after = process.memoryUsage().heapUsed

    expect(controller.signal.aborted).toBe(false)
    expect(after).toBeLessThan(before * 1.1)
  }, 120_000)

  it("rejects a burst at once with connection_failed when the server is down", async () => {
    server = await startFakeHttp2Server(respondOk)
    const { origin, ca } = server
    await server.close()
    server = undefined
    const pool = new Http2Client({ connect: { ca }, timeoutMs: 5_000 })
    client = pool

    const started = performance.now()
    const results = await Promise.allSettled(
      Array.from({ length: 200 }, (_, i) => pool.request(`${origin}/${i}`)),
    )
    const elapsed = performance.now() - started

    for (const result of results) {
      expect(result).toMatchObject({
        status: "rejected",
        reason: { reason: "connection_failed", written: false },
      })
    }
    expect(elapsed).toBeLessThan(1_000)
  })

  it("fails a session stuck in its handshake with connection_failed after connectTimeoutMs", async () => {
    const sockets: net.Socket[] = []
    const silent = net.createServer((socket) => sockets.push(socket))
    await new Promise<void>((resolve) => silent.listen(0, "127.0.0.1", resolve))
    const { port } = silent.address() as AddressInfo
    const pool = new Http2Client({ connectTimeoutMs: 100, timeoutMs: 5_000 })
    client = pool

    const started = performance.now()
    const first = pool.request(`https://127.0.0.1:${port}/one`)
    await expect(first).rejects.toMatchObject({
      reason: "connection_failed",
      written: false,
    })
    const elapsed = performance.now() - started
    const second = pool.request(`https://127.0.0.1:${port}/two`)
    await expect(second).rejects.toMatchObject({ reason: "connection_failed" })
    for (const socket of sockets) socket.destroy()
    await new Promise((resolve) => silent.close(resolve))

    expect(elapsed).toBeLessThan(1_000)
    expect(sockets).toHaveLength(2)
  })

  it("serves waiting requests on a live session when another session's handshake fails", async () => {
    server = await startFakeHttp2Server(
      (stream) => setTimeout(() => respondOk(stream, {}), 50),
      { maxConcurrentStreams: 1 },
    )
    const closed = net.createServer()
    await new Promise<void>((resolve) => closed.listen(0, "127.0.0.1", resolve))
    const { port: closedPort } = closed.address() as AddressInfo
    await new Promise((resolve) => closed.close(resolve))
    const { origin, ca } = server
    let sockets = 0
    const pool = new Http2Client({
      connect: {
        createConnection: () =>
          tls.connect({
            host: "127.0.0.1",
            port: ++sockets === 2 ? closedPort : Number(new URL(origin).port),
            ca,
            ALPNProtocols: ["h2"],
          }),
      },
    })
    client = pool
    await pool.request(`${origin}/warm`)

    const responses = await Promise.all([
      pool.request(`${origin}/a`),
      pool.request(`${origin}/b`),
    ])

    expect(sockets).toBeGreaterThanOrEqual(2)
    expect(responses.map((response) => response.status)).toEqual([200, 200])
  })

  it("keeps the client within 390 lines", () => {
    const source = readFileSync(new URL("./http2.ts", import.meta.url), "utf8")
    expect(source.trimEnd().split("\n").length).toBeLessThanOrEqual(390)
  })
})
