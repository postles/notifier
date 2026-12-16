import {
  buildPayload as buildApnsPayload,
  deliveryHeaders,
  resolvePushType,
} from "../apns/payload"
import { MessageCache } from "../memo"
import { compact, deepMerge, stringifyValues } from "../objects"
import { type PushMessage, type RawPayload } from "../types"

const BODY_PREFIX = '{"message":{"token":'
const EMPTY_TOKEN = '{"token":""'

interface BodySuffix {
  second: number
  suffix: string | null
}

const suffixes = new MessageCache<BodySuffix>()

export function encodeBody(
  token: string,
  message: PushMessage,
  nowMs: number,
): string {
  const second = Math.floor(nowMs / 1000)
  const { suffix } = suffixes.get(
    message,
    "",
    () => ({ second, suffix: bodySuffix(message, nowMs) }),
    (entry) => entry.second === second,
  )
  return suffix === null
    ? JSON.stringify({ message: buildPayload(token, message, nowMs) })
    : BODY_PREFIX + JSON.stringify(token) + suffix
}

function bodySuffix(message: PushMessage, nowMs: number): string | null {
  const raw = message.fcm?.raw
  if (raw && Object.hasOwn(raw, "token")) return null
  return (
    JSON.stringify(buildPayload("", message, nowMs)).slice(EMPTY_TOKEN.length) +
    "}"
  )
}

export function buildPayload(
  token: string,
  message: PushMessage,
  nowMs: number,
): RawPayload {
  const { title, body, badge, sound, category, fcm = {} } = message
  const dataOnly = fcm.delivery === "data-only"

  const data = dataOnly
    ? {
        ...compact({
          title,
          body,
          message: body,
          sound,
          badge,
          msgcnt: badge,
          category,
          android_channel_id: fcm.channelId,
          tag: fcm.tag,
        }),
        ...message.data,
      }
    : message.data

  const notification = dataOnly
    ? undefined
    : compact({ title, body, image: fcm.image })

  const androidNotification = dataOnly
    ? undefined
    : compact({
        channel_id: fcm.channelId,
        tag: fcm.tag,
        sound,
        notification_count: badge,
        click_action: fcm.clickAction ?? category,
      })

  const android = compact({
    collapse_key: message.collapseKey,
    priority: message.priority === "normal" ? "NORMAL" : "HIGH",
    ttl:
      message.ttlSeconds === undefined ? undefined : `${message.ttlSeconds}s`,
    notification: androidNotification,
  })

  const payload = {
    token,
    ...compact({
      notification,
      data: data && stringifyValues(data),
      android,
      webpush: fcm.webpush,
      apns: fcm.apns
        ? deepMerge(apnsBlock(message, nowMs), fcm.apns)
        : apnsBlock(message, nowMs),
    }),
  }
  return fcm.raw ? deepMerge(payload, fcm.raw) : payload
}

function apnsBlock(message: PushMessage, nowMs: number): RawPayload {
  const pushType = resolvePushType(message)
  return {
    headers: deliveryHeaders(pushType, message, nowMs),
    payload: buildApnsPayload(pushType, message, nowMs, {}),
  }
}
