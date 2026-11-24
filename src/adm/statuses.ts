import { parseJson, type StatusByHttp } from "../response"
import { type SendStatus } from "../types"
import { type AdmReason } from "./types"

// https://developer.amazon.com/docs/adm/send-message.html#response-format
export const ADM_STATUS = {
  InvalidRegistrationId: "invalid_token",
  Unregistered: "invalid_token",
  InvalidData: "rejected",
  InvalidConsolidationKey: "rejected",
  InvalidExpiration: "rejected",
  InvalidChecksum: "rejected",
  InvalidType: "rejected",
  MessageTooLarge: "rejected",
  AccessTokenExpired: "auth_error",
  MaxRateExceeded: "retryable",
} as const satisfies Record<string, SendStatus>

export const ADM_STATUS_BY_HTTP: StatusByHttp = {
  500: "retryable",
  502: "retryable",
  504: "retryable",
}

export function admReason(body: string): AdmReason | undefined {
  const reason = parseJson(body)?.reason
  return typeof reason === "string" && Object.hasOwn(ADM_STATUS, reason)
    ? (reason as AdmReason)
    : undefined
}
