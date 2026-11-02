import { generateKeyPairSync } from "node:crypto"
import { type OutgoingHttpHeaders } from "node:http2"
import { afterEach, describe, expect, it } from "vitest"

import { type Adapter } from "../adapter"
import {
  type FakeHttp2Server,
  startFakeHttp2Server,
} from "../test/http2-server"
import { type FcmTarget, type PushMessage } from "../types"
import { createFcmAdapter, type FcmAdapterOptions } from "./adapter"
import { FcmCredentialError } from "./auth"

interface Reply {
  status: number
  body?: unknown
  headers?: OutgoingHttpHeaders
}

interface Received {
  path: string
  authorization?: string
  body: string
}

const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 })
const pem = String(privateKey.export({ type: "pkcs8", format: "pem" }))
const serviceAccount = {
  project_id: "demo-project",
  client_email: "sender@demo-project.iam.gserviceaccount.com",
  private_key: pem.replace(/\n/g, "\\n"),
}
const target: FcmTarget = { platform: "fcm", token: "device-1" }

let server: FakeHttp2Server | undefined
let adapter: Adapter<FcmTarget> | undefined

afterEach(async () => {
  await adapter?.close()
  await server?.close()
})

async function startFcm(
  handle: (request: Received) => Reply | Promise<Reply>,
  options: Omit<FcmAdapterOptions, "connect" | "fcmOrigin" | "tokenUrl"> = {},
) {
  const received: Received[] = []
  server = await startFakeHttp2Server((stream, headers) => {
    const chunks: Buffer[] = []
    stream.on("data", (chunk: Buffer) => chunks.push(chunk))
    stream.on("end", async () => {
      const request = {
        path: String(headers[":path"]),
        authorization: headers.authorization,
        body: Buffer.concat(chunks).toString("utf8"),
      }
      received.push(request)
      const reply = await handle(request)
      if (stream.destroyed) return
      stream.respond({ ":status": reply.status, ...reply.headers })
      stream.end(reply.body === undefined ? "" : JSON.stringify(reply.body))
    })
  })
  adapter = createFcmAdapter(
    { serviceAccount },
    {
      ...options,
      connect: { ca: server.ca },
      fcmOrigin: server.origin,
      tokenUrl: `${server.origin}/token`,
    },
  )
  return { adapter, received }
}

const sends = (received: Received[]) =>
  received.filter((request) => request.path !== "/token")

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
    expect(sends(received).map((request) => request.authorization)).toEqual([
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
      iss: serviceAccount.client_email,
      scope: "https://www.googleapis.com/auth/firebase.messaging",
      aud: `${server?.origin}/token`,
    })
  })

  it("reports auth_error when Google refuses the account and throws FcmCredentialError for a malformed one", async () => {
    const { adapter } = await startFcm(() => ({
      status: 400,
      body: { error: "invalid_grant", error_description: "Invalid JWT" },
    }))

    const result = await adapter.send(target, { title: "Hi" }, {})

    expect(result).toEqual({ status: "auth_error", target })
    expect(() =>
      createFcmAdapter({
        serviceAccount: { ...serviceAccount, private_key: "not a key" },
      }),
    ).toThrow(FcmCredentialError)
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
    const { adapter } = await startFcm(({ path, body }) => {
      if (path === "/token") {
        return { status: 200, body: { access_token: "t", expires_in: 3600 } }
      }
      return replies[sentMessage({ path, body }).token] ?? { status: 500 }
    })

    const results = await Promise.all(
      Object.keys(replies).map(async (token) => {
        const { target, ...result } = await adapter.send(
          { platform: "fcm", token },
          {},
          {},
        )
        return [token, result] as const
      }),
    )

    expect(Object.fromEntries(results)).toEqual({
      ok: { status: "sent", id: "projects/demo-project/messages/1" },
      unregistered: { status: "invalid_token", reason: "UNREGISTERED" },
      mismatch: { status: "invalid_token", reason: "SENDER_ID_MISMATCH" },
      badToken: { status: "invalid_token", reason: "INVALID_ARGUMENT" },
      badPayload: { status: "rejected", reason: "INVALID_ARGUMENT" },
      quota: { status: "retryable", reason: "QUOTA_EXCEEDED", retryAfter: 60 },
      unavailable: {
        status: "retryable",
        reason: "UNAVAILABLE",
        retryAfter: 5,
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
      ttl: 3600,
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
})
