import { MessageCache } from "../memo"
import { compact, deepMerge } from "../objects"
import { type PushMessage, type RawPayload } from "../types"

const BODY_PREFIX = '{"message":{"token":'
const EMPTY_TOKEN = '{"token":""'

const suffixes = new MessageCache<string | null>()

export function encodeBody(token: string, message: PushMessage): string {
  const suffix = suffixes.get(message, "", () => bodySuffix(message))
  return suffix === null
    ? JSON.stringify({ message: buildPayload(token, message) })
    : BODY_PREFIX + JSON.stringify(token) + suffix
}

function bodySuffix(message: PushMessage): string | null {
  const raw = message.fcm?.raw
  if (raw && Object.hasOwn(raw, "token")) return null
  return (
    JSON.stringify(buildPayload("", message)).slice(EMPTY_TOKEN.length) + "}"
  )
}

export function buildPayload(token: string, message: PushMessage): RawPayload {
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
    priority: message.priority?.toUpperCase(),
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
      apns: fcm.apns,
    }),
  }
  return fcm.raw ? deepMerge(payload, fcm.raw) : payload
}

function stringifyValues(
  data: Record<string, unknown>,
): Record<string, string> {
  const strings: Record<string, string> = {}
  for (const [key, value] of Object.entries(data)) {
    if (value === undefined || value === null) continue
    strings[key] = typeof value === "string" ? value : JSON.stringify(value)
  }
  return strings
}
