import { type IncomingHttpHeaders } from "node:http2"

import {
  type FcmReason,
  type FcmTarget,
  type SendResult,
  type SendStatus,
} from "../types"

// Checked against https://firebase.google.com/docs/cloud-messaging/error-codes
const STATUS_BY_REASON: Record<FcmReason, SendStatus> = {
  UNSPECIFIED_ERROR: "rejected",
  INVALID_ARGUMENT: "rejected",
  UNREGISTERED: "invalid_token",
  SENDER_ID_MISMATCH: "invalid_token",
  QUOTA_EXCEEDED: "retryable",
  UNAVAILABLE: "retryable",
  INTERNAL: "retryable",
  THIRD_PARTY_AUTH_ERROR: "auth_error",
}

const FCM_ERROR_TYPE = "type.googleapis.com/google.firebase.fcm.v1.FcmError"

const INVALID_TOKEN_MESSAGE =
  /registration token is not a valid|invalid registration token/i

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

export function parseJson(body: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(body)
    return isRecord(parsed) ? parsed : undefined
  } catch {
    return undefined
  }
}

export function retryAfterSeconds(
  headers: IncomingHttpHeaders,
  now: number,
): number | undefined {
  const value = headers["retry-after"]
  if (!value) return undefined
  if (/^\d+$/.test(value)) return Number(value)
  const date = Date.parse(value)
  if (Number.isNaN(date)) return undefined
  return Math.max(0, Math.ceil((date - now) / 1000))
}

export function fcmReason(body: string): {
  reason?: FcmReason
  message?: string
} {
  const error = parseJson(body)?.error
  if (!isRecord(error)) return {}
  const message = typeof error.message === "string" ? error.message : undefined
  const details = Array.isArray(error.details) ? error.details : []
  const code = details.find(
    (detail) => isRecord(detail) && detail["@type"] === FCM_ERROR_TYPE,
  )?.errorCode
  const reason =
    typeof code === "string" && code in STATUS_BY_REASON
      ? (code as FcmReason)
      : undefined
  return { reason, message }
}

export function failureResult(
  status: number,
  headers: IncomingHttpHeaders,
  body: string,
  target: FcmTarget,
  now: number,
): SendResult {
  const { reason, message } = fcmReason(body)
  let result = reason ? STATUS_BY_REASON[reason] : statusFromHttp(status)
  if (
    reason === "INVALID_ARGUMENT" &&
    INVALID_TOKEN_MESSAGE.test(message ?? "")
  ) {
    result = "invalid_token"
  }
  const retryAfter =
    result === "retryable" ? retryAfterSeconds(headers, now) : undefined
  return { status: result, reason, retryAfter, target }
}

function statusFromHttp(status: number): SendStatus {
  if (status === 401 || status === 403) return "auth_error"
  if (status === 429 || status >= 500) return "retryable"
  return "rejected"
}
