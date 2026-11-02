import { createPrivateKey, sign, type KeyObject } from "node:crypto"
import type { JsonValue } from "./message"

export type JwtAlgorithm = "ES256" | "RS256"

export interface SignJwtOptions {
  algorithm: JwtAlgorithm
  key: KeyObject | string
  header?: Record<string, JsonValue>
  claims: Record<string, JsonValue>
}

export interface JwtCacheOptions extends Omit<SignJwtOptions, "claims"> {
  claims: (issuedAt: number) => Record<string, JsonValue>
  refreshAfterSeconds: number
  now?: () => number
}

export interface JwtCache {
  token(): string
  reset(): void
}

function encode(value: object): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url")
}

function privateKey(key: KeyObject | string): KeyObject {
  return typeof key === "string" ? createPrivateKey(key) : key
}

export function signJwt(options: SignJwtOptions): string {
  const key = privateKey(options.key)
  const input = `${encode({ ...options.header, alg: options.algorithm })}.${encode(options.claims)}`
  const signature = sign(
    "sha256",
    Buffer.from(input),
    options.algorithm === "ES256" ? { key, dsaEncoding: "ieee-p1363" } : key,
  )
  return `${input}.${signature.toString("base64url")}`
}

export function createJwtCache(options: JwtCacheOptions): JwtCache {
  const { claims, refreshAfterSeconds, now = Date.now } = options
  const key = privateKey(options.key)
  let cached: { token: string; issuedAt: number } | undefined

  return {
    token() {
      const issuedAt = Math.floor(now() / 1000)
      if (!cached || issuedAt - cached.issuedAt >= refreshAfterSeconds) {
        cached = {
          token: signJwt({
            algorithm: options.algorithm,
            key,
            header: options.header,
            claims: claims(issuedAt),
          }),
          issuedAt,
        }
      }
      return cached.token
    },
    reset() {
      cached = undefined
    },
  }
}
