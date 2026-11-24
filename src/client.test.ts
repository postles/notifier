import http2 from "node:http2"
import { afterEach, describe, expect, it, vi } from "vitest"

import { type Adapter } from "./adapter"
import { createClient, createPushClient } from "./client"
import { createFcmAdapter, type FcmAdapterOptions } from "./fcm/adapter"
import { observe } from "./hooks"
import { leaseAdapter } from "./pool"
import { apns, fcm, web } from "./targets"
import { serveJson, testKeys } from "./test/fixtures"
import {
  type FakeHttp2Server,
  type StreamHandler,
  startFakeHttp2Server,
} from "./test/http2-server"
import { type PushTarget } from "./types"

vi.mock("./hooks", { spy: true })

const fcmConfig = {
  projectId: "demo-project",
  clientEmail: "sender@demo-project.iam.gserviceaccount.com",
  privateKey: testKeys.rsa.escapedPem,
}

let server: FakeHttp2Server | undefined

afterEach(async () => {
  await server?.close()
  server = undefined
})

const fcmAdapter = (
  { origin, ca }: FakeHttp2Server,
  options: Omit<FcmAdapterOptions, "connect" | "origin" | "tokenUrl"> = {},
) =>
  createFcmAdapter(fcmConfig, {
    ...options,
    connect: { ca },
    origin,
    tokenUrl: `${origin}/token`,
  })

const answerToken =
  (handle: StreamHandler): StreamHandler =>
  (stream, headers) => {
    if (headers[":path"] !== "/token") return handle(stream, headers)
    stream.respond({ ":status": 200 })
    stream.end(JSON.stringify({ access_token: "token", expires_in: 3600 }))
  }

const delayed = (ms: number): Adapter => ({
  async send(target) {
    await new Promise((resolve) => setTimeout(resolve, ms))
    return { status: "sent", target }
  },
  async close() {},
})

const throwing = (error: Error): Adapter => ({
  async send() {
    throw error
  },
  async close() {},
})

