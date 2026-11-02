import { describe, expectTypeOf, it } from "vitest"
import type { PushResult, Reason } from "./result"
import type { ApnsTarget } from "./targets"

describe("PushResult", () => {
  it("narrows on status", () => {
    const result = { status: "rejected" } as PushResult<ApnsTarget>

    expectTypeOf(result.target).toEqualTypeOf<ApnsTarget>()
    if (result.status === "sent") {
      expectTypeOf(result.id).toEqualTypeOf<string>()
    } else {
      expectTypeOf(result).not.toHaveProperty("id")
      expectTypeOf(result.reason).toEqualTypeOf<Reason<"apns">>()
    }
    if (result.status === "retryable") {
      expectTypeOf(result.retryAfter).toEqualTypeOf<number | undefined>()
    }
  })
})
