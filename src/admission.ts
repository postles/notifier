import { type Adapter } from "./adapter"
import { closedError } from "./http2-errors"
import { type AdmissionLimits, type PushTarget } from "./types"

export const DEFAULT_MAX_QUEUED = 10_000

/** Caps and drains everything sent through one shared adapter. */
export function admit<T extends PushTarget>(
  adapter: Adapter<T>,
  { maxQueued = DEFAULT_MAX_QUEUED }: AdmissionLimits = {},
): Adapter<T> {
  if (!Number.isInteger(maxQueued) || maxQueued < 1) {
    throw new RangeError("maxQueued must be an integer of at least 1")
  }
  let closing = false
  let outstanding = 0

  return {
    async send(target, message, options) {
      if (closing) throw closedError()
      if (outstanding >= maxQueued) {
        return { status: "retryable", reason: "queue_full", target }
      }
      outstanding++
      try {
        return await adapter.send(target, message, options)
      } finally {
        outstanding--
      }
    },

    stats: () => adapter.stats?.() ?? {},

    async close(closeOptions) {
      closing = true
      await adapter.close(closeOptions)
    },
  }
}
