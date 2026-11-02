import { generateKeyPairSync, verify } from "node:crypto"
import { describe, expect, it } from "vitest"

import { JwtCache, signJwt } from "./jwt"

const decode = (part = "") =>
  JSON.parse(Buffer.from(part, "base64url").toString("utf8"))

describe("signJwt", () => {
  it("signs ES256 and RS256 tokens that crypto.verify accepts", () => {
    const pairs = {
      ES256: generateKeyPairSync("ec", { namedCurve: "P-256" }),
      RS256: generateKeyPairSync("rsa", { modulusLength: 2048 }),
    }

    for (const algorithm of ["ES256", "RS256"] as const) {
      const { privateKey, publicKey } = pairs[algorithm]
      const pem = String(privateKey.export({ type: "pkcs8", format: "pem" }))
      const key = pem.replace(/\n/g, "\\n")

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

describe("JwtCache", () => {
  it("reuses the token until the refresh window, then signs a new one", () => {
    let now = 1_700_000_000_000
    const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" })
    const cache = new JwtCache({
      algorithm: "ES256",
      key: privateKey,
      claims: (iat) => ({ iss: "team", iat }),
      lifetimeSeconds: 3600,
      refreshBeforeSeconds: 600,
      now: () => now,
    })

    const first = cache.get()
    now += 2_999_000
    const reused = cache.get()
    now += 1_000
    const refreshed = cache.get()

    expect(reused).toBe(first)
    expect(refreshed).not.toBe(first)
    expect(decode(refreshed.split(".")[1])).toEqual({
      iss: "team",
      iat: 1_700_003_000,
    })
  })
})
