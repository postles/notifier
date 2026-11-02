import { deepMerge, type PlainObject, withoutUndefined } from "../objects"
import {
  type ApnsLiveActivity,
  type ApnsPushType,
  type PushMessage,
} from "../types"
import { PayloadTooLargeError } from "./errors"

export type ApnsPayload = PlainObject

const DEFAULT_LIMIT = 4096
const LIMITS: Partial<Record<ApnsPushType, number>> = { voip: 5120 }

export function buildPayload(
  pushType: ApnsPushType,
  message: PushMessage,
  nowMs: number,
): ApnsPayload {
  const overrides = message.apns ?? {}
  const alert = withoutUndefined({
    title: message.title,
    subtitle: overrides.subtitle,
    body: message.body,
  })
  const aps = withoutUndefined({
    alert: Object.keys(alert).length > 0 ? alert : undefined,
    badge: message.badge,
    sound: message.sound,
    category: message.category,
    "thread-id": message.threadId,
    "mutable-content": overrides.mutableContent ? 1 : undefined,
    "content-available":
      overrides.contentAvailable || pushType === "background" ? 1 : undefined,
    "interruption-level": overrides.interruptionLevel,
    "relevance-score": overrides.relevanceScore,
    "target-content-id": overrides.targetContentId,
  })
  if (pushType === "liveactivity") {
    if (!overrides.liveActivity) {
      throw new TypeError(
        "The liveactivity push type needs message.apns.liveActivity",
      )
    }
    Object.assign(aps, liveActivityFields(overrides.liveActivity, nowMs))
  }
  return deepMerge({ ...message.data, aps }, overrides.raw ?? {})
}

export function encodePayload(
  pushType: ApnsPushType,
  payload: ApnsPayload,
): string {
  const body = JSON.stringify(payload)
  const size = Buffer.byteLength(body)
  const limit = LIMITS[pushType] ?? DEFAULT_LIMIT
  if (size > limit) throw new PayloadTooLargeError(size, limit)
  return body
}

function liveActivityFields(
  activity: ApnsLiveActivity,
  nowMs: number,
): ApnsPayload {
  return withoutUndefined({
    event: activity.event,
    timestamp: activity.timestamp ?? Math.floor(nowMs / 1000),
    "content-state": activity.contentState,
    "stale-date": "staleDate" in activity ? activity.staleDate : undefined,
    "dismissal-date": activity.dismissalDate,
    "attributes-type":
      activity.event === "start" ? activity.attributesType : undefined,
    attributes: activity.event === "start" ? activity.attributes : undefined,
  })
}
