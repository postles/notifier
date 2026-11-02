import { type SecureClientSessionOptions } from "node:http2"

import {
  type Platform,
  type PlatformConfigs,
  type PushMessage,
  type PushTarget,
  type SendResult,
} from "./types"

export interface AdapterOptions {
  origin?: string
  connect?: SecureClientSessionOptions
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
  ): Promise<SendResult>
  close(): Promise<void>
}

export type AdapterFactory<P extends Platform> = (
  config: PlatformConfigs[P],
) => Adapter<Extract<PushTarget, { platform: P }>>