describe("createPushClient", () => {
  it("returns one result per target in input order", async () => {
    const client = createClient({ apns: delayed(20), fcm: delayed(0) })
    const targets = [apns("a"), fcm("b"), apns("c"), fcm("d")]

    const results = await client.send(targets, { title: "Hi" })

    expect(results.map((result) => result.target)).toEqual(targets)
  })

  it("returns not_configured for an unconfigured platform", async () => {
    const client = createPushClient({})
    const target = web({
      endpoint: "https://push.example/1",
      keys: { p256dh: "p", auth: "a" },
    })

    await expect(client.send([target], { title: "Hi" })).resolves.toEqual([
      {
        status: "rejected",
        reason: "not_configured",
        target,
        durationMs: 0,
      },
    ])
  })

  it("rejects instead of reporting retryable for a non-transport error", async () => {
    const error = new TypeError(
      "Cannot read properties of undefined (reading 'timeout')",
    )
    const client = createClient({ apns: throwing(error) })

    await expect(client.send([apns("a")], { title: "Hi" })).rejects.toBe(error)
  })

  it("resolves send() when an onResult hook throws", async () => {
    const client = createClient(
      { apns: delayed(0) },
      {
        hooks: {
          onResult: () => {
            throw new Error("logger down")
          },
        },
      },
    )

    const results = await client.send([apns("a")], { title: "Hi" })

    expect(results).toMatchObject([{ status: "sent", target: apns("a") }])
  })

  it("stops sending further targets after a send throws", async () => {
    let sent = 0
    const client = createClient({
      apns: {
        async send() {
          sent++
          throw new Error("boom")
        },
        async close() {},
      },
    })
    const targets = Array.from({ length: 300 }, (_, i) => apns(String(i)))

    await expect(client.send(targets, { title: "Hi" })).rejects.toThrow("boom")
    await new Promise((resolve) => setTimeout(resolve, 10))

    expect(sent).toBeLessThan(targets.length)
  })

  it("rejects send() when the signal is aborted", async () => {
    const client = createClient({ apns: delayed(0) })
    const controller = new AbortController()
    controller.abort()

    await expect(
      client.send([apns("a")], { title: "Hi" }, { signal: controller.signal }),
    ).rejects.toMatchObject({ name: "AbortError" })
  })

  it("sendStream keeps at most `concurrency` sends in flight and pulls lazily", async () => {
    let inFlight = 0
    let maxInFlight = 0
    let pulled = 0
    const client = createClient({
      apns: {
        async send(target) {
          inFlight++
          maxInFlight = Math.max(maxInFlight, inFlight)
          await new Promise((resolve) => setTimeout(resolve, 5))
          inFlight--
          return { status: "sent", target }
        },
        async close() {},
      },
    })
    function* targets(): Generator<PushTarget> {
      for (let i = 0; i < 20; i++) {
        pulled++
        yield apns(String(i))
      }
    }

    const stream = client.sendStream(targets(), {}, { concurrency: 2 })
    for await (const result of stream) {
      expect(result.status).toBe("sent")
      break
    }

    expect(maxInFlight).toBe(2)
    expect(pulled).toBeLessThanOrEqual(4)
  })

  it("sendStream yields finished results while the source is idle", async () => {
    let resume = () => {}
    const idle = new Promise<void>((resolve) => {
      resume = resolve
    })
    async function* targets(): AsyncGenerator<PushTarget> {
      yield apns("a")
      await idle
      yield apns("b")
    }
    const client = createClient({ apns: delayed(0) })
    const stream = client.sendStream(targets(), {})[Symbol.asyncIterator]()

    const first = await stream.next()
    resume()
    await stream.return?.()

    expect(first.value).toMatchObject({ status: "sent", target: apns("a") })
  })

  it("does not call observe when no hooks are set", async () => {
    vi.mocked(observe).mockClear()
    const client = createClient({ apns: delayed(0) })

    await client.send([apns("a"), apns("b")], { title: "Hi" })

    expect(observe).not.toHaveBeenCalled()
  })

  it("reports uncertain for a timeout after the write and retryable for a refused stream", async () => {
    const handler = answerToken((stream) => {
      const chunks: Buffer[] = []
      stream.on("data", (chunk: Buffer) => chunks.push(chunk))
      stream.on("end", () => {
        const body = Buffer.concat(chunks).toString("utf8")
        if (body.includes("refused")) {
          stream.close(http2.constants.NGHTTP2_REFUSED_STREAM)
        }
      })
    })
    server = await startFakeHttp2Server(handler)
    const client = createClient({
      fcm: fcmAdapter(server, { timeoutMs: 500 }),
    })

    const results = await client.send([fcm("stalled"), fcm("refused")], {})
    await client.close()

    expect(results).toMatchObject([
      { status: "uncertain", reason: "timeout" },
      { status: "retryable", reason: "refused_stream" },
    ])
  })

  it("reports retryable with retryAfterSeconds when the FCM token endpoint answers 503", async () => {
    const json = await serveJson(() => ({
      status: 503,
      headers: { "retry-after": "7" },
    }))
    server = json
    const client = createClient({ fcm: fcmAdapter(json) })

    const [result] = await client.send([fcm("a")], {})
    await client.close()

    expect(result).toMatchObject({ status: "retryable", retryAfterSeconds: 7 })
  })

  it("close({ timeoutMs }) resolves waiting sends as retryable and in-flight ones as uncertain", async () => {
    let arrived = () => {}
    const inFlight = new Promise<void>((resolve) => (arrived = resolve))
    const handler = answerToken(() => arrived())
    server = await startFakeHttp2Server(handler, { maxConcurrentStreams: 1 })
    const client = createClient({
      fcm: fcmAdapter(server, { maxConnections: 1 }),
    })

    const sending = client.send([fcm("a"), fcm("b"), fcm("c")], {})
    await inFlight
    await client.close({ timeoutMs: 50 })

    expect(await sending).toMatchObject([
      { status: "uncertain" },
      { status: "retryable" },
      { status: "retryable" },
    ])
  })

  it("passes a 429's Retry-After through and sends the next push without waiting", async () => {
    let sends = 0
    const json = await serveJson(({ path }) => {
      if (path === "/token") {
        return { status: 200, body: { access_token: "t", expires_in: 3600 } }
      }
      sends++
      if (sends > 1) return { status: 200, body: { name: "m" } }
      return { status: 429, headers: { "retry-after": "2" } }
    })
    server = json
    const client = createClient({ fcm: fcmAdapter(json) })

    const [throttled] = await client.send([fcm("a")], {})
    const [next] = await client.send([fcm("b")], {})
    await client.close()

    expect(throttled).toMatchObject({
      status: "retryable",
      retryAfterSeconds: 2,
    })
    expect(next?.status).toBe("sent")
    expect(next?.durationMs).toBeLessThan(1_000)
  })

  it("keeps parallel sends from two clients on one shared adapter within the stream limit", async () => {
    let open = 0
    let maxOpen = 0
    const handler = answerToken((stream) => {
      open++
      maxOpen = Math.max(maxOpen, open)
      stream.on("close", () => open--)
      stream.resume()
      stream.on("end", () => {
        setTimeout(() => {
          if (stream.destroyed) return
          stream.respond({ ":status": 200 })
          stream.end("{}")
        }, 10)
      })
    })
    const shared = await startFakeHttp2Server(handler, {
      maxConcurrentStreams: 2,
    })
    server = shared
    const create = () => fcmAdapter(shared, { maxConnections: 2 })
    const leases = [1, 2].map(() => leaseAdapter("fcm", fcmConfig, create))
    const targets = Array.from({ length: 10 }, (_, i) => fcm(`device-${i}`))

    const results = await Promise.all(
      leases.map(({ adapter }) =>
        createClient({ fcm: adapter }).send(targets, {}),
      ),
    )
    for (const lease of leases) await lease.release()

    expect(leases[0]?.adapter).toBe(leases[1]?.adapter)
    expect(results.flat().map((result) => result.status)).toEqual(
      Array(20).fill("sent"),
    )
    expect(maxOpen).toBeLessThanOrEqual(2 * 2)
  })
})
