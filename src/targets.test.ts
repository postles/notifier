import { describe, expect, it } from "vitest"

import { detectPlatform, resolveTarget } from "./targets"

describe("token detection", () => {
  it("sends hex tokens of any length and case to APNs", () => {
    for (const token of ["a".repeat(64), "b".repeat(160), "ABCDEF09"]) {
      expect(detectPlatform(token)).toBe("apns")
      expect(resolveTarget(token)).toEqual({ platform: "apns", token })
    }
  })

  it("sends an FCM-shaped token to FCM", () => {
    const token = "abc123:APA91b-foo_bar"
    expect(detectPlatform(token)).toBe("fcm")
    expect(resolveTarget(token)).toEqual({ platform: "fcm", token })
  })

  it("sends an ADM prefix to ADM regardless of case", () => {
    for (const token of [
      "amzn1.adm-registration.v3.xyz",
      "AMZN1.ADM-registration.v3.xyz",
    ]) {
      expect(detectPlatform(token)).toBe("adm")
      expect(resolveTarget(token)).toEqual({ platform: "adm", token })
    }
  })
})
