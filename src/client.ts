import { performance } from "node:perf_hooks"
import { setTimeout as delay } from "node:timers/promises"

import { type Adapter, type AdapterFactory } from "./adapter"
import { admit } from "./admission"
import { createApnsAdapter } from "./apns/adapter"
import { TransportError } from "./errors"
import { createFcmAdapter } from "./fcm/adapter"
import { observe } from "./hooks"
import { type AdapterLease, leaseAdapter } from "./pool"
import {
  type CloseOptions,
  type ConnectionEvent,
  type DeliveryResult,
  type Platform,
  type PlatformConfigs,
  type PushClient,
  type PushClientConfig,
  type PushHooks,
  type PushMessage,
  type PushTarget,
  type RetryOptions,
  type SendOptions,
  type SendResult,
} from "./types"

export const DEFAULT_CONCURRENCY = 100
export const DEFAULT_RETRY_BASE_DELAY_MS = 200
export const DEFAULT_RETRY_MAX_DELAY_MS = 30_000

const NOT_SENT = { attempts: 0, durationMs: 0 }

const factories: { [P in Platform]?: AdapterFactory<P> } = {
  apns: createApnsAdapter,
  fcm: createFcmAdapter,
}

const PLATFORMS = Object.keys(factories) as Platform[]

export interface ClientOptions {
  hooks?: PushHooks
  retry?: RetryOptions
}

export function createPushClient(config: PushClientConfig): PushClient {
  const leases = PLATFORMS.flatMap((platform) => {
    const lease = leasePlatform(platform, config, config)
    return lease ? [[platform, lease] as const] : []
  })
  const adapters = Object.fromEntries(
    leases.map(([platform, lease]) => [platform, lease.adapter]),
  )
  return createClient(adapters, config, async (options) => {
    await Promise.all(leases.map(([, lease]) => lease.release(options)))
  })
}

function leasePlatform<P extends Platform>(
  platform: P,
  configs: Partial<PlatformConfigs>,
  { maxQueued, rateLimit, hooks }: PushClientConfig,
): AdapterLease | undefined {
  const platformConfig: PlatformConfigs[P] | undefined = configs[platform]
  const factory: AdapterFactory<P> | undefined = factories[platform]
  if (!platformConfig || !factory) return undefined
  const onConnection = hooks?.onConnection
  const onEvent =
    onConnection &&
    ((event: ConnectionEvent) => void observe(() => onConnection(event)))
  return leaseAdapter(platform, platformConfig, () =>
    admit(factory(platformConfig, { onEvent }), { maxQueued, rateLimit }),
  )
}

export function createClient(
  adapters: Partial<Record<Platform, Adapter>>,
  { hooks = {}, retry }: ClientOptions = {},
  onClose: (options?: CloseOptions) => Promise<void> = async (options) => {
    await Promise.all(
      Object.values(adapters).map((adapter) => adapter.close(options)),
    )
  },
): PushClient {
  const { onRequest, onResult } = hooks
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
      if (onRequest) await observe(() => onRequest({ target, message }))
      result = retry
        ? await deliver(adapter, target, message, retry, () => closed, signal)
        : await sendOnce(adapter, target, message, signal)
    } else {
      const reason = "not_configured"
      result = { status: "rejected", reason, target, ...NOT_SENT }
    }
    if (onResult) await observe(() => onResult(result))
    return result
  }

  const sendAll = (
    targets: AsyncIterable<PushTarget> | Iterable<PushTarget>,
    message: PushMessage,
    { signal, concurrency = DEFAULT_CONCURRENCY }: SendOptions,
  ) => {
    assertOpen()
    if (!Number.isInteger(concurrency) || concurrency < 1) {
      throw new RangeError("concurrency must be an integer of at least 1")
    }
    return run(targets, concurrency, (target) =>
      sendOne(target, message, signal),
    )
  }

  return {
    async send(targets, message, options = {}) {
      const results = new Array<SendResult>(targets.length)
      for await (const [index, result] of sendAll(targets, message, options)) {
        results[index] = result
      }
      return results
    },

    async *sendStream(targets, message, options = {}) {
      for await (const [, result] of sendAll(targets, message, options)) {
        yield result
      }
    },

    stats() {
      return Object.assign(
        {},
        ...Object.values(adapters).map((adapter) => adapter.stats?.()),
      )
    },

    async close(options) {
      if (closed) return
      closed = true
      await onClose(options)
    },
  }
}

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

async function sendOnce(
  adapter: Adapter,
  target: PushTarget,
  message: PushMessage,
  signal?: AbortSignal,
): Promise<SendResult> {
  const started = performance.now()
  const result = await sendWith(adapter, target, message, signal)
  return { ...result, attempts: 1, durationMs: performance.now() - started }
}

async function deliver(
  adapter: Adapter,
  target: PushTarget,
  message: PushMessage,
  retry: RetryOptions,
  isClosed: () => boolean,
  signal?: AbortSignal,
): Promise<SendResult> {
  const started = performance.now()
  for (let attempts = 1; ; attempts++) {
    const result = await sendWith(adapter, target, message, signal)
    const elapsed = performance.now() - started
    const wait = backoff(result, attempts, retry)
    const deadlineMs = retry.deadlineMs ?? Infinity
    if (wait === undefined || isClosed() || elapsed + wait > deadlineMs) {
      return { ...result, attempts, durationMs: elapsed }
    }
    await delay(wait, undefined, { signal })
  }
}

function backoff(
  { status, retryAfterSeconds = 0 }: DeliveryResult,
  attempts: number,
  retry: RetryOptions,
): number | undefined {
  const retryable =
    status === "retryable" || (status === "uncertain" && retry.retryUncertain)
  if (!retryable || attempts >= retry.attempts) return undefined
  const base = retry.baseDelayMs ?? DEFAULT_RETRY_BASE_DELAY_MS
  const max = retry.maxDelayMs ?? DEFAULT_RETRY_MAX_DELAY_MS
  const jittered = Math.random() * Math.min(max, base * 2 ** (attempts - 1))
  return Math.max(jittered, retryAfterSeconds * 1000)
}

async function sendWith(
  adapter: Adapter,
  target: PushTarget,
  message: PushMessage,
  signal?: AbortSignal,
): Promise<DeliveryResult> {
  try {
    return await adapter.send(target, message, { signal })
  } catch (error) {
    signal?.throwIfAborted()
    if (!(error instanceof TransportError)) throw error
    const { reason, retryAfterSeconds, written } = error
    return {
      status: written ? "uncertain" : "retryable",
      ...(reason && { reason }),
      ...(retryAfterSeconds !== undefined && { retryAfterSeconds }),
      target,
    }
  }
}
