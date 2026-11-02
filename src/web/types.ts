import { type RawPayload } from "../types"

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
  topic?: string
  raw?: RawPayload
}

export type WebReason =
  | "BadRequest"
  | "Unauthorized"
  | "Forbidden"
  | "NotFound"
  | "Gone"
  | "PayloadTooLarge"
  | "TooManyRequests"
  | "ServerError"

export interface WebConfig {
  vapid: {
    subject: string
    publicKey: string
    privateKey: string
  }
}
