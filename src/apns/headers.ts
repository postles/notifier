import { randomUUID } from "node:crypto"
import { type OutgoingHttpHeaders } from "node:http2"

import { type ApnsPushType, type ApnsTarget, type PushMessage } from "../types"

const MAX_COLLAPSE_ID_BYTES = 64

// Per https://developer.apple.com/documentation/usernotifications/sending-notification-requests-to-apns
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
    "apns-id": randomUUID(),
  }
  if (message.ttl !== undefined) {
    headers["apns-expiration"] =
      message.ttl === 0
        ? "0"
        : String(Math.floor(options.nowMs / 1000) + message.ttl)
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

function topicFor(pushType: ApnsPushType, topic: string | undefined): string {
  if (!topic) {
    throw new TypeError("APNs needs a topic: set it in the config or target")
  }
  const suffix = TOPIC_SUFFIXES[pushType]
  return topic.endsWith(suffix) ? topic : topic + suffix
}
