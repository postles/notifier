import {
  type Platform,
  type PlatformConfigs,
  type PushMessage,
  type PushTarget,
  type SendResult,
} from "./types"

export interface AdapterSendOptions {
  signal?: AbortSignal
}

/** Sends to one platform; per-target failures resolve as results and only transport errors throw. */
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

export const adapterFactories: { [P in Platform]?: AdapterFactory<P> } = {}
