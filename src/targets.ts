import { type AdmTarget } from "./adm/types"
import { type ApnsTarget } from "./apns/types"
import { type FcmTarget } from "./fcm/types"
import { type WebPushSubscription, type WebTarget } from "./web/types"

export function apns(
  token: string,
  options: Omit<ApnsTarget, "platform" | "token"> = {},
): ApnsTarget {
  return { platform: "apns", token, ...options }
}

export function fcm(token: string): FcmTarget {
  return { platform: "fcm", token }
}

export function web(subscription: WebPushSubscription): WebTarget {
  return { platform: "web", subscription }
}

export function adm(token: string): AdmTarget {
  return { platform: "adm", token }
}
