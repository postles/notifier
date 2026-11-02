import { type KeyObject } from "node:crypto"

import { type Http2Client } from "../http2"
import { signJwt, toPrivateKey } from "../jwt"
import { type FcmConfig, type FcmServiceAccount } from "../types"
import { isRecord, parseJson, retryAfterSeconds } from "./response"

export const TOKEN_URL = "https://oauth2.googleapis.com/token"

const SCOPE = "https://www.googleapis.com/auth/firebase.messaging"
const GRANT_TYPE = "urn:ietf:params:oauth:grant-type:jwt-bearer"
const ASSERTION_LIFETIME_SECONDS = 3600
const REFRESH_BEFORE_SECONDS = 300

/** The service account could not be used: it is malformed, or Google refused it. */
export class FcmCredentialError extends Error {
  override readonly name = "FcmCredentialError"
  /** HTTP status of the token endpoint, when Google refused the account. */
  readonly status?: number

  constructor(message: string, options?: ErrorOptions & { status?: number }) {
    super(message, options)
    this.status = options?.status
  }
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

export interface ServiceAccountKey extends FcmServiceAccount {
  key: KeyObject
}

export function readServiceAccount(
  serviceAccount: FcmConfig["serviceAccount"],
): ServiceAccountKey {
  let fields: unknown = serviceAccount
  if (typeof serviceAccount === "string") {
    try {
      fields = JSON.parse(serviceAccount)
    } catch (error) {
      throw new FcmCredentialError("Service account JSON is not valid JSON", {
        cause: error,
      })
    }
  }
  if (!isRecord(fields)) {
    throw new FcmCredentialError("Service account must be an object")
  }
  const projectId = fields.projectId ?? fields.project_id
  const clientEmail = fields.clientEmail ?? fields.client_email
  const privateKey = fields.privateKey ?? fields.private_key
  if (
    typeof projectId !== "string" ||
    typeof clientEmail !== "string" ||
    typeof privateKey !== "string"
  ) {
    throw new FcmCredentialError(
      "Service account needs a project id, client email and private key",
    )
  }

  let key: KeyObject
  try {
    key = toPrivateKey(privateKey)
  } catch (error) {
    throw new FcmCredentialError(
      "Service account private key is not a PEM key",
      {
        cause: error,
      },
    )
  }
  if (key.asymmetricKeyType !== "rsa") {
    throw new FcmCredentialError(
      `Service account private key must be RSA, got "${key.asymmetricKeyType}"`,
    )
  }
  return { projectId, clientEmail, privateKey, key }
}

/** Caches one OAuth access token and shares a single refresh between concurrent callers. */
export class AccessTokens {
  private current?: { token: string; refreshAt: number }
  private pending?: Promise<string>

  constructor(
    private readonly account: ServiceAccountKey,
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
      key: this.account.key,
      claims: {
        iss: this.account.clientEmail,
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
    const detail = body?.error_description ?? body?.error ?? response.body
    throw new FcmCredentialError(
      `Google refused the service account (${response.status}): ${detail}`,
      { status: response.status },
    )
  }
}
