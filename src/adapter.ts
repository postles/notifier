import { type Http2Client, type Http2ClientOptions } from "./http2"
import {
  type CloseOptions,
  type DeliveryResult,
  type OriginStats,
  type Platform,
  type PlatformConfigs,
  type PushMessage,
  type PushTarget,
} from "./types"

export interface AdapterOptions extends Http2ClientOptions {
  origin?: string
  now?: () => number
}

export interface AdapterSendOptions {
  signal?: AbortSignal
}

export interface Adapter<T extends PushTarget = PushTarget> {
  send(
    target: T,
    message: PushMessage,
    options: AdapterSendOptions,
  ): Promise<DeliveryResult>
  close(options?: CloseOptions): Promise<void>
  readonly origin?: string
  stats?(): Record<string, OriginStats>
}

export type AdapterFactory<P extends Platform> = (
  config: PlatformConfigs[P],
  options?: AdapterOptions,
) => Adapter<Extract<PushTarget, { platform: P }>>

export function connectionStats(
  http: Http2Client,
): Record<string, OriginStats> {
  return Object.fromEntries(
    Object.entries(http.stats()).map(([origin, counts]) => [
      origin,
      {
        sessions: counts.sessions,
        inFlight: counts.streams,
        queued: counts.waiting,
      },
    ]),
  )
}
