import { setTimeout as delay } from "node:timers/promises"

import { type Adapter } from "./adapter"
import { DEFAULT_REQUEST_TIMEOUT_MS } from "./http2"
import { closedError } from "./http2-errors"
import { type AdmissionLimits, type PushTarget } from "./types"

export const DEFAULT_MAX_QUEUED = 10_000

const EMPTY_STATS = { sessions: 0, inFlight: 0, queued: 0 }

export interface AdmissionOptions extends AdmissionLimits {
  /** Longest a send waits for a pause or the rate limit before it gives up. */
  maxWaitMs?: number
  now?: () => number
}

/** Caps, paces and drains everything sent through one shared adapter. */
export function admit<T extends PushTarget>(
  adapter: Adapter<T>,
  options: AdmissionOptions = {},
): Adapter<T> {
  const {
    maxQueued = DEFAULT_MAX_QUEUED,
    maxWaitMs = DEFAULT_REQUEST_TIMEOUT_MS,
    now = Date.now,
  } = options
  if (!Number.isInteger(maxQueued) || maxQueued < 1) {
    throw new RangeError("maxQueued must be an integer of at least 1")
  }
  const bucket = options.rateLimit && tokenBucket(options.rateLimit, now)
  const closing = new AbortController()
  let outstanding = 0
  let waiting = 0
  let pausedUntil = 0

  const wait = async (ms: number, signal: AbortSignal | undefined) => {
    waiting++
    try {
      const signals = signal ? [signal, closing.signal] : [closing.signal]
      await delay(ms, undefined, { signal: AbortSignal.any(signals) })
    } catch (error) {
      throw closing.signal.aborted ? closedError() : error
    } finally {
      waiting--
    }
  }

  return {
    origin: adapter.origin,

    async send(target, message, sendOptions) {
      if (closing.signal.aborted) throw closedError()
      if (outstanding >= maxQueued) {
        return { status: "retryable", reason: "queue_full", target }
      }
      outstanding++
      try {
        const ms = Math.max(pausedUntil - now(), bucket?.reserve() ?? 0)
        if (ms > maxWaitMs) {
          bucket?.refund()
          const retryAfterSeconds = Math.ceil(ms / 1000)
          return { status: "retryable", retryAfterSeconds, target }
        }
        if (ms > 0) await wait(ms, sendOptions.signal)
        const result = await adapter.send(target, message, sendOptions)
        if (result.status === "retryable" && result.retryAfterSeconds) {
          const until = now() + result.retryAfterSeconds * 1000
          pausedUntil = Math.max(pausedUntil, until)
        }
        return result
      } finally {
        outstanding--
      }
    },

    stats() {
      const stats = adapter.stats?.() ?? {}
      if (!adapter.origin) return stats
      const own = stats[adapter.origin] ?? EMPTY_STATS
      const paused = pausedUntil > now() ? { pausedUntil } : {}
      const queued = own.queued + waiting
      return { ...stats, [adapter.origin]: { ...own, queued, ...paused } }
    },

    async close(closeOptions) {
      closing.abort()
      await adapter.close(closeOptions)
    },
  }
}

function tokenBucket({ perSecond }: { perSecond: number }, now: () => number) {
  if (!(perSecond > 0)) {
    throw new RangeError("rateLimit.perSecond must be above 0")
  }
  let tokens = perSecond
  let updated = now()
  return {
    reserve(): number {
      const time = now()
      const refilled = ((time - updated) * perSecond) / 1000
      tokens = Math.min(perSecond, tokens + refilled)
      updated = time
      tokens--
      return tokens >= 0 ? 0 : (-tokens * 1000) / perSecond
    },
    refund() {
      tokens++
    },
  }
}
