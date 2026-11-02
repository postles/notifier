import { PayloadTooLargeError, PushConfigError } from "./errors"
import { Http2RequestTimeoutError } from "./http2"
import type { Message } from "./message"
import {
  transportFactory,
  type PlatformConfig,
  type Transport,
} from "./registry"
import type { PushResult } from "./result"
import type { Platform, Target } from "./targets"

export interface SendContext {
  target: Target
  message: Message
}

export interface PushHooks {
  onRequest?(context: SendContext): void
  onResult?(
    result: PushResult,
    context: SendContext & { durationMs: number },
  ): void
  onError?(error: unknown, context: SendContext): void
}

export type PushClientConfig = {
  [P in Platform]?: PlatformConfig<P>
} & {
  hooks?: PushHooks
}

export interface SendOptions {
  signal?: AbortSignal
}

export interface StreamOptions extends SendOptions {
  concurrency?: number
}

export interface StreamItem {
  target: Target
  message: Message
}

export interface PushClient {
  send<T extends Target>(
    targets: readonly T[],
    message: Message,
    options?: SendOptions,
  ): Promise<PushResult<T>[]>
  sendStream(
    items: AsyncIterable<StreamItem> | Iterable<StreamItem>,
    options?: StreamOptions,
  ): AsyncIterable<PushResult>
  close(): Promise<void>
}

export interface TransportSource {
  get(platform: Platform): Transport
  close(): Promise<void>
}

export function buildPushClient(
  source: TransportSource,
  hooks: PushHooks = {},
): PushClient {
  let closed = false

  async function sendOne(
    target: Target,
    message: Message,
    signal?: AbortSignal,
  ): Promise<PushResult> {
    if (closed) throw new Error("PushClient is closed")
    const transport = source.get(target.platform)
    const context = { target, message }
    hooks.onRequest?.(context)
    const startedAt = performance.now()
    let result: PushResult
    try {
      result = await transport.send(target, message, signal)
    } catch (error) {
      if (
        signal?.aborted ||
        error instanceof PushConfigError ||
        error instanceof PayloadTooLargeError
      ) {
        throw error
      }
      hooks.onError?.(error, context)
      result = {
        status: "retryable",
        target,
        reason:
          error instanceof Http2RequestTimeoutError
            ? "timeout"
            : "transport_error",
        cause: error,
      }
    }
    hooks.onResult?.(result, {
      ...context,
      durationMs: performance.now() - startedAt,
    })
    return result
  }

  async function* sendStream(
    items: AsyncIterable<StreamItem> | Iterable<StreamItem>,
    { concurrency = 100, signal }: StreamOptions = {},
  ): AsyncGenerator<PushResult> {
    const iterator =
      Symbol.asyncIterator in items
        ? items[Symbol.asyncIterator]()
        : items[Symbol.iterator]()
    const inFlight = new Map<number, Promise<[number, PushResult]>>()
    let nextId = 0
    let drained = false

    try {
      for (;;) {
        while (!drained && inFlight.size < concurrency) {
          const item = await iterator.next()
          if (item.done) {
            drained = true
            break
          }
          const id = nextId++
          const { target, message } = item.value
          const sending = sendOne(target, message, signal).then(
            (result): [number, PushResult] => [id, result],
          )
          // Keeps a rejection during iterator.next() from crashing the process.
          sending.catch(() => {})
          inFlight.set(id, sending)
        }
        if (inFlight.size === 0) return
        const [id, result] = await Promise.race(inFlight.values())
        inFlight.delete(id)
        yield result
      }
    } finally {
      await Promise.allSettled(inFlight.values())
      if (!drained) await iterator.return?.()
    }
  }

  return {
    async send(targets, message, options = {}) {
      for (const target of targets) source.get(target.platform)
      const results = await Promise.all(
        targets.map((target) => sendOne(target, message, options.signal)),
      )
      return results as PushResult<(typeof targets)[number]>[]
    },
    sendStream,
    async close() {
      closed = true
      await source.close()
    },
  }
}

export function createPushClient(config: PushClientConfig): PushClient {
  const transports = new Map<Platform, Transport>()

  return buildPushClient(
    {
      get(platform) {
        const existing = transports.get(platform)
        if (existing) return existing
        const platformConfig = config[platform]
        if (platformConfig === undefined) throw new PushConfigError(platform)
        const factory = transportFactory(platform)
        if (!factory) {
          throw new PushConfigError(
            platform,
            `No ${platform} adapter is registered`,
          )
        }
        const transport = factory(platformConfig as never)
        transports.set(platform, transport)
        return transport
      },
      async close() {
        const open = [...transports.values()]
        transports.clear()
        await Promise.all(open.map((transport) => transport.close()))
      },
    },
    config.hooks,
  )
}

const pool = new Map<string, PushClient>()

export function getPushClient(
  key: string,
  config: PushClientConfig,
): PushClient {
  const existing = pool.get(key)
  if (existing) return existing
  const client = createPushClient(config)
  const pooled: PushClient = {
    ...client,
    async close() {
      if (pool.get(key) === pooled) pool.delete(key)
      await client.close()
    },
  }
  pool.set(key, pooled)
  return pooled
}

export async function closePushClients(): Promise<void> {
  await Promise.all([...pool.values()].map((client) => client.close()))
}
