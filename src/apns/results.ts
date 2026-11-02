import { type Http2Response } from "../http2"
import {
  type ApnsReason,
  type ApnsTarget,
  type SendResult,
  type SendStatus,
} from "../types"

export const REASON_STATUS: Record<ApnsReason, SendStatus> = {
  BadCollapseId: "rejected",
  BadDeviceToken: "invalid_token",
  BadExpirationDate: "rejected",
  BadMessageId: "rejected",
  BadPriority: "rejected",
  BadTopic: "rejected",
  DeviceTokenNotForTopic: "invalid_token",
  DuplicateHeaders: "rejected",
  IdleTimeout: "rejected",
  InvalidPushType: "rejected",
  MissingDeviceToken: "rejected",
  MissingTopic: "rejected",
  PayloadEmpty: "rejected",
  TopicDisallowed: "rejected",
  BadCertificate: "auth_error",
  BadCertificateEnvironment: "auth_error",
  ExpiredProviderToken: "auth_error",
  Forbidden: "auth_error",
  InvalidProviderToken: "auth_error",
  MissingProviderToken: "auth_error",
  UnrelatedKeyIdInToken: "auth_error",
  BadEnvironmentKeyInToken: "auth_error",
  BadPath: "rejected",
  MethodNotAllowed: "rejected",
  ExpiredToken: "invalid_token",
  Unregistered: "invalid_token",
  PayloadTooLarge: "rejected",
  TooManyProviderTokenUpdates: "auth_error",
  TooManyRequests: "retryable",
  InternalServerError: "retryable",
  ServiceUnavailable: "retryable",
  Shutdown: "retryable",
}

export function responseReason(response: Http2Response): string | undefined {
  try {
    const { reason } = JSON.parse(response.body) as { reason?: unknown }
    return typeof reason === "string" ? reason : undefined
  } catch {
    return undefined
  }
}

export function toResult(
  target: ApnsTarget,
  response: Http2Response,
): SendResult {
  const id = header(response, "apns-id")
  if (response.status === 200)
    return { status: "sent", ...(id && { id }), target }

  const raw = responseReason(response)
  const reason =
    raw && Object.hasOwn(REASON_STATUS, raw) ? (raw as ApnsReason) : undefined
  const retryAfter = Number(header(response, "retry-after"))
  return {
    status: reason ? REASON_STATUS[reason] : statusFor(response.status),
    ...(reason && { reason }),
    ...(retryAfter > 0 && { retryAfter }),
    ...(id && { id }),
    target,
  }
}

function statusFor(httpStatus: number): SendStatus {
  if (httpStatus === 410) return "invalid_token"
  if (httpStatus === 403) return "auth_error"
  if (httpStatus === 429 || httpStatus >= 500) return "retryable"
  return "rejected"
}

function header(response: Http2Response, name: string): string | undefined {
  const value = response.headers[name]
  return Array.isArray(value) ? value[0] : value
}
