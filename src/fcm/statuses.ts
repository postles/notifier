import { isPlainObject, type PlainObject } from "../objects"
import { type SendStatus } from "../types"
import { type FcmReason } from "./types"

// https://firebase.google.com/docs/cloud-messaging/error-codes
export const FCM_STATUS = {
  UNSPECIFIED_ERROR: "rejected",
  INVALID_ARGUMENT: "rejected",
  UNREGISTERED: "invalid_token",
  SENDER_ID_MISMATCH: "invalid_token",
  QUOTA_EXCEEDED: "retryable",
  UNAVAILABLE: "retryable",
  INTERNAL: "uncertain",
  THIRD_PARTY_AUTH_ERROR: "auth_error",
} as const satisfies Record<string, SendStatus>

const FCM_STATUS_FOR_BAD_TOKEN = {
  ...FCM_STATUS,
  INVALID_ARGUMENT: "invalid_token",
} as const satisfies Record<FcmReason, SendStatus>

const FCM_ERROR_TYPE = "type.googleapis.com/google.firebase.fcm.v1.FcmError"

const BAD_TOKEN_MESSAGE =
  /registration token is not a valid|invalid registration token/i

export interface FcmError {
  reason?: FcmReason
  detail?: string
  statusByReason: Readonly<Record<FcmReason, SendStatus>>
}

export function fcmError(body: PlainObject | undefined): FcmError {
  const error = body?.error
  if (!isPlainObject(error)) return { statusByReason: FCM_STATUS }
  const details = Array.isArray(error.details) ? error.details : []
  const code = details.find(
    (detail) => isPlainObject(detail) && detail["@type"] === FCM_ERROR_TYPE,
  )?.errorCode
  const detail = typeof error.message === "string" ? error.message : undefined
  const badToken = detail !== undefined && BAD_TOKEN_MESSAGE.test(detail)
  return {
    reason:
      typeof code === "string" && Object.hasOwn(FCM_STATUS, code)
        ? (code as FcmReason)
        : undefined,
    detail,
    statusByReason: badToken ? FCM_STATUS_FOR_BAD_TOKEN : FCM_STATUS,
  }
}
