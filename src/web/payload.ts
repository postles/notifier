import { type OutgoingHttpHeaders } from "node:http2"

import { InvalidMessageError, PayloadTooLargeError } from "../errors"
import { MessageCache } from "../memo"
import { compact, deepMerge, isPlainObject } from "../objects"
import { type PushMessage, type RawPayload } from "../types"
import { encryptedLength } from "./encrypt"

export const BODY_LIMIT = 4096
const DEFAULT_TTL_SECONDS = 2_419_200
const TOPIC = /^[A-Za-z0-9_-]{1,32}$/

export interface EncodedPush {
  plaintext: Buffer
  headers: OutgoingHttpHeaders
}

const encoded = new MessageCache<EncodedPush>()

export function encodePush(message: PushMessage): EncodedPush {
  return encoded.get(message, "", () => {
    const plaintext = Buffer.from(JSON.stringify(buildPayload(message)))
    const size = encryptedLength(plaintext.length)
    if (size > BODY_LIMIT) throw new PayloadTooLargeError(size, BODY_LIMIT)
    return { plaintext, headers: buildHeaders(message) }
  })
}

export function buildPayload(message: PushMessage): RawPayload {
  const { title, body, badge, sound, data, web = {} } = message
  const { icon, image, url } = web
  const payload = web.declarative
    ? {
        web_push: 8030,
        notification: compact({
          title,
          body,
          navigate: url,
          app_badge: badge,
          icon,
          image,
          data,
        }),
      }
    : (compact({ title, body, badge, sound, icon, image, url, data }) ?? {})
  const merged = web.raw ? deepMerge(payload, web.raw) : payload
  if (web.declarative) assertDeclarative(merged)
  return merged
}

// https://webkit.org/blog/16535/meet-declarative-web-push/
function assertDeclarative(payload: RawPayload): void {
  const notification = payload.notification
  if (
    !isPlainObject(notification) ||
    !notification.title ||
    !notification.navigate
  ) {
    throw new InvalidMessageError(
      "Declarative Web Push needs notification.title and notification.navigate",
    )
  }
}

// https://www.rfc-editor.org/rfc/rfc8030#section-5.2
function buildHeaders(message: PushMessage): OutgoingHttpHeaders {
  const { web = {} } = message
  const topic = web.topic ?? message.collapseKey
  if (topic !== undefined && !TOPIC.test(topic)) {
    throw new InvalidMessageError(
      `Web Push topic must be URL-safe base64 of at most 32 characters, got "${topic}"`,
    )
  }
  return {
    "content-encoding": "aes128gcm",
    "content-type": web.declarative
      ? "application/notification+json"
      : "application/octet-stream",
    ttl: String(
      Math.max(0, Math.round(message.ttlSeconds ?? DEFAULT_TTL_SECONDS)),
    ),
    ...compact({ urgency: web.urgency ?? message.priority, topic }),
  }
}
