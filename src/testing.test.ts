import { describe, expect, it } from "vitest"

import { apns, fcm } from "./targets"
import { createTestClient } from "./testing"

describe("createTestClient", () => {
  it("uses the latest matching respond script and records every send", async () => {
    const push = createTestClient()
    push.respond("a", { status: "retryable", reason: "TooManyRequests" })
    push.respond("a", { status: "invalid_token", reason: "BadDeviceToken" })

    const results = await push.send([apns("a"), apns("b")], { title: "Hi" })

    expect(results.map((result) => result.status)).toEqual([
      "invalid_token",
      "sent",
    ])
    expect(push.sends.map((send) => send.target)).toEqual([
      apns("a"),
      apns("b"),
    ])
  })

  it("records the request each service would receive", async () => {
    const push = createTestClient()

    await push.send([fcm("android"), apns("abc123")], {
      title: "Hi",
      data: { orderId: 42 },
    })

    expect(push.sends.map((send) => send.request)).toEqual([
      {
        headers: { "content-type": "application/json; charset=utf-8" },
        body: {
          message: expect.objectContaining({
            token: "android",
            notification: { title: "Hi" },
            data: { orderId: "42" },
            android: { priority: "HIGH" },
            apns: {
              headers: { "apns-push-type": "alert", "apns-priority": "10" },
              payload: { aps: { alert: { title: "Hi" } } },
            },
          }),
        },
      },
      {
        headers: {
          "apns-topic": "com.example.app",
          "apns-push-type": "alert",
          "apns-priority": "10",
        },
        body: { orderId: 42, aps: { alert: { title: "Hi" } } },
      },
    ])
  })
})
