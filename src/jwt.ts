import { createPrivateKey, type KeyObject, sign } from "node:crypto"

export type JwtAlgorithm = "ES256" | "RS256"

export type JwtClaims = Record<string, unknown>

const KEY_TYPES = { ES256: "ec", RS256: "rsa" } as const

export interface SignJwtOptions {
  algorithm: JwtAlgorithm
  key: string | KeyObject
  keyId?: string
  claims: JwtClaims
}

export interface JwtCacheOptions extends Omit<SignJwtOptions, "claims"> {
  claims: (issuedAt: number) => JwtClaims
  lifetimeSeconds: number
  /** Seconds before expiry at which a fresh token is signed. Defaults to 300. */
  refreshBeforeSeconds?: number
  now?: () => number
}

export function normalizePem(pem: string): string {
  return pem.replace(/\\n/g, "\n").trim()
}

export function toPrivateKey(key: string | KeyObject): KeyObject {
  return typeof key === "string" ? createPrivateKey(normalizePem(key)) : key
}

export function signJwt(options: SignJwtOptions): string {
  const header = { alg: options.algorithm, typ: "JWT", kid: options.keyId }
  const input = `${encode(header)}.${encode(options.claims)}`
  const key = signingKey(options.key, options.algorithm)
  const signature = sign(
    "sha256",
    Buffer.from(input),
    options.algorithm === "ES256" ? { key, dsaEncoding: "ieee-p1363" } : key,
  )
  return `${input}.${signature.toString("base64url")}`
}

export class JwtCache {
  private readonly options: JwtCacheOptions
  private readonly key: KeyObject
  private token?: string
  private refreshAt = 0

  constructor(options: JwtCacheOptions) {
    this.options = options
    this.key = signingKey(options.key, options.algorithm)
  }

  get(): string {
    const now = (this.options.now ?? Date.now)()
    if (this.token && now < this.refreshAt) return this.token

    const issuedAt = Math.floor(now / 1000)
    const refreshBefore = this.options.refreshBeforeSeconds ?? 300
    this.token = signJwt({
      algorithm: this.options.algorithm,
      key: this.key,
      keyId: this.options.keyId,
      claims: this.options.claims(issuedAt),
    })
    const expiresAt = issuedAt + this.options.lifetimeSeconds
    this.refreshAt = (expiresAt - refreshBefore) * 1000
    return this.token
  }
}

function signingKey(key: string | KeyObject, algorithm: JwtAlgorithm) {
  const keyObject = toPrivateKey(key)
  const actual = keyObject.asymmetricKeyType ?? keyObject.type
  if (actual !== KEY_TYPES[algorithm]) {
    throw new TypeError(
      `${algorithm} needs a "${KEY_TYPES[algorithm]}" key, got "${actual}"`,
    )
  }
  return keyObject
}

function encode(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url")
}
