import { deepMerge, withoutUndefined } from "../objects"
import { type PushMessage, type RawPayload } from "../types"

export function buildFcmMessage(
  token: string,
  message: PushMessage,
): RawPayload {
  const { title, body, badge, sound, category, fcm = {} } = message
  const dataOnly = fcm.delivery === "data-only"

  const data = dataOnly
    ? {
        ...withoutUndefined({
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
  return fcm.raw ? deepMerge(payload, fcm.raw) : payload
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

function compact(fields: RawPayload): RawPayload | undefined {
  const defined = withoutUndefined(fields)
  return Object.keys(defined).length > 0 ? defined : undefined
}
