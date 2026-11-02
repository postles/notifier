import { describe, expect, it } from "vitest"

import { apns } from "./targets"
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
})
