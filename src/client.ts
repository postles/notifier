import { type Adapter, type AdapterFactory } from "./adapter"
import { createApnsAdapter } from "./apns/adapter"
import { TransportError } from "./errors"
import { createFcmAdapter } from "./fcm/adapter"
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

const notConfigured = (): Adapter => ({
  async send(target) {
    return { status: "rejected", reason: "not_configured", target }
  },
  async close() {},
})

const factories: { [P in Platform]: AdapterFactory<P> } = {
  apns: createApnsAdapter,
  fcm: createFcmAdapter,
  web: notConfigured,
  adm: notConfigured,
}

const PLATFORMS = Object.keys(factories) as Platform[]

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
  if (!platformConfig) return undefined
  const factory: AdapterFactory<P> = factories[platform]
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
      await observe(() => hooks.onRequest?.({ target, message }))
      result = await sendWith(adapter, target, message, signal)
    } else {
      result = { status: "rejected", reason: "not_configured", target }
    }
    await observe(() => hooks.onResult?.(result))
    return result
  }

  return {
    async send(targets, message, options = {}) {
      assertOpen()
      const results = new Array<SendResult>(targets.length)
      const send = (target: PushTarget) =>
        sendOne(target, message, options.signal)
      for await (const [index, result] of run(
        targets,
        DEFAULT_CONCURRENCY,
        send,
      )) {
        results[index] = result
      }
      return results
    },

    async *sendStream(targets, message, options = {}) {
      assertOpen()
      const concurrency = options.concurrency ?? DEFAULT_CONCURRENCY
      if (!Number.isInteger(concurrency) || concurrency < 1) {
        throw new RangeError("concurrency must be an integer of at least 1")
      }
      const send = (target: PushTarget) =>
        sendOne(target, message, options.signal)
      for await (const [, result] of run(targets, concurrency, send)) {
        yield result
      }
    },

    async close() {
      if (closed) return
      closed = true
      await onClose()
    },
  }
}

/** Yields `[index, result]` as sends complete, pulling a target only while a slot is free; the first throw stops new sends. */
async function* run(
  targets: AsyncIterable<PushTarget> | Iterable<PushTarget>,
  concurrency: number,
  send: (target: PushTarget) => Promise<SendResult>,
): AsyncGenerator<[number, SendResult]> {
  const source = (async function* () {
    yield* targets
  })()
  const completed: Array<[number, SendResult]> = []
  let pull: Promise<IteratorResult<PushTarget, void>> | undefined
  let failure: { error: unknown } | undefined
  let wake = () => {}
  let inFlight = 0
  let pulled = 0
  let exhausted = false

  const start = (target: PushTarget) => {
    const index = pulled++
    inFlight++
    send(target)
      .then(
        (result) => {
          completed.push([index, result])
        },
        (error: unknown) => {
          failure ??= { error }
        },
      )
      .finally(() => {
        inFlight--
        wake()
      })
  }

  try {
    while (true) {
      if (failure) throw failure.error
      const entry = completed.shift()
      if (entry) {
        yield entry
        continue
      }
      if (!exhausted && inFlight < concurrency) pull ??= source.next()
      if (!pull && inFlight === 0) return

      const settled = new Promise<undefined>((resolve) => {
        wake = () => resolve(undefined)
      })
      const next = await Promise.race(pull ? [pull, settled] : [settled])
      if (!next) continue
      pull = undefined
      if (next.done) exhausted = true
      else start(next.value)
    }
  } finally {
    const closing = source.return(undefined)
    if (pull) {
      pull.catch(() => {})
      closing.catch(() => {})
    } else {
      await closing
    }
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
    if (!(error instanceof TransportError)) throw error
    return { status: "retryable", reason: error.reason, target }
  }
}

async function observe(hook: () => void | Promise<void>): Promise<void> {
  try {
    await hook()
  } catch {
    // Hooks only observe; a failing logger must not change what was delivered.
  }
}
