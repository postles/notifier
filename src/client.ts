import { type Adapter, type AdapterFactory, adapterFactories } from "./adapter"
import { classifyTransportError } from "./http2"
import { type AdapterLease, leaseAdapter } from "./pool"
import {
  type Platform,
  type PlatformConfigs,
  type PushClient,
  type PushClientConfig,
  type PushHooks,
  type PushMessage,
  type PushTarget,
  type SendResult,
} from "./types"

export const DEFAULT_CONCURRENCY = 100

type Settled = readonly [id: number, result: SendResult]

const PLATFORMS: readonly Platform[] = ["apns", "fcm", "web", "adm"]

export function createPushClient(config: PushClientConfig): PushClient {
  const leases = PLATFORMS.flatMap((platform) => {
    const lease = leasePlatform(platform, config)
    return lease ? [[platform, lease] as const] : []
  })
  const adapters = Object.fromEntries(
    leases.map(([platform, lease]) => [platform, lease.adapter]),
  )
  return createClient(adapters, config.hooks, async () => {
    await Promise.all(leases.map(([, lease]) => lease.release()))
  })
}

function leasePlatform<P extends Platform>(
  platform: P,
  config: Partial<PlatformConfigs>,
): AdapterLease | undefined {
  const platformConfig: PlatformConfigs[P] | undefined = config[platform]
  const factory: AdapterFactory<P> | undefined = adapterFactories[platform]
  if (!platformConfig || !factory) return undefined
  return leaseAdapter(platform, platformConfig, () => factory(platformConfig))
}

export function createClient(
  adapters: Partial<Record<Platform, Adapter>>,
  hooks: PushHooks = {},
  onClose: () => Promise<void> = async () => {},
): PushClient {
  let closed = false

  const assertOpen = () => {
    if (closed) throw new Error("Push client is closed")
  }

  const sendOne = async (
    target: PushTarget,
    message: PushMessage,
    signal?: AbortSignal,
  ): Promise<SendResult> => {
    signal?.throwIfAborted()
    const adapter = adapters[target.platform]
    let result: SendResult
    if (adapter) {
      await hooks.onRequest?.({ target, message })
      result = await sendWith(adapter, target, message, signal)
    } else {
      result = { status: "rejected", reason: "not_configured", target }
    }
    await hooks.onResult?.(result)
    return result
  }

  return {
    async send(targets, message, options = {}) {
      assertOpen()
      const results = new Array<SendResult>(targets.length)
      const queue = targets.entries()
      let failed = false
      const worker = async () => {
        for (const [index, target] of queue) {
          if (failed) return
          try {
            results[index] = await sendOne(target, message, options.signal)
          } catch (error) {
            failed = true
            throw error
          }
        }
      }
      const workers = Math.min(DEFAULT_CONCURRENCY, targets.length)
      await Promise.all(Array.from({ length: workers }, worker))
      return results
    },

    async *sendStream(targets, message, options = {}) {
      assertOpen()
      const limit = Math.max(1, options.concurrency ?? DEFAULT_CONCURRENCY)
      const source = (async function* () {
        yield* targets
      })()
      const inFlight = new Map<number, Promise<Settled>>()
      const settle = async (id: number, target: PushTarget) => {
        const result = await sendOne(target, message, options.signal)
        return [id, result] as const
      }
      let nextId = 0
      let exhausted = false

      try {
        while (true) {
          while (!exhausted && inFlight.size < limit) {
            const next = await source.next()
            if (next.done) {
              exhausted = true
              break
            }
            const id = nextId++
            const pending = settle(id, next.value)
            pending.catch(() => {})
            inFlight.set(id, pending)
          }
          if (inFlight.size === 0) return
          const [id, result] = await Promise.race(inFlight.values())
          inFlight.delete(id)
          yield result
        }
      } finally {
        await source.return(undefined)
      }
    },

    async close() {
      if (closed) return
      closed = true
      await onClose()
    },
  }
}

async function sendWith(
  adapter: Adapter,
  target: PushTarget,
  message: PushMessage,
  signal?: AbortSignal,
): Promise<SendResult> {
  try {
    return await adapter.send(target, message, { signal })
  } catch (error) {
    signal?.throwIfAborted()
    const reason = classifyTransportError(error)
    if (!reason) throw error
    return { status: "retryable", reason, target }
  }
}
