import { afterEach, describe, expect, it } from "vitest"

import { type Adapter } from "../adapter"
import { CredentialError } from "../errors"
import { fcm } from "../targets"
import {
  type JsonReply as Reply,
  type JsonServer,
  type ReceivedRequest as Received,
  serveJson,
  testKeys,
} from "../test/fixtures"
import { type PushMessage } from "../types"
import { createFcmAdapter, type FcmAdapterOptions } from "./adapter"
import { buildPayload, encodeBody } from "./payload"
import { type FcmTarget } from "./types"

const config = {
  projectId: "demo-project",
  clientEmail: "sender@demo-project.iam.gserviceaccount.com",
  privateKey: testKeys.rsa.escapedPem,
}
const target = fcm("device-1")

let server: JsonServer | undefined
let adapter: Adapter<FcmTarget> | undefined

afterEach(async () => {
  await adapter?.close()
  await server?.close()
})

async function startFcm(
  handle: (request: Received) => Reply | Promise<Reply>,
  options: Omit<FcmAdapterOptions, "connect" | "origin" | "tokenUrl"> = {},
) {
  server = await serveJson(handle)
  adapter = createFcmAdapter(config, {
    ...options,
    connect: { ca: server.ca },
    origin: server.origin,
    tokenUrl: `${server.origin}/token`,
  })
  return { adapter, received: server.received }
}

const sends = (received: Received[]) =>
  received.filter((request) => request.path !== "/token")

const authorization = (request: Received) => request.headers.authorization

const sentMessage = (request: Received | undefined) =>
  JSON.parse(request?.body ?? "{}").message

const fcmError = (status: number, errorCode: string, message = "") => ({
  status,
  body: {
    error: {
      code: status,
      message,
      details: [
        {
          "@type": "type.googleapis.com/google.firebase.fcm.v1.FcmError",
          errorCode,
        },
      ],
    },
  },
})

