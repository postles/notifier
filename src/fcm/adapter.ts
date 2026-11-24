import { type Adapter, type AdapterOptions, connectionStats } from "../adapter"
import { CredentialError, TransportError } from "../errors"
import { Http2Client } from "../http2"
import { readPrivateKey, signJwt } from "../jwt"
import {
  parseJson,
  retryAfterSeconds,
  statusFromHttp,
  toSendResult,
} from "../response"
import { type IssuedToken, TokenCache } from "../tokens"
import { buildPayload } from "./payload"
import { fcmError } from "./statuses"
import { type FcmConfig, type FcmTarget } from "./types"

export const FCM_ORIGIN = "https://fcm.googleapis.com"
export const TOKEN_URL = "https://oauth2.googleapis.com/token"

const SCOPE = "https://www.googleapis.com/auth/firebase.messaging"
const GRANT_TYPE = "urn:ietf:params:oauth:grant-type:jwt-bearer"
const ASSERTION_LIFETIME_SECONDS = 3600
const DEFAULT_ACCESS_TOKEN_LIFETIME_SECONDS = 3600
const REFRESH_BEFORE_SECONDS = 300

export interface FcmAdapterOptions extends AdapterOptions {
  tokenUrl?: string
}

export function createFcmAdapter(
  config: FcmConfig,
  options: FcmAdapterOptions = {},
): Adapter<FcmTarget> {
  const key = readPrivateKey(config.privateKey, {
    platform: "fcm",
    field: "privateKey",
    type: "rsa",
  })
  const now = options.now ?? Date.now
  const http = new Http2Client(options)
  const tokenUrl = options.tokenUrl ?? TOKEN_URL
  const project = encodeURIComponent(config.projectId)
  const origin = options.origin ?? FCM_ORIGIN
  const url = `${origin}/v1/projects/${project}/messages:send`

  const fetchToken = async (nowMs: number): Promise<IssuedToken> => {
    const issuedAt = Math.floor(nowMs / 1000)
    const assertion = signJwt({
      algorithm: "RS256",
      key,
      claims: {
        iss: config.clientEmail,
        scope: SCOPE,
        aud: tokenUrl,
        iat: issuedAt,
        exp: issuedAt + ASSERTION_LIFETIME_SECONDS,
      },
    })
    const response = await http.request(tokenUrl, {
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: GRANT_TYPE,
        assertion,
      }).toString(),
    })
    const body = parseJson(response.body)
    if (response.status === 200 && typeof body?.access_token === "string") {
      const lifetime =
        typeof body.expires_in === "number"
          ? body.expires_in
          : DEFAULT_ACCESS_TOKEN_LIFETIME_SECONDS
      const refreshBefore = Math.min(REFRESH_BEFORE_SECONDS, lifetime / 2)
      const expiresAt = issuedAt + lifetime
      return {
        token: body.access_token,
        refreshAtMs: (expiresAt - refreshBefore) * 1000,
      }
    }
    if (statusFromHttp(response.status) === "retryable") {
      throw new TransportError(
        undefined,
        `OAuth token endpoint answered ${response.status}`,
        {
          written: false,
          retryAfterSeconds: retryAfterSeconds(response, now()),
        },
      )
    }
    throw new CredentialError("fcm", "privateKey", "Google refused the account")
  }
  const tokens = new TokenCache(fetchToken, now)

  return {
    async send(target, message, { signal }) {
      let accessToken: string
      try {
        accessToken = await tokens.get()
      } catch (error) {
        if (error instanceof CredentialError) {
          return { status: "auth_error", target }
        }
        if (!(error instanceof TransportError)) throw error
        const { reason, message, retryAfterSeconds } = error
        const options = { cause: error, written: false, retryAfterSeconds }
        throw new TransportError(reason, message, options)
      }

      const response = await http.request(url, {
        headers: {
          authorization: `Bearer ${accessToken}`,
          "content-type": "application/json; charset=utf-8",
        },
        body: JSON.stringify({ message: buildPayload(target.token, message) }),
        signal,
      })
      const body = parseJson(response.body)
      const { reason, statusByReason } = fcmError(body)
      if (response.status === 401 && !reason) tokens.invalidate(accessToken)
      return toSendResult(response, {
        target,
        nowMs: now(),
        id: typeof body?.name === "string" ? body.name : undefined,
        reason,
        statusByReason,
      })
    },

    close: (closeOptions) => http.close(closeOptions),
    origin,
    stats: () => connectionStats(http),
  }
}
