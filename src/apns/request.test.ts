import { describe, expect, it } from "vitest"

import { PayloadTooLargeError } from "../errors"
import { apns } from "../targets"
import { type PushMessage } from "../types"
import {
  buildHeaders,
  buildPayload,
  encodePayload,
  encodeRequest,
  resolvePushType,
} from "./payload"
import { type ApnsPushType } from "./types"

const NOW_MS = 1_700_000_000_000
const TOPIC = "com.example.app"

const PUSH_TYPES: ApnsPushType[] = [
  "alert",
  "background",
  "location",
  "voip",
  "complication",
  "fileprovider",
  "mdm",
  "liveactivity",
  "pushtotalk",
]

const liveActivity: PushMessage = {
  title: "Order 42",
  body: "Out for delivery",
  apns: {
    liveActivity: {
      event: "start",
      attributesType: "OrderAttributes",
      attributes: { orderId: "42" },
      contentState: { stage: "shipped" },
      staleDate: 1_700_003_600,
    },
  },
}

describe("APNs headers", () => {
  it("sets the topic suffix, priority, expiration and collapse id per push type", () => {
    const expected: Array<[ApnsPushType, string, string]> = [
      ["alert", "com.example.app", "10"],
      ["background", "com.example.app", "5"],
      ["location", "com.example.app.location-query", "10"],
      ["voip", "com.example.app.voip", "10"],
      ["complication", "com.example.app.complication", "10"],
      ["fileprovider", "com.example.app.pushkit.fileprovider", "10"],
      ["mdm", "com.example.app", "10"],
      ["liveactivity", "com.example.app.push-type.liveactivity", "10"],
      ["pushtotalk", "com.example.app.voip-ptt", "10"],
    ]
    const headers = (pushType: ApnsPushType, message: PushMessage) =>
      buildHeaders({
        pushType,
        target: apns("t", { pushType }),
        message,
        defaultTopic: "com.example.app",
        nowMs: NOW_MS,
      })

    for (const [pushType, topic, priority] of expected) {
      expect(headers(pushType, { title: "Hi" })).toMatchObject({
        "apns-push-type": pushType,
        "apns-topic": topic,
        "apns-priority": priority,
      })
    }
    expect(
      headers("alert", {
        ttlSeconds: 3600,
        collapseKey: "order-42",
        priority: "normal",
      }),
    ).toMatchObject({
      "apns-priority": "5",
      "apns-expiration": "1700003600",
      "apns-collapse-id": "order-42",
    })
    expect(headers("alert", { ttlSeconds: 0 })["apns-expiration"]).toBe("0")
    expect(() => headers("alert", { collapseKey: "x".repeat(65) })).toThrow(
      RangeError,
    )
    expect(resolvePushType(apns("t"), { title: "Hi" })).toBe("alert")
    expect(resolvePushType(apns("t"), { data: { sync: true } })).toBe(
      "background",
    )
    expect(resolvePushType(apns("t"), liveActivity)).toBe("liveactivity")
  })
})

