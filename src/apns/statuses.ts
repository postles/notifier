import { type Http2Response } from "../http2"
import { parseJson, type StatusByHttp } from "../response"
import { type SendStatus } from "../types"
import { type ApnsReason } from "./types"

// https://developer.apple.com/documentation/usernotifications/handling-notification-responses-from-apns
export const APNS_STATUS = {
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
} as const satisfies Record<string, SendStatus>

export const APNS_STATUS_BY_HTTP: StatusByHttp = { 410: "invalid_token" }

export function apnsReason(response: Http2Response): ApnsReason | undefined {
  const reason = parseJson(response.body)?.reason
  return typeof reason === "string" && Object.hasOwn(APNS_STATUS, reason)
    ? (reason as ApnsReason)
    : undefined
}
