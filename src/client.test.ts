import { describe, expect, it } from "vitest"

import { type Adapter } from "./adapter"
import { createClient, createPushClient } from "./client"
import { apns, fcm, web } from "./targets"
import { type PushTarget } from "./types"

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
      { status: "rejected", reason: "not_configured", target },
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
        onResult: () => {
          throw new Error("logger down")
        },
      },
    )

    const results = await client.send([apns("a")], { title: "Hi" })

    expect(results).toEqual([{ status: "sent", target: apns("a") }])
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

    expect(first.value).toEqual({ status: "sent", target: apns("a") })
  })
})