describe("APNs payload", () => {
  it("builds aps from the shared fields, merges raw last and enforces the size limit", () => {
    const message: PushMessage = {
      title: "Your order shipped",
      body: "It arrives on Thursday",
      data: { orderId: "42" },
      badge: 1,
      sound: "default",
      category: "ORDER",
      threadId: "orders",
      apns: {
        subtitle: "Order 42",
        mutableContent: true,
        interruptionLevel: "time-sensitive",
        relevanceScore: 0.5,
        targetContentId: "order-42",
        raw: { aps: { alert: { "launch-image": "box" } }, trace: "abc" },
      },
    }

    expect(buildPayload("alert", message, NOW_MS)).toEqual({
      orderId: "42",
      trace: "abc",
      aps: {
        alert: {
          title: "Your order shipped",
          subtitle: "Order 42",
          body: "It arrives on Thursday",
          "launch-image": "box",
        },
        badge: 1,
        sound: "default",
        category: "ORDER",
        "thread-id": "orders",
        "mutable-content": 1,
        "interruption-level": "time-sensitive",
        "relevance-score": 0.5,
        "target-content-id": "order-42",
      },
    })
    expect(
      buildPayload("background", { data: { sync: true } }, NOW_MS),
    ).toEqual({ sync: true, aps: { "content-available": 1 } })
    expect(buildPayload("liveactivity", liveActivity, NOW_MS)).toEqual({
      aps: {
        alert: { title: "Order 42", body: "Out for delivery" },
        event: "start",
        timestamp: 1_700_000_000,
        "content-state": { stage: "shipped" },
        "stale-date": 1_700_003_600,
        "attributes-type": "OrderAttributes",
        attributes: { orderId: "42" },
      },
    })
    expect(
      buildPayload(
        "liveactivity",
        {
          apns: {
            liveActivity: {
              event: "end",
              timestamp: 1_700_000_100,
              dismissalDate: 1_700_000_200,
            },
          },
        },
        NOW_MS,
      ),
    ).toEqual({
      aps: {
        event: "end",
        timestamp: 1_700_000_100,
        "dismissal-date": 1_700_000_200,
      },
    })

    const sized = (bytes: number) => ({ pad: "x".repeat(bytes - 10) })

    expect(() => encodePayload("alert", sized(4096))).not.toThrow()
    expect(() => encodePayload("alert", sized(4097))).toThrow(
      new PayloadTooLargeError(4097, 4096),
    )
    expect(() => encodePayload("voip", sized(5120))).not.toThrow()
    expect(() => encodePayload("voip", sized(5121))).toThrow(
      new PayloadTooLargeError(5121, 5120),
    )
  })
})

describe("APNs request cache", () => {
  it("encodes every push type exactly as the builders do, without apns-id", () => {
    for (const pushType of PUSH_TYPES) {
      const message: PushMessage = {
        ...liveActivity,
        ttlSeconds: 60,
        collapseKey: "order-42",
      }
      const target = apns("t", { pushType })
      const request = encodeRequest(target, message, TOPIC, NOW_MS)

      expect(request.body).toBe(
        encodePayload(pushType, buildPayload(pushType, message, NOW_MS)),
      )
      expect(request.headers).toEqual(
        buildHeaders({
          pushType,
          target,
          message,
          defaultTopic: TOPIC,
          nowMs: NOW_MS,
        }),
      )
      expect(request.headers).not.toHaveProperty("apns-id")
    }
  })

  it("builds once per message, push type and topic", () => {
    let builds = 0
    const message: PushMessage = {
      title: "Your order shipped",
      get data() {
        builds++
        return { orderId: "42" }
      },
    }

    for (let i = 0; i < 1000; i++) {
      encodeRequest(apns(`device-${i}`), message, TOPIC, NOW_MS)
    }
    expect(builds).toBe(1)
    encodeRequest(
      apns("t", { topic: "com.example.other" }),
      message,
      TOPIC,
      NOW_MS,
    )
    expect(builds).toBe(2)
    encodeRequest(apns("t", { pushType: "voip" }), message, TOPIC, NOW_MS)
    expect(builds).toBe(3)
  })

  it("rebuilds a cached message in a later clock second", () => {
    const message: PushMessage = { title: "Hi", ttlSeconds: 60 }
    const expiration = (nowMs: number) =>
      encodeRequest(apns("t"), message, TOPIC, nowMs).headers["apns-expiration"]

    expect(expiration(NOW_MS)).toBe("1700000060")
    expect(expiration(NOW_MS + 999)).toBe("1700000060")
    expect(expiration(NOW_MS + 3_600_000)).toBe("1700003660")
  })

  it("rejects an oversized payload for every target", () => {
    const message: PushMessage = {
      title: "Hi",
      data: { pad: "x".repeat(5000) },
    }

    for (const token of ["a", "b", "c"]) {
      expect(() => encodeRequest(apns(token), message, TOPIC, NOW_MS)).toThrow(
        PayloadTooLargeError,
      )
    }
  })
})
