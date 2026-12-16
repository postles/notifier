import { type OutgoingHttpHeaders } from "node:http2"

import { InvalidMessageError, PayloadTooLargeError } from "../errors"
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
  const pushType = resolvePushType(message, target.pushType)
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
  message: PushMessage,
  pushType?: ApnsPushType,
): ApnsPushType {
  if (pushType) return pushType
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
  if (message.collapseKey !== undefined && !isCollapseId(message.collapseKey)) {
    throw new InvalidMessageError(
      `APNs collapse id must be at most ${MAX_COLLAPSE_ID_BYTES} bytes`,
    )
  }
  return {
    "apns-topic": topicFor(
      pushType,
      options.target.topic ?? options.defaultTopic,
    ),
    ...deliveryHeaders(pushType, message, options.nowMs),
  }
}

export function deliveryHeaders(
  pushType: ApnsPushType,
  message: PushMessage,
  nowMs: number,
): Record<string, string> {
  const headers: Record<string, string> = {
    "apns-push-type": pushType,
    "apns-priority":
      pushType === "background" || message.priority === "normal" ? "5" : "10",
  }
  if (message.ttlSeconds !== undefined) {
    headers["apns-expiration"] =
      message.ttlSeconds === 0
        ? "0"
        : String(Math.floor(nowMs / 1000) + message.ttlSeconds)
  }
  if (message.collapseKey !== undefined && isCollapseId(message.collapseKey)) {
    headers["apns-collapse-id"] = message.collapseKey
  }
  return headers
}

function isCollapseId(collapseKey: string): boolean {
  return Buffer.byteLength(collapseKey) <= MAX_COLLAPSE_ID_BYTES
}

export function buildPayload(
  pushType: ApnsPushType,
  message: PushMessage,
  nowMs: number,
  data = message.data,
): ApnsPayload {
  const overrides = message.apns ?? {}
  const activity =
    pushType === "liveactivity" ? overrides.liveActivity : undefined
  if (pushType === "liveactivity" && !activity) {
    throw new InvalidMessageError(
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
  return deepMerge({ ...data, aps }, overrides.raw ?? {})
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
    throw new InvalidMessageError(
      "APNs needs a topic: set it in the config or target",
    )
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
