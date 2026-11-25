import { type Http2Response } from "../http2"
import { type SendStatus } from "../types"
import { type WebReason } from "./types"

// https://www.rfc-editor.org/rfc/rfc8030#section-5
export const WEB_STATUS = {
  BadRequest: "rejected",
  Unauthorized: "auth_error",
  Forbidden: "auth_error",
  NotFound: "invalid_token",
  Gone: "invalid_token",
  PayloadTooLarge: "rejected",
  TooManyRequests: "retryable",
} as const satisfies Record<string, SendStatus>

const REASON_BY_HTTP: Readonly<Partial<Record<number, WebReason>>> = {
  400: "BadRequest",
  401: "Unauthorized",
  403: "Forbidden",
  404: "NotFound",
  410: "Gone",
  413: "PayloadTooLarge",
  429: "TooManyRequests",
}

export function webReason(response: Http2Response): WebReason | undefined {
  return REASON_BY_HTTP[response.status]
}
