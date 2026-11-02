import { type PushMessage, type RawPayload } from "../types"
import { isRecord } from "./response"

export function buildFcmMessage(
  token: string,
  message: PushMessage,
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
    priority: message.priority?.toUpperCase(),
    ttl: message.ttl === undefined ? undefined : `${message.ttl}s`,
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
  return fcm.raw ? merge(payload, fcm.raw) : payload
}

/** FCM `data` only takes string values. */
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

/** Drops undefined fields, and returns undefined when none are left. */
function compact(fields: RawPayload): RawPayload | undefined {
  const defined = Object.entries(fields).filter(([, v]) => v !== undefined)
  return defined.length > 0 ? Object.fromEntries(defined) : undefined
}

function merge(base: RawPayload, extra: RawPayload): RawPayload {
  const merged = { ...base }
  for (const [key, value] of Object.entries(extra)) {
    const current = merged[key]
    merged[key] =
      isRecord(current) && isRecord(value) ? merge(current, value) : value
  }
  return merged
}
