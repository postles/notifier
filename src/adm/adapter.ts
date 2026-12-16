import { type Adapter, type AdapterOptions } from "../adapter"
import { CredentialError } from "../errors"
import { HttpsClient } from "../https"
import { bearerToken, readAccessToken } from "../oauth"
import { header, toSendResult } from "../response"
import { type IssuedToken, TokenCache } from "../tokens"
import { encodeBody } from "./payload"
import { ADM_STATUS, ADM_STATUS_BY_HTTP, admReason } from "./statuses"
import { type AdmConfig, type AdmTarget } from "./types"

export const ADM_ORIGIN = "https://api.amazon.com"

const TOKEN_PATH = "/auth/O2/token"
const SCOPE = "messaging:push"

export const SEND_HEADERS = {
  "content-type": "application/json",
  accept: "application/json",
  "x-amzn-type-version": "com.amazon.device.messaging.ADMMessage@1.0",
  "x-amzn-accept-type": "com.amazon.device.messaging.ADMSendResult@1.0",
}

export function createAdmAdapter(
  config: AdmConfig,
  options: AdapterOptions = {},
): Adapter<AdmTarget> {
  for (const field of ["clientId", "clientSecret"] as const) {
    if (!config[field]) throw new CredentialError("adm", field, "is empty")
  }
  const now = options.now ?? Date.now
  const origin = options.origin ?? ADM_ORIGIN
  const http = new HttpsClient(options)

  // https://developer.amazon.com/docs/adm/request-access-token.html
  const fetchToken = async (nowMs: number): Promise<IssuedToken> => {
    const response = await http.request(origin + TOKEN_PATH, {
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "client_credentials",
        scope: SCOPE,
        client_id: config.clientId,
        client_secret: config.clientSecret,
      }).toString(),
    })
    return readAccessToken(response, nowMs, refused)
  }
  const tokens = new TokenCache(fetchToken, now)
  const refused = (detail: string) =>
    new CredentialError("adm", "clientSecret", `Amazon refused it (${detail})`)

  return {
    async send(target, message, { signal }) {
      const body = encodeBody(message)
      const url = `${origin}/messaging/registrations/${encodeURIComponent(target.token)}/messages`
      const post = (token: string) =>
        http.request(url, {
          headers: { ...SEND_HEADERS, authorization: `Bearer ${token}` },
          body,
          signal,
        })

      let token = await bearerToken(tokens, target)
      if (typeof token !== "string") return token
      let response = await post(token)
      if (response.status === 401) {
        tokens.invalidate(token)
        token = await bearerToken(tokens, target)
        if (typeof token !== "string") return token
        response = await post(token)
      }
      return toSendResult(response, {
        target,
        nowMs: now(),
        id: header(response, "x-amzn-requestid"),
        reason: admReason(response.body),
        statusByReason: ADM_STATUS,
        statusByHttp: ADM_STATUS_BY_HTTP,
      })
    },

    close: (closeOptions) => http.close(closeOptions),
    stats: () => ({ [origin]: http.stats() }),
  }
}
