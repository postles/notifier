import {
  type AdmTarget,
  type ApnsTarget,
  type FcmTarget,
  type PushSubscription,
  type WebTarget,
} from "./types"

export function apns(
  token: string,
  options: Omit<ApnsTarget, "platform" | "token"> = {},
): ApnsTarget {
  return { platform: "apns", token, ...options }
}

export function fcm(token: string): FcmTarget {
  return { platform: "fcm", token }
}

export function web(subscription: PushSubscription): WebTarget {
  return { platform: "web", subscription }
}

export function adm(token: string): AdmTarget {
  return { platform: "adm", token }
}
