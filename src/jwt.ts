import { createPrivateKey, type KeyObject, sign } from "node:crypto"

import { CredentialError } from "./errors"
import { type Platform } from "./types"

export type JwtAlgorithm = "ES256" | "RS256"

export type JwtClaims = Record<string, unknown>

export interface SignJwtOptions {
  algorithm: JwtAlgorithm
  key: string | KeyObject
  keyId?: string
  claims: JwtClaims
}

export interface PrivateKeyRequirements {
  platform: Platform
  field: string
  type: "ec" | "rsa"
  curve?: string
}

export function normalizePem(pem: string): string {
  return pem.replace(/\\n/g, "\n").trim()
}

export function readPrivateKey(
  pem: string,
  { platform, field, type, curve }: PrivateKeyRequirements,
): KeyObject {
  let key: KeyObject
  try {
    key = createPrivateKey(normalizePem(pem))
  } catch (error) {
    throw new CredentialError(platform, field, "not a PEM private key", {
      cause: error,
    })
  }
  if (
    key.asymmetricKeyType !== type ||
    (curve && key.asymmetricKeyDetails?.namedCurve !== curve)
  ) {
    const expected = curve ? `${type} ${curve}` : type
    throw new CredentialError(
      platform,
      field,
      `needs an ${expected} key, got ${key.asymmetricKeyType}`,
    )
  }
  return key
}

export function signJwt(options: SignJwtOptions): string {
  const header = { alg: options.algorithm, typ: "JWT", kid: options.keyId }
  const input = `${encode(header)}.${encode(options.claims)}`
  const key =
    typeof options.key === "string"
      ? createPrivateKey(normalizePem(options.key))
      : options.key
  const signature = sign(
    "sha256",
    Buffer.from(input),
    options.algorithm === "ES256" ? { key, dsaEncoding: "ieee-p1363" } : key,
  )
  return `${input}.${signature.toString("base64url")}`
}

function encode(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url")
}
