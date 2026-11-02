import { setTimeout } from "node:timers/promises"
import { describe, expect, it } from "vitest"
import { apns, fcm } from "./core/targets"
import { createTestClient } from "./testing"

describe("createTestClient", () => {
  it("records every send and returns scripted results", async () => {
    const client = createTestClient()
    const busy = apns("busy-token")
    client.script(busy, {
      status: "retryable",
      reason: "transport_error",
      retryAfter: 30,
    })

    const results = await client.send([busy, fcm("fresh-token")], {
      title: "Hello",
    })

    expect(client.sends).toEqual([
      { target: busy, message: { title: "Hello" } },
      { target: fcm("fresh-token"), message: { title: "Hello" } },
    ])
    expect(results).toEqual([
      {
        status: "retryable",
        reason: "transport_error",
        retryAfter: 30,
        target: busy,
      },
      { status: "sent", id: "test-1", target: fcm("fresh-token") },
    ])
  })

  it("never runs more than `concurrency` sends at once in sendStream", async () => {
    let running = 0
    let peak = 0
    const client = createTestClient({
      respond: async () => {
        running++
        peak = Math.max(peak, running)
        await setTimeout(5)
        running--
        return { status: "sent", id: "stream" }
      },
    })
    const items = Array.from({ length: 20 }, (_, index) => ({
      target: fcm(`token-${index}`),
      message: { title: "Hello" },
    }))

    const results = []
    for await (const result of client.sendStream(items, { concurrency: 3 })) {
      results.push(result)
    }

    expect(results).toHaveLength(20)
    expect(peak).toBe(3)
  })
})
