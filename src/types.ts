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
  type WebPushSubscription,
  type WebTarget,
} from "./web/types"

export type PushTarget = ApnsTarget | FcmTarget | WebTarget | AdmTarget
export type PushInput = string | WebPushSubscription | PushTarget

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

export type ClientReason =
  | "not_configured"
  | "payload_too_large"
  | "invalid_message"
  | "credentials_refused"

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
  /** The service's own error message, for logs; never match on it. */
  detail?: string
  /** The error behind a result the library produced itself, such as a `PayloadTooLargeError`. */
  cause?: Error
  target: PushTarget
}

export interface SendResult extends DeliveryResult {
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

export interface PushClientConfig extends Partial<PlatformConfigs> {
  hooks?: PushHooks
}

export interface OriginStats {
  sessions: number
  /** Requests in flight. */
  streams: number
  /** Requests waiting for a free stream or a session to open. */
  waiting: number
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
    targets: readonly PushInput[],
    message: PushMessage,
    options?: SendOptions,
  ): Promise<SendResult[]>
  sendStream(
    targets: AsyncIterable<PushInput> | Iterable<PushInput>,
    message: PushMessage,
    options?: SendOptions,
  ): AsyncIterable<SendResult>
  stats(): Record<string, OriginStats>
  close(options?: CloseOptions): Promise<void>
}
