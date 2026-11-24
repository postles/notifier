import { type OutgoingHttpHeaders } from "node:http2"

import { PayloadTooLargeError } from "../errors"
import { MessageCache } from "../memo"
import { compact, deepMerge, type PlainObject } from "../objects"
import { type PushMessage } from "../types"
import {
  type ApnsLiveActivity,
  type ApnsPushType,
  type ApnsTarget,
} from "./types"

export type ApnsPayload = PlainObject

const DEFAULT_PAYLOAD_LIMIT = 4096
const PAYLOAD_LIMITS: Partial<Record<ApnsPushType, number>> = { voip: 5120 }

const MAX_COLLAPSE_ID_BYTES = 64

const TOPIC_SUFFIXES: Record<ApnsPushType, string> = {
  alert: "",
  background: "",
  location: ".location-query",
  voip: ".voip",
  complication: ".complication",
  fileprovider: ".pushkit.fileprovider",
  mdm: "",
  liveactivity: ".push-type.liveactivity",
  pushtotalk: ".voip-ptt",
}

export interface ApnsRequest {
  second: number
  body: string
  headers: OutgoingHttpHeaders
}

const requests = new MessageCache<ApnsRequest>()

export function encodeRequest(
  target: ApnsTarget,
  message: PushMessage,
  defaultTopic: string | undefined,
  nowMs: number,
): ApnsRequest {
  const pushType = resolvePushType(target, message)
  const second = Math.floor(nowMs / 1000)
  return requests.get(
    message,
    `${pushType} ${target.topic ?? defaultTopic}`,
    () => ({
      second,
      body: encodePayload(pushType, buildPayload(pushType, message, nowMs)),
      headers: buildHeaders({ pushType, target, message, defaultTopic, nowMs }),
    }),
    (entry) => entry.second === second,
  )
}

export interface HeaderOptions {
  pushType: ApnsPushType
  target: ApnsTarget
  message: PushMessage
  defaultTopic: string | undefined
  nowMs: number
}

export function resolvePushType(
  target: ApnsTarget,
  message: PushMessage,
): ApnsPushType {
  if (target.pushType) return target.pushType
  if (message.apns?.liveActivity) return "liveactivity"
  const visible =
    message.title ??
    message.body ??
    message.apns?.subtitle ??
    message.sound ??
    message.badge
  return visible === undefined ? "background" : "alert"
}

export function buildHeaders(options: HeaderOptions): OutgoingHttpHeaders {
  const { pushType, message } = options
  const headers: OutgoingHttpHeaders = {
    "apns-push-type": pushType,
    "apns-topic": topicFor(
      pushType,
      options.target.topic ?? options.defaultTopic,
    ),
    "apns-priority":
      pushType === "background" || message.priority === "normal" ? "5" : "10",
  }
  if (message.ttlSeconds !== undefined) {
    headers["apns-expiration"] =
      message.ttlSeconds === 0
        ? "0"
        : String(Math.floor(options.nowMs / 1000) + message.ttlSeconds)
  }
  if (message.collapseKey !== undefined) {
    if (Buffer.byteLength(message.collapseKey) > MAX_COLLAPSE_ID_BYTES) {
      throw new RangeError(
        `APNs collapse id must be at most ${MAX_COLLAPSE_ID_BYTES} bytes`,
      )
    }
    headers["apns-collapse-id"] = message.collapseKey
  }
  return headers
}

export function buildPayload(
  pushType: ApnsPushType,
  message: PushMessage,
  nowMs: number,
): ApnsPayload {
  const overrides = message.apns ?? {}
  const activity =
    pushType === "liveactivity" ? overrides.liveActivity : undefined
  if (pushType === "liveactivity" && !activity) {
    throw new TypeError(
      "The liveactivity push type needs message.apns.liveActivity",
    )
  }
  const aps = {
    ...compact({
      alert: compact({
        title: message.title,
        subtitle: overrides.subtitle,
        body: message.body,
      }),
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
    }),
    ...(activity && liveActivityFields(activity, nowMs)),
  }
  return deepMerge({ ...message.data, aps }, overrides.raw ?? {})
}

export function encodePayload(
  pushType: ApnsPushType,
  payload: ApnsPayload,
): string {
  const body = JSON.stringify(payload)
  const size = Buffer.byteLength(body)
  const limit = PAYLOAD_LIMITS[pushType] ?? DEFAULT_PAYLOAD_LIMIT
  if (size > limit) throw new PayloadTooLargeError(size, limit)
  return body
}

function topicFor(pushType: ApnsPushType, topic: string | undefined): string {
  if (!topic) {
    throw new TypeError("APNs needs a topic: set it in the config or target")
  }
  const suffix = TOPIC_SUFFIXES[pushType]
  return topic.endsWith(suffix) ? topic : topic + suffix
}

function liveActivityFields(
  activity: ApnsLiveActivity,
  nowMs: number,
): ApnsPayload | undefined {
  return compact({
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
