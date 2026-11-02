import { type RawPayload } from "../types"
import { type FCM_STATUS } from "./statuses"

export interface FcmTarget {
  platform: "fcm"
  token: string
}

export interface FcmOverrides {
  delivery?: "notification" | "data-only"
  channelId?: string
  tag?: string
  image?: string
  clickAction?: string
  webpush?: RawPayload
  apns?: RawPayload
  raw?: RawPayload
}

export type FcmReason = keyof typeof FCM_STATUS

export interface FcmConfig {
  projectId: string
  clientEmail: string
  /** The service account private key as PEM; escaped `\n` line breaks are accepted. */
  privateKey: string
}
