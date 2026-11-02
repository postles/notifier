import type { PlatformReasons } from "./registry"
import type { Platform, Target } from "./targets"

export type CoreReason = "transport_error" | "timeout"

export type Reason<P extends Platform = Platform> =
  | CoreReason
  | (P extends keyof PlatformReasons ? PlatformReasons[P] : never)

export type PushStatus = PushResult["status"]

export interface SentResult<T extends Target = Target> {
  status: "sent"
  target: T
  id: string
}

export interface InvalidTokenResult<T extends Target = Target> {
  status: "invalid_token"
  target: T
  reason: Reason<T["platform"]>
  cause?: unknown
}

export interface RetryableResult<T extends Target = Target> {
  status: "retryable"
  target: T
  reason: Reason<T["platform"]>
  retryAfter?: number
  cause?: unknown
}

export interface RejectedResult<T extends Target = Target> {
  status: "rejected"
  target: T
  reason: Reason<T["platform"]>
  cause?: unknown
}

export interface AuthErrorResult<T extends Target = Target> {
  status: "auth_error"
  target: T
  reason: Reason<T["platform"]>
  cause?: unknown
}

export type PushResult<T extends Target = Target> =
  | SentResult<T>
  | InvalidTokenResult<T>
  | RetryableResult<T>
  | RejectedResult<T>
  | AuthErrorResult<T>

export type FailedResult<T extends Target = Target> = Exclude<
  PushResult<T>,
  SentResult<T>
>
