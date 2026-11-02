import { type RawPayload } from "../types"
import { type APNS_STATUS } from "./statuses"

export type ApnsPushType =
  | "alert"
  | "background"
  | "location"
  | "voip"
  | "complication"
  | "fileprovider"
  | "mdm"
  | "liveactivity"
  | "pushtotalk"

export interface ApnsTarget {
  platform: "apns"
  token: string
  pushType?: ApnsPushType
  topic?: string
}

export type ApnsLiveActivity =
  | {
      event: "start"
      attributesType: string
      attributes: Record<string, unknown>
      contentState: Record<string, unknown>
      /** Unix seconds; defaults to the time of the send. */
      timestamp?: number
      staleDate?: number
      dismissalDate?: number
    }
  | {
      event: "update"
      contentState: Record<string, unknown>
      timestamp?: number
      staleDate?: number
      dismissalDate?: number
    }
  | {
      event: "end"
      contentState?: Record<string, unknown>
      timestamp?: number
      dismissalDate?: number
    }

export interface ApnsOverrides {
  subtitle?: string
  interruptionLevel?: "passive" | "active" | "time-sensitive" | "critical"
  relevanceScore?: number
  mutableContent?: boolean
  contentAvailable?: boolean
  targetContentId?: string
  liveActivity?: ApnsLiveActivity
  raw?: RawPayload
}

export type ApnsReason = keyof typeof APNS_STATUS

export interface ApnsConfig {
  teamId: string
  keyId: string
  /** The `.p8` signing key as PEM; escaped `\n` line breaks are accepted. */
  key: string
  topic?: string
  production?: boolean
}
