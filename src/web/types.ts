import { type RawPayload } from "../types"
import { type WEB_STATUS } from "./statuses"

export interface WebPushSubscription {
  endpoint: string
  expirationTime?: number | null
  keys: {
    p256dh: string
    auth: string
  }
}

export interface WebTarget {
  platform: "web"
  subscription: WebPushSubscription
}

export interface WebOverrides {
  icon?: string
  image?: string
  url?: string
  urgency?: "very-low" | "low" | "normal" | "high"
  /** Defaults to the message's `collapseKey`; URL-safe base64, at most 32 characters. */
  topic?: string
  /** Sends Safari's Declarative Web Push format, which needs `title` and `url`. */
  declarative?: boolean
  raw?: RawPayload
}

export type WebReason = keyof typeof WEB_STATUS

export interface WebConfig {
  vapid: {
    subject: string
    publicKey: string
    privateKey: string
  }
}
