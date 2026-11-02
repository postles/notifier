import { generateKeyPairSync } from "node:crypto"
import { describe, expect, it } from "vitest"
import { createJwtCache } from "./jwt"

describe("createJwtCache", () => {
  it("reuses the token until the refresh age", () => {
    const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" })
    let now = 1_700_000_000_000
    const cache = createJwtCache({
      algorithm: "ES256",
      key: privateKey,
      header: { kid: "KEY123" },
      claims: (iat) => ({ iss: "TEAM123", iat }),
      refreshAfterSeconds: 1200,
      now: () => now,
    })

    const first = cache.token()
    now += 1_199_000
    expect(cache.token()).toBe(first)
    now += 1_000
    expect(cache.token()).not.toBe(first)
  })
})
