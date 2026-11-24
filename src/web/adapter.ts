import { ECDH } from "node:crypto"

import { type Adapter, type AdapterOptions } from "../adapter"
import { HttpsClient } from "../https"
import { header, toSendResult } from "../response"
import { encrypt, type SubscriberKeys } from "./encrypt"
import { encodePush } from "./payload"
import { WEB_STATUS, webReason } from "./statuses"
import {
  type WebConfig,
  type WebPushSubscription,
  type WebTarget,
} from "./types"
import { createVapidSigner } from "./vapid"

export function createWebAdapter(
  config: WebConfig,
  options: AdapterOptions = {},
): Adapter<WebTarget> {
  const now = options.now ?? Date.now
  const vapid = createVapidSigner(config, now)
  const http = new HttpsClient(options)

  return {
    async send(target, message, { signal }) {
      const subscriber = readSubscription(target.subscription)
      if (!subscriber) return { status: "invalid_token", target }
      const { plaintext, headers } = encodePush(message)
      const body = encrypt(plaintext, subscriber.keys)
      const response = await http.request(subscriber.endpoint.href, {
        headers: {
          ...headers,
          "content-length": body.length,
          authorization: await vapid.authorization(subscriber.endpoint.origin),
        },
        body,
        signal,
      })
      return toSendResult(response, {
        target,
        nowMs: now(),
        id: header(response, "location"),
        reason: webReason(response),
        statusByReason: WEB_STATUS,
      })
    },

    close: (closeOptions) => http.close(closeOptions),
    stats: () => ({ web: http.stats() }),
  }
}

interface Subscriber {
  endpoint: URL
  keys: SubscriberKeys
}

function readSubscription({
  endpoint,
  keys,
}: WebPushSubscription): Subscriber | undefined {
  const url = URL.parse(endpoint)
  if (url?.protocol !== "https:") return undefined
  const p256dh = Buffer.from(keys?.p256dh ?? "", "base64url")
  const auth = Buffer.from(keys?.auth ?? "", "base64url")
  if (auth.length !== 16 || !isPublicKey(p256dh)) return undefined
  return { endpoint: url, keys: { p256dh, auth } }
}

function isPublicKey(key: Buffer): boolean {
  if (key.length !== 65 || key[0] !== 0x04) return false
  try {
    ECDH.convertKey(key, "prime256v1")
    return true
  } catch {
    return false
  }
}
