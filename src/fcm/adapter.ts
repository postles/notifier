import { type SecureClientSessionOptions } from "node:http2"

import { type Adapter } from "../adapter"
import { Http2Client } from "../http2"
import { type FcmConfig, type FcmTarget } from "../types"
import {
  AccessTokens,
  FcmCredentialError,
  signingKey,
  TOKEN_URL,
  TokenEndpointUnavailable,
} from "./auth"
import { buildFcmMessage } from "./message"
import { failureResult, fcmReason, parseJson } from "./response"

export const FCM_ORIGIN = "https://fcm.googleapis.com"

export interface FcmAdapterOptions {
  /** TLS and HTTP/2 settings passed to `http2.connect`, e.g. `ca` for a test server. */
  connect?: SecureClientSessionOptions
  fcmOrigin?: string
  tokenUrl?: string
  now?: () => number
}

/** Throws `FcmCredentialError` when `privateKey` is not an RSA PEM key. */
export function createFcmAdapter(
  config: FcmConfig,
  options: FcmAdapterOptions = {},
): Adapter<FcmTarget> {
  const key = signingKey(config.privateKey)
  const now = options.now ?? Date.now
  const http = new Http2Client({ connect: options.connect })
  const tokens = new AccessTokens(
    config.clientEmail,
    key,
    http,
    options.tokenUrl ?? TOKEN_URL,
    now,
  )
  const project = encodeURIComponent(config.projectId)
  const sendUrl = `${options.fcmOrigin ?? FCM_ORIGIN}/v1/projects/${project}/messages:send`

  return {
    async send(target, message, { signal }) {
      let accessToken: string
      try {
        accessToken = await tokens.get()
      } catch (error) {
        if (error instanceof FcmCredentialError) {
          return { status: "auth_error", target }
        }
        if (error instanceof TokenEndpointUnavailable) {
          return { status: "retryable", retryAfter: error.retryAfter, target }
        }
        throw error
      }

      const response = await http.request(sendUrl, {
        headers: {
          authorization: `Bearer ${accessToken}`,
          "content-type": "application/json; charset=utf-8",
        },
        body: JSON.stringify({
          message: buildFcmMessage(target.token, message),
        }),
        signal,
      })

      if (response.status === 200) {
        const name = parseJson(response.body)?.name
        return {
          status: "sent",
          id: typeof name === "string" ? name : undefined,
          target,
        }
      }
      if (response.status === 401 && !fcmReason(response.body).reason) {
        tokens.invalidate(accessToken)
      }
      return failureResult(
        response.status,
        response.headers,
        response.body,
        target,
        now(),
      )
    },

    close: () => http.close(),
  }
}