describe("createFcmAdapter", () => {
  it("shares one token refresh across concurrent sends and refreshes before expiry", async () => {
    let now = 1_700_000_000_000
    let issued = 0
    const { adapter, received } = await startFcm(
      async ({ path }) => {
        if (path !== "/token") return { status: 200, body: { name: "m" } }
        await new Promise((resolve) => setTimeout(resolve, 20))
        return {
          status: 200,
          body: { access_token: `token-${++issued}`, expires_in: 3600 },
        }
      },
      { now: () => now },
    )

    await Promise.all(
      Array.from({ length: 20 }, () => adapter.send(target, {}, {})),
    )
    now += 3_299_000
    await adapter.send(target, {}, {})
    now += 1_000
    await adapter.send(target, {}, {})

    const tokenRequest = new URLSearchParams(received[0]?.body)
    const claims = JSON.parse(
      Buffer.from(
        tokenRequest.get("assertion")?.split(".")[1] ?? "",
        "base64url",
      ).toString("utf8"),
    )
    expect(issued).toBe(2)
    expect(sends(received).map(authorization)).toEqual([
      ...Array(21).fill("Bearer token-1"),
      "Bearer token-2",
    ])
    expect(sends(received)[0]?.path).toBe(
      "/v1/projects/demo-project/messages:send",
    )
    expect(tokenRequest.get("grant_type")).toBe(
      "urn:ietf:params:oauth:grant-type:jwt-bearer",
    )
    expect(claims).toMatchObject({
      iss: config.clientEmail,
      scope: "https://www.googleapis.com/auth/firebase.messaging",
      aud: `${server?.origin}/token`,
    })
  })

  it("reports auth_error when Google refuses the account and throws CredentialError for a malformed one", async () => {
    const { adapter } = await startFcm(() => ({
      status: 400,
      body: { error: "invalid_grant", error_description: "Invalid JWT" },
    }))

    const result = await adapter.send(target, { title: "Hi" }, {})

    expect(result).toEqual({ status: "auth_error", target })
    expect(() =>
      createFcmAdapter({ ...config, privateKey: "not a key" }),
    ).toThrow(CredentialError)
  })

  it("maps every FCM error code to a result", async () => {
    const replies: Record<string, Reply> = {
      ok: { status: 200, body: { name: "projects/demo-project/messages/1" } },
      unregistered: fcmError(404, "UNREGISTERED"),
      mismatch: fcmError(403, "SENDER_ID_MISMATCH"),
      badToken: fcmError(
        400,
        "INVALID_ARGUMENT",
        "The registration token is not a valid FCM registration token",
      ),
      badPayload: fcmError(
        400,
        "INVALID_ARGUMENT",
        "Invalid value at 'message.android.ttl'",
      ),
      quota: {
        ...fcmError(429, "QUOTA_EXCEEDED"),
        headers: { "retry-after": "60" },
      },
      unavailable: {
        ...fcmError(503, "UNAVAILABLE"),
        headers: { "retry-after": "5" },
      },
      internal: fcmError(500, "INTERNAL"),
      thirdParty: fcmError(401, "THIRD_PARTY_AUTH_ERROR"),
      unspecified: fcmError(400, "UNSPECIFIED_ERROR"),
    }
    const { adapter } = await startFcm((request) => {
      if (request.path === "/token") {
        return { status: 200, body: { access_token: "t", expires_in: 3600 } }
      }
      return replies[sentMessage(request).token] ?? { status: 500 }
    })

    const results = await Promise.all(
      Object.keys(replies).map(async (token) => {
        const { target, ...result } = await adapter.send(fcm(token), {}, {})
        return [token, result] as const
      }),
    )

    expect(Object.fromEntries(results)).toEqual({
      ok: { status: "sent", id: "projects/demo-project/messages/1" },
      unregistered: { status: "invalid_token", reason: "UNREGISTERED" },
      mismatch: { status: "invalid_token", reason: "SENDER_ID_MISMATCH" },
      badToken: { status: "invalid_token", reason: "INVALID_ARGUMENT" },
      badPayload: { status: "rejected", reason: "INVALID_ARGUMENT" },
      quota: {
        status: "retryable",
        reason: "QUOTA_EXCEEDED",
        retryAfterSeconds: 60,
      },
      unavailable: {
        status: "retryable",
        reason: "UNAVAILABLE",
        retryAfterSeconds: 5,
      },
      internal: { status: "retryable", reason: "INTERNAL" },
      thirdParty: { status: "auth_error", reason: "THIRD_PARTY_AUTH_ERROR" },
      unspecified: { status: "rejected", reason: "UNSPECIFIED_ERROR" },
    })
  })

  it("maps shared fields for notification delivery and moves them into data for data-only delivery", async () => {
    const { adapter, received } = await startFcm(({ path }) =>
      path === "/token"
        ? { status: 200, body: { access_token: "t", expires_in: 3600 } }
        : { status: 200, body: { name: "m" } },
    )
    const message: PushMessage = {
      title: "Your order shipped",
      body: "It arrives on Thursday",
      data: { orderId: 42, url: "/orders/42", empty: null },
      badge: 2,
      sound: "default",
      category: "orders",
      collapseKey: "order-42",
      ttlSeconds: 3600,
      priority: "high",
      fcm: {
        channelId: "orders",
        tag: "order-42",
        webpush: { headers: { Urgency: "high" } },
        raw: { android: { direct_boot_ok: true } },
      },
    }

    await adapter.send(target, message, {})
    await adapter.send(
      target,
      {
        ...message,
        fcm: { delivery: "data-only", channelId: "orders", tag: "order-42" },
      },
      {},
    )

    const [notification, dataOnly] = sends(received).map(sentMessage)
    expect(notification).toEqual({
      token: "device-1",
      notification: {
        title: "Your order shipped",
        body: "It arrives on Thursday",
      },
      data: { orderId: "42", url: "/orders/42" },
      android: {
        collapse_key: "order-42",
        priority: "HIGH",
        ttl: "3600s",
        direct_boot_ok: true,
        notification: {
          channel_id: "orders",
          tag: "order-42",
          sound: "default",
          notification_count: 2,
          click_action: "orders",
        },
      },
      webpush: { headers: { Urgency: "high" } },
    })
    expect(dataOnly).toEqual({
      token: "device-1",
      data: {
        title: "Your order shipped",
        body: "It arrives on Thursday",
        message: "It arrives on Thursday",
        sound: "default",
        badge: "2",
        msgcnt: "2",
        category: "orders",
        android_channel_id: "orders",
        tag: "order-42",
        orderId: "42",
        url: "/orders/42",
      },
      android: { collapse_key: "order-42", priority: "HIGH", ttl: "3600s" },
    })
  })

  it("leaves out id without a message name and retryAfterSeconds unless retryable", async () => {
    const replies: Record<string, Reply> = {
      ok: { status: 200, body: {} },
      bad: {
        ...fcmError(400, "INVALID_ARGUMENT"),
        headers: { "retry-after": "60" },
      },
    }
    const { adapter } = await startFcm((request) => {
      if (request.path === "/token") {
        return { status: 200, body: { access_token: "t", expires_in: 3600 } }
      }
      return replies[sentMessage(request).token] ?? { status: 500 }
    })

    const sent = await adapter.send(fcm("ok"), {}, {})
    const rejected = await adapter.send(fcm("bad"), {}, {})

    expect(Object.keys(sent)).toEqual(["status", "target"])
    expect(Object.keys(rejected)).toEqual(["status", "reason", "target"])
  })
})

describe("encodeBody", () => {
  it("splices any token into the cached body byte for byte", () => {
    const rawToken: PushMessage = {
      title: "Hi",
      fcm: { raw: { token: "raw" } },
    }
    const messages: PushMessage[] = [
      {},
      { title: "Your order shipped", data: { orderId: 42 }, ttlSeconds: 60 },
      { body: "It arrives on Thursday", fcm: { delivery: "data-only" } },
      rawToken,
    ]
    const tokens = [
      "device-1",
      'quo"te',
      "\u00fcnic\u00f8de \u{1F4E6}",
      "back\\slash",
    ]

    for (const message of messages) {
      for (const token of tokens) {
        expect(encodeBody(token, message)).toBe(
          JSON.stringify({ message: buildPayload(token, message) }),
        )
      }
    }
    expect(JSON.parse(encodeBody("device-1", rawToken)).message.token).toBe(
      "raw",
    )
  })

  it("builds once per message", () => {
    let builds = 0
    const message: PushMessage = {
      title: "Your order shipped",
      get data() {
        builds++
        return { orderId: "42" }
      },
    }

    for (let i = 0; i < 1000; i++) encodeBody(`device-${i}`, message)

    expect(builds).toBe(1)
  })
})
