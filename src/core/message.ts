import type { PlatformOverrides } from "./registry"
import type { Platform } from "./targets"

export type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonValue[]
  | { [key: string]: JsonValue }

export type Duration = `${number}${"s" | "m" | "h" | "d" | "w"}`

type PlatformOverride<P extends Platform> = P extends keyof PlatformOverrides
  ? PlatformOverrides[P]
  : {}

export type Overrides<P extends Platform> = PlatformOverride<P> & {
  raw?: Record<string, JsonValue>
}

export interface Message {
  title?: string
  body?: string
  data?: Record<string, JsonValue>
  badge?: number
  sound?: string
  category?: string
  threadId?: string
  collapseKey?: string
  priority?: "high" | "normal"
  ttl?: number | Duration
  silent?: boolean
  apns?: Overrides<"apns">
  fcm?: Overrides<"fcm">
  web?: Overrides<"web">
  adm?: Overrides<"adm">
}

const unitSeconds = { s: 1, m: 60, h: 3600, d: 86_400, w: 604_800 }

function durationSeconds(duration: Duration): number {
  const unit = duration.slice(-1) as keyof typeof unitSeconds
  return Number(duration.slice(0, -1)) * unitSeconds[unit]
}

export function ttlSeconds(ttl: number | Duration): number {
  const seconds = typeof ttl === "number" ? ttl : durationSeconds(ttl)
  if (!Number.isFinite(seconds) || seconds < 0) {
    throw new RangeError(`Invalid ttl: ${ttl}`)
  }
  return Math.floor(seconds)
}
