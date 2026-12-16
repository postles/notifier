import { type Adapter, type AdapterOptions } from "../adapter"
import { CredentialError } from "../errors"
import { Http2Client } from "../http2"
import { readPrivateKey, signJwt } from "../jwt"
import { bearerToken, readAccessToken } from "../oauth"
import { parseJson, toSendResult } from "../response"
import { type IssuedToken, TokenCache } from "../tokens"
import { encodeBody } from "./payload"
import { fcmError } from "./statuses"
import { type FcmConfig, type FcmTarget } from "./types"

export const FCM_ORIGIN = "https://fcm.googleapis.com"
export const TOKEN_URL = "https://oauth2.googleapis.com/token"

const SCOPE = "https://www.googleapis.com/auth/firebase.messaging"
const GRANT_TYPE = "urn:ietf:params:oauth:grant-type:jwt-bearer"
const ASSERTION_LIFETIME_SECONDS = 3600

export const SEND_HEADERS = {
  "content-type": "application/json; charset=utf-8",
}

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
  const url = `${options.origin ?? FCM_ORIGIN}/v1/projects/${project}/messages:send`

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
    return readAccessToken(response, nowMs, refused)
  }
  const tokens = new TokenCache(fetchToken, now)
  const refused = (detail: string) =>
    new CredentialError(
      "fcm",
      "privateKey",
      `Google refused the account (${detail})`,
    )

  return {
    async send(target, message, { signal }) {
      const accessToken = await bearerToken(tokens, target)
      if (typeof accessToken !== "string") return accessToken

      const response = await http.request(url, {
        headers: { ...SEND_HEADERS, authorization: `Bearer ${accessToken}` },
        body: encodeBody(target.token, message, now()),
        signal,
      })
      const body = parseJson(response.body)
      const { reason, detail, statusByReason } = fcmError(body)
      if (response.status === 401 && !reason) tokens.invalidate(accessToken)
      return toSendResult(response, {
        target,
        nowMs: now(),
        id: typeof body?.name === "string" ? body.name : undefined,
        reason,
        detail,
        statusByReason,
      })
    },

    close: (closeOptions) => http.close(closeOptions),
    stats: () => http.stats(),
  }
}
