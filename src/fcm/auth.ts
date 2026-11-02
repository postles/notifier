import { type KeyObject } from "node:crypto"

import { type Http2Client } from "../http2"
import { signJwt, toPrivateKey } from "../jwt"
import { parseJson, retryAfterSeconds } from "./response"

export const TOKEN_URL = "https://oauth2.googleapis.com/token"

const SCOPE = "https://www.googleapis.com/auth/firebase.messaging"
const GRANT_TYPE = "urn:ietf:params:oauth:grant-type:jwt-bearer"
const ASSERTION_LIFETIME_SECONDS = 3600
const REFRESH_BEFORE_SECONDS = 300

/** The service account could not be used: it is malformed, or Google refused it. */
export class FcmCredentialError extends Error {
  override readonly name = "FcmCredentialError"
}

/** The token endpoint answered 429 or 5xx, so the account may still be valid. */
export class TokenEndpointUnavailable extends Error {
  override readonly name = "TokenEndpointUnavailable"
  readonly retryAfter?: number

  constructor(status: number, retryAfter?: number) {
    super(`OAuth token endpoint answered ${status}`)
    this.retryAfter = retryAfter
  }
}

export function signingKey(privateKey: string): KeyObject {
  let key: KeyObject
  try {
    key = toPrivateKey(privateKey)
  } catch (error) {
    throw new FcmCredentialError("privateKey is not a PEM key", {
      cause: error,
    })
  }
  if (key.asymmetricKeyType !== "rsa") {
    throw new FcmCredentialError(
      `privateKey must be RSA, got "${key.asymmetricKeyType}"`,
    )
  }
  return key
}

/** Caches one OAuth access token and shares a single refresh between concurrent callers. */
export class AccessTokens {
  private current?: { token: string; refreshAt: number }
  private pending?: Promise<string>

  constructor(
    private readonly clientEmail: string,
    private readonly key: KeyObject,
    private readonly http: Http2Client,
    private readonly tokenUrl: string,
    private readonly now: () => number,
  ) {}

  async get(): Promise<string> {
    if (this.current && this.now() < this.current.refreshAt) {
      return this.current.token
    }
    this.pending ??= this.fetch().finally(() => {
      this.pending = undefined
    })
    return this.pending
  }

  invalidate(token: string): void {
    if (this.current?.token === token) this.current = undefined
  }

  private async fetch(): Promise<string> {
    const issuedAt = Math.floor(this.now() / 1000)
    const assertion = signJwt({
      algorithm: "RS256",
      key: this.key,
      claims: {
        iss: this.clientEmail,
        scope: SCOPE,
        aud: this.tokenUrl,
        iat: issuedAt,
        exp: issuedAt + ASSERTION_LIFETIME_SECONDS,
      },
    })
    const response = await this.http.request(this.tokenUrl, {
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: GRANT_TYPE,
        assertion,
      }).toString(),
    })
    const body = parseJson(response.body)

    if (response.status === 200 && typeof body?.access_token === "string") {
      const expiresIn =
        typeof body.expires_in === "number" ? body.expires_in : 3600
      const refreshBefore = Math.min(REFRESH_BEFORE_SECONDS, expiresIn / 2)
      this.current = {
        token: body.access_token,
        refreshAt: issuedAt * 1000 + (expiresIn - refreshBefore) * 1000,
      }
      return body.access_token
    }
    if (response.status === 429 || response.status >= 500) {
      throw new TokenEndpointUnavailable(
        response.status,
        retryAfterSeconds(response.headers, this.now()),
      )
    }
    throw new FcmCredentialError("Google refused the service account")
  }
}
