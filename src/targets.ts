import { type AdmTarget } from "./adm/types"
import { type ApnsTarget } from "./apns/types"
import { type FcmTarget } from "./fcm/types"
import { type WebPushSubscription, type WebTarget } from "./web/types"
import { type PushInput, type PushTarget } from "./types"

export function detectPlatform(token: string): "apns" | "fcm" | "adm" {
  if (/^[0-9a-f]+$/i.test(token)) return "apns"
  if (/^amzn1\.adm/i.test(token)) return "adm"
  return "fcm"
}

export function resolveTarget(input: PushInput): PushTarget {
  if (typeof input !== "string") {
    return "platform" in input ? input : web(input)
  }
  const platform = detectPlatform(input)
  if (platform === "apns") return apns(input)
  if (platform === "adm") return adm(input)
  return fcm(input)
}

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
