import type { Message } from "./message"
import type { PushResult } from "./result"
import type { Platform, Target } from "./targets"

/** Adapters add `[platform]: Config` here through module augmentation. */
export interface PlatformConfigs {}

/** Adapters add `[platform]: Overrides` here through module augmentation. */
export interface PlatformOverrides {}

/** Adapters add `[platform]: "ReasonA" | "ReasonB"` here through module augmentation. */
export interface PlatformReasons {}

export type PlatformConfig<P extends Platform> = P extends keyof PlatformConfigs
  ? PlatformConfigs[P]
  : never

export interface Transport {
  send(
    target: Target,
    message: Message,
    signal?: AbortSignal,
  ): Promise<PushResult>
  close(): void | Promise<void>
}

export type TransportFactory<P extends Platform> = (
  config: PlatformConfig<P>,
) => Transport

type AnyTransportFactory = (config: never) => Transport

const factories = new Map<Platform, AnyTransportFactory>()

export function registerTransport<P extends Platform>(
  platform: P,
  factory: TransportFactory<P>,
): void {
  factories.set(platform, factory)
}

export function transportFactory(
  platform: Platform,
): AnyTransportFactory | undefined {
  return factories.get(platform)
}
