import { type RawPayload } from "../types"
import { type ADM_STATUS } from "./statuses"

export interface AdmTarget {
  platform: "adm"
  token: string
}

export interface AdmOverrides {
  /** Defaults to the message's `collapseKey`; at most 64 characters. */
  consolidationKey?: string
  raw?: RawPayload
}

export type AdmReason = keyof typeof ADM_STATUS

export interface AdmConfig {
  clientId: string
  clientSecret: string
}
