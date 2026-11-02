import { type RawPayload } from "../types"

export interface AdmTarget {
  platform: "adm"
  token: string
}

export interface AdmOverrides {
  consolidationKey?: string
  raw?: RawPayload
}

export type AdmReason =
  | "InvalidRegistrationId"
  | "InvalidData"
  | "InvalidConsolidationKey"
  | "InvalidExpiration"
  | "InvalidChecksum"
  | "InvalidType"
  | "Unregistered"
  | "AccessTokenExpired"
  | "MessageTooLarge"
  | "MaxRateExceeded"
  | "ServiceUnavailable"
  | "InternalServerError"

export interface AdmConfig {
  clientId: string
  clientSecret: string
}
