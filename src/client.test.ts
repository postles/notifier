import { describe, expect, it } from "vitest"

import { type Adapter } from "./adapter"
import { createClient, createPushClient } from "./client"
import { apns, fcm, web } from "./targets"

const delayed = (ms: number): Adapter => ({
  async send(target) {
    await new Promise((resolve) => setTimeout(resolve, ms))
    return { status: "sent", target }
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
})
