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

export interface FcmTarget {
  platform: "fcm"
  token: string
}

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

export interface AdmTarget {
  platform: "adm"
  token: string
}

export type PushTarget = ApnsTarget | FcmTarget | WebTarget | AdmTarget

export type Platform = PushTarget["platform"]

export type RawPayload = Record<string, unknown>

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
  /** Sent with the `liveactivity` push type, which is the default when this is set. */
  liveActivity?: ApnsLiveActivity
  /** Merged into the APNs JSON payload last, objects merged key by key. */
  raw?: RawPayload
}

export interface FcmOverrides {
  /** `data-only` sends no notification block and moves title, body, badge, sound, category, channel id and tag into `data`. */
  delivery?: "notification" | "data-only"
  channelId?: string
  tag?: string
  image?: string
  clickAction?: string
  /** Sent as the FCM `webpush` block. */
  webpush?: RawPayload
  /** Sent as the FCM `apns` block. */
  apns?: RawPayload
  /** Merged into the FCM HTTP v1 `message` object last, objects merged key by key. */
  raw?: RawPayload
}

export interface WebOverrides {
  icon?: string
  image?: string
  url?: string
  urgency?: "very-low" | "low" | "normal" | "high"
  topic?: string
  /** Merged into the encrypted JSON payload. */
  raw?: RawPayload
}

export interface AdmOverrides {
  consolidationKey?: string
  /** Merged into the ADM request body. */
  raw?: RawPayload
}

export interface PushMessage {
  title?: string
  body?: string
  data?: Record<string, unknown>
  badge?: number
  sound?: string
  threadId?: string
  category?: string
  collapseKey?: string
  /** Seconds the push service may hold the message for an offline device. */
  ttl?: number
  priority?: "high" | "normal"
  apns?: ApnsOverrides
  fcm?: FcmOverrides
  web?: WebOverrides
  adm?: AdmOverrides
}

export type SendStatus =
  "sent" | "invalid_token" | "retryable" | "rejected" | "auth_error"

export type ApnsReason =
  | "BadCollapseId"
  | "BadDeviceToken"
  | "BadExpirationDate"
  | "BadMessageId"
  | "BadPriority"
  | "BadTopic"
  | "DeviceTokenNotForTopic"
  | "DuplicateHeaders"
  | "IdleTimeout"
  | "InvalidPushType"
  | "MissingDeviceToken"
  | "MissingTopic"
  | "PayloadEmpty"
  | "TopicDisallowed"
  | "BadCertificate"
  | "BadCertificateEnvironment"
  | "ExpiredProviderToken"
  | "Forbidden"
  | "InvalidProviderToken"
  | "MissingProviderToken"
  | "UnrelatedKeyIdInToken"
  | "BadEnvironmentKeyInToken"
  | "BadPath"
  | "MethodNotAllowed"
  | "ExpiredToken"
  | "Unregistered"
  | "PayloadTooLarge"
  | "TooManyProviderTokenUpdates"
  | "TooManyRequests"
  | "InternalServerError"
  | "ServiceUnavailable"
  | "Shutdown"

export type FcmReason =
  | "UNSPECIFIED_ERROR"
  | "INVALID_ARGUMENT"
  | "UNREGISTERED"
  | "SENDER_ID_MISMATCH"
  | "QUOTA_EXCEEDED"
  | "UNAVAILABLE"
  | "INTERNAL"
  | "THIRD_PARTY_AUTH_ERROR"

export type WebReason =
  | "BadRequest"
  | "Unauthorized"
  | "Forbidden"
  | "NotFound"
  | "Gone"
  | "PayloadTooLarge"
  | "TooManyRequests"
  | "ServerError"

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

export type TransportReason =
  "refused_stream" | "reset" | "timeout" | "connection_failed"

export type ClientReason = "not_configured"

export type SendReason =
  | ApnsReason
  | FcmReason
  | WebReason
  | AdmReason
  | TransportReason
  | ClientReason

export interface SendResult {
  status: SendStatus
  reason?: SendReason
  /** Seconds to wait before retrying, when the push service said so. */
  retryAfter?: number
  /** The push service's message id, when it returns one. */
  id?: string
  target: PushTarget
}

export interface ApnsConfig {
  teamId: string
  keyId: string
  /** The `.p8` signing key as PEM; escaped `\n` line breaks are accepted. */
  key: string
  /** The app's bundle ID; a target's `topic` overrides it, and push-type suffixes are added for you. */
  topic?: string
  /** Sends to `api.push.apple.com` when true, else to the sandbox. */
  production?: boolean
}

export interface FcmConfig {
  projectId: string
  clientEmail: string
  /** The service account private key as PEM; escaped `\n` line breaks are accepted. */
  privateKey: string
}

export interface WebConfig {
  vapid: {
    subject: string
    publicKey: string
    privateKey: string
  }
}

export interface AdmConfig {
  clientId: string
  clientSecret: string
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
}

export interface PushClientConfig extends Partial<PlatformConfigs> {
  hooks?: PushHooks
}

export interface SendOptions {
  signal?: AbortSignal
}

export interface SendStreamOptions extends SendOptions {
  /** Maximum sends in flight at once. Defaults to 100. */
  concurrency?: number
}

export interface PushClient {
  /** Resolves with one result per target, in input order. */
  send(
    targets: readonly PushTarget[],
    message: PushMessage,
    options?: SendOptions,
  ): Promise<SendResult[]>
  /** Yields results as they complete, pulling targets only while fewer than `concurrency` are in flight. */
  sendStream(
    targets: AsyncIterable<PushTarget> | Iterable<PushTarget>,
    message: PushMessage,
    options?: SendStreamOptions,
  ): AsyncIterable<SendResult>
  close(): Promise<void>
}
