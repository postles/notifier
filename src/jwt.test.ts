import { verify } from "node:crypto"
import { describe, expect, it } from "vitest"

import { signJwt } from "./jwt"
import { testKeys } from "./test/fixtures"
import { TokenCache } from "./tokens"

const decode = (part = "") =>
  JSON.parse(Buffer.from(part, "base64url").toString("utf8"))

describe("signJwt", () => {
  it("signs ES256 and RS256 tokens that crypto.verify accepts", () => {
    const pairs = { ES256: testKeys.ec, RS256: testKeys.rsa }

    for (const algorithm of ["ES256", "RS256"] as const) {
      const { escapedPem: key, publicKey } = pairs[algorithm]

      const token = signJwt({ algorithm, key, keyId: "k1", claims: {} })
      const [header = "", payload = "", signature = ""] = token.split(".")

      const valid = verify(
        "sha256",
        Buffer.from(`${header}.${payload}`),
        { key: publicKey, dsaEncoding: "ieee-p1363" },
        Buffer.from(signature, "base64url"),
      )

      expect(decode(header)).toEqual({ alg: algorithm, typ: "JWT", kid: "k1" })
      expect(valid).toBe(true)
    }
  })
})

describe("TokenCache", () => {
  it("reuses the token until the refresh window, then signs a new one", async () => {
    let now = 1_700_000_000_000
    const sign = (nowMs: number) => {
      const iat = Math.floor(nowMs / 1000)
      return {
        token: signJwt({
          algorithm: "ES256",
          key: testKeys.ec.privateKey,
          claims: { iss: "team", iat },
        }),
        refreshAtMs: (iat + 3600 - 600) * 1000,
      }
    }
    const cache = new TokenCache(sign, () => now)

    const first = await cache.get()
    now += 2_999_000
    const reused = await cache.get()
    now += 1_000
    const refreshed = await cache.get()

    expect(reused).toBe(first)
    expect(refreshed).not.toBe(first)
    expect(decode(refreshed.split(".")[1])).toEqual({
      iss: "team",
      iat: 1_700_003_000,
    })
  })
})
