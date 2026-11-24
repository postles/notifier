import { PayloadTooLargeError } from "../errors"
import { MessageCache } from "../memo"
import { compact, deepMerge, stringifyValues } from "../objects"
import { type PushMessage, type RawPayload } from "../types"

const DATA_LIMIT = 6144
const MIN_EXPIRES_AFTER = 60
const MAX_EXPIRES_AFTER = 2_678_400

const bodies = new MessageCache<string>()

export function encodeBody(message: PushMessage): string {
  return bodies.get(message, "", () => JSON.stringify(buildPayload(message)))
}

// https://developer.amazon.com/docs/adm/send-message.html#request-format
export function buildPayload(message: PushMessage): RawPayload {
  const { title, body, sound, badge, category, threadId, adm = {} } = message
  const payload = {
    data: stringifyValues({
      ...compact({ title, body, sound, badge, category, threadId }),
      ...message.data,
    }),
    ...compact({
      consolidationKey: adm.consolidationKey ?? message.collapseKey,
      expiresAfter: expiresAfter(message.ttlSeconds),
      priority: message.priority,
    }),
  }
  const merged = adm.raw ? deepMerge(payload, adm.raw) : payload
  const size = Buffer.byteLength(JSON.stringify(merged.data ?? {}))
  if (size > DATA_LIMIT) throw new PayloadTooLargeError(size, DATA_LIMIT)
  return merged
}

function expiresAfter(ttlSeconds: number | undefined): number | undefined {
  if (ttlSeconds === undefined) return undefined
  const seconds = Math.round(ttlSeconds)
  return Math.min(MAX_EXPIRES_AFTER, Math.max(MIN_EXPIRES_AFTER, seconds))
}
