import { type ReceivedRequest } from "../../src/test/fixtures"
import { type BenchPlatform } from "../lib/servers"
import { type BenchMessage } from "./scenarios"

export interface PayloadDiff {
  platform: string
  message: string
  field: string
  legacy?: string
  postles?: string
}

const NAMED_MESSAGES: Array<[string, BenchMessage]> = [
  [
    "Alert with badge, sound and data",
    {
      title: "Your order shipped",
      body: "It arrives on Thursday",
      badge: 3,
      sound: "default",
      data: { orderId: "1234" },
    },
  ],
  [
    "Thread, category and collapse key",
    {
      title: "Your order shipped",
      body: "It arrives on Thursday",
      threadId: "orders",
      category: "ORDER_UPDATE",
      collapseKey: "order-1234",
    },
  ],
  [
    "Normal priority, 1 hour TTL",
    {
      title: "Your order shipped",
      body: "It arrives on Thursday",
      priority: "normal",
      ttlSeconds: 3600,
    },
  ],
  ["Background", { data: { orderId: "1234" }, contentAvailable: true }],
  [
    "Mutable content",
    {
      title: "Your order shipped",
      body: "It arrives on Thursday",
      mutableContent: true,
    },
  ],
]

export const PAYLOAD_MESSAGES = NAMED_MESSAGES.map(([, message]) => message)

export function diffPayloads(
  platform: BenchPlatform,
  legacy: ReceivedRequest[],
  postles: ReceivedRequest[],
): PayloadDiff[] {
  const name = platform === "apns" ? "APNs" : "FCM"
  return NAMED_MESSAGES.flatMap(([message], i) => {
    const before = normalise(legacy[i])
    const after = normalise(postles[i])
    const fields = [...new Set([...before.keys(), ...after.keys()])].sort()
    return fields
      .filter((field) => before.get(field) !== after.get(field))
      .map((field) => ({
        platform: name,
        message,
        field,
        legacy: before.get(field),
        postles: after.get(field),
      }))
  })
}

/** Flattens a request to field paths, with values that change on every send made stable. */
function normalise(request: ReceivedRequest | undefined): Map<string, string> {
  const fields = new Map<string, string>()
  if (!request) return fields
  const nowSeconds = Date.now() / 1000
  for (const [name, value] of Object.entries(request.headers)) {
    if (value === undefined) continue
    let text = String(value)
    if (name === "authorization") text = `${text.split(" ")[0]} <token>`
    if (name === ":authority") text = text.replace(/:\d+$/, "")
    if (name === "apns-expiration" && Number(text) > 0) {
      text = `now + ${Math.round((Number(text) - nowSeconds) / 60) * 60}s`
    }
    fields.set(`header ${name}`, text)
  }
  if (request.body) flatten(JSON.parse(request.body), "body", fields)
  return fields
}

function flatten(value: unknown, path: string, fields: Map<string, string>) {
  if (value !== null && typeof value === "object" && !Array.isArray(value)) {
    for (const [key, child] of Object.entries(value)) {
      flatten(child, `${path}.${key}`, fields)
    }
  } else {
    fields.set(path, JSON.stringify(value))
  }
}
