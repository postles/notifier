export type Platform = "apns" | "fcm" | "web" | "adm"

export type ApnsPushType =
  | "alert"
  | "background"
  | "voip"
  | "liveactivity"
  | "location"
  | "complication"
  | "fileprovider"
  | "mdm"
  | "pushtotalk"

export interface ApnsTarget {
  platform: "apns"
  token: string
  pushType: ApnsPushType
  topic?: string
}

export interface FcmTarget {
  platform: "fcm"
  token: string
}

export interface WebPushSubscription {
  endpoint: string
  expirationTime?: number | null
  keys: {
    p256dh: string
    auth: string
  }
}

export interface WebTarget {
  platform: "web"
  subscription: WebPushSubscription
}

export interface AdmTarget {
  platform: "adm"
  registrationId: string
}

export type Target = ApnsTarget | FcmTarget | WebTarget | AdmTarget

export type TargetFor<P extends Platform> = Extract<Target, { platform: P }>

export interface ApnsTargetOptions {
  pushType?: ApnsPushType
  topic?: string
}

type ApnsHelperOptions = Omit<ApnsTargetOptions, "pushType">

function apnsTarget(
  token: string,
  options: ApnsTargetOptions = {},
): ApnsTarget {
  return {
    platform: "apns",
    token,
    pushType: options.pushType ?? "alert",
    ...(options.topic === undefined ? {} : { topic: options.topic }),
  }
}

export const apns = Object.assign(apnsTarget, {
  voip: (token: string, options?: ApnsHelperOptions) =>
    apnsTarget(token, { ...options, pushType: "voip" }),
  background: (token: string, options?: ApnsHelperOptions) =>
    apnsTarget(token, { ...options, pushType: "background" }),
  liveActivity: (token: string, options?: ApnsHelperOptions) =>
    apnsTarget(token, { ...options, pushType: "liveactivity" }),
})

export function fcm(token: string): FcmTarget {
  return { platform: "fcm", token }
}

export function web(subscription: WebPushSubscription): WebTarget {
  return { platform: "web", subscription }
}

export function adm(registrationId: string): AdmTarget {
  return { platform: "adm", registrationId }
}

export function targetKey(target: Target): string {
  switch (target.platform) {
    case "apns":
    case "fcm":
      return `${target.platform}:${target.token}`
    case "web":
      return `web:${target.subscription.endpoint}`
    case "adm":
      return `adm:${target.registrationId}`
  }
}
