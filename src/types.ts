import {
  type AdmConfig,
  type AdmOverrides,
  type AdmReason,
  type AdmTarget,
} from "./adm/types"
import {
  type ApnsConfig,
  type ApnsOverrides,
  type ApnsReason,
  type ApnsTarget,
} from "./apns/types"
import {
  type FcmConfig,
  type FcmOverrides,
  type FcmReason,
  type FcmTarget,
} from "./fcm/types"
import { type Http2Event } from "./http2"
import {
  type WebConfig,
  type WebOverrides,
  type WebReason,
  type WebTarget,
} from "./web/types"

export type PushTarget = ApnsTarget | FcmTarget | WebTarget | AdmTarget

export type Platform = PushTarget["platform"]

export type RawPayload = Record<string, unknown>

export interface PushMessage {
  title?: string
  body?: string
  data?: Record<string, unknown>
  badge?: number
  sound?: string
  threadId?: string
  category?: string
  collapseKey?: string
  ttlSeconds?: number
  priority?: "high" | "normal"
  apns?: ApnsOverrides
  fcm?: FcmOverrides
  web?: WebOverrides
  adm?: AdmOverrides
}

export type SendStatus =
  | "sent"
  | "invalid_token"
  | "retryable"
  | "uncertain"
  | "rejected"
  | "auth_error"

export type TransportReason =
  "refused_stream" | "reset" | "timeout" | "connection_failed"

export type ClientReason = "not_configured" | "queue_full"

export type SendReason =
  | ApnsReason
  | FcmReason
  | WebReason
  | AdmReason
  | TransportReason
  | ClientReason

export interface DeliveryResult {
  status: SendStatus
  reason?: SendReason
  retryAfterSeconds?: number
  id?: string
  target: PushTarget
}

export interface SendResult extends DeliveryResult {
  /** Sends made for this target, retries included; 0 when none was made. */
  attempts: number
  durationMs: number
}

export interface PlatformConfigs {
  apns: ApnsConfig
  fcm: FcmConfig
  web: WebConfig
  adm: AdmConfig
}

export interface PushHooks {
  onRequest?: (event: {
    target: PushTarget
    message: PushMessage
  }) => void | Promise<void>
  onResult?: (result: SendResult) => void | Promise<void>
  onConnection?: (event: ConnectionEvent) => void
}

export type ConnectionEvent = Http2Event

export interface RetryOptions {
  /** Most sends per target, the first one included. */
  attempts: number
  baseDelayMs?: number
  maxDelayMs?: number
  /** Time after which no further attempt starts, counted from the first. */
  deadlineMs?: number
  retryUncertain?: boolean
}

export interface AdmissionLimits {
  /** Most sends one shared adapter holds at once, waiting or in flight. */
  maxQueued?: number
  rateLimit?: { perSecond: number }
}

export interface PushClientConfig
  extends Partial<PlatformConfigs>,
    AdmissionLimits {
  hooks?: PushHooks
  retry?: RetryOptions
}

export interface OriginStats {
  sessions: number
  inFlight: number
  queued: number
  /** Epoch milliseconds until which new sends wait after a Retry-After. */
  pausedUntil?: number
}

export interface CloseOptions {
  timeoutMs?: number
}

export interface SendOptions {
  signal?: AbortSignal
  concurrency?: number
}

export interface PushClient {
  send(
    targets: readonly PushTarget[],
    message: PushMessage,
    options?: SendOptions,
  ): Promise<SendResult[]>
  sendStream(
    targets: AsyncIterable<PushTarget> | Iterable<PushTarget>,
    message: PushMessage,
    options?: SendOptions,
  ): AsyncIterable<SendResult>
  stats(): Record<string, OriginStats>
  close(options?: CloseOptions): Promise<void>
}
