import {
  createDecipheriv,
  createECDH,
  type ECDH,
  hkdfSync,
  verify,
} from "node:crypto"

import { afterEach, describe, expect, it } from "vitest"

import { type Adapter } from "../adapter"
import { CredentialError, PayloadTooLargeError } from "../errors"
import { web } from "../targets"
import {
  type HttpsJsonServer,
  type JsonReply as Reply,
  serveHttpsJson,
  testKeys,
} from "../test/fixtures"
import { type PushMessage } from "../types"
import { createWebAdapter } from "./adapter"
import { type WebConfig, type WebTarget } from "./types"

const jwk = testKeys.ec.privateKey.export({ format: "jwk" })
const vapidPublicKey = Buffer.concat([
  Buffer.from([0x04]),
  Buffer.from(jwk.x ?? "", "base64url"),
  Buffer.from(jwk.y ?? "", "base64url"),
]).toString("base64url")
const config: WebConfig = {
  vapid: {
    subject: "mailto:ops@example.com",
    publicKey: vapidPublicKey,
    privateKey: jwk.d ?? "",
  },
}

const subscriber = createECDH("prime256v1")
subscriber.generateKeys()
const auth = Buffer.alloc(16, 7)

let server: HttpsJsonServer | undefined
let adapter: Adapter<WebTarget> | undefined

afterEach(async () => {
  await adapter?.close()
  await server?.close()
})

async function startPushService(
  handle: (path: string) => Reply = () => ({ status: 201 }),
  now?: () => number,
) {
  server = await serveHttpsJson(({ path }) => handle(path))
  adapter = createWebAdapter(config, { connect: { ca: server.ca }, now })
  const target = (path = "/push/sub-1") =>
    web({
      endpoint: server!.origin + path,
      keys: {
        p256dh: subscriber.getPublicKey().toString("base64url"),
        auth: auth.toString("base64url"),
      },
    })
  return { adapter, received: server.received, origin: server.origin, target }
}

function decrypt(body: Buffer, keys: ECDH, secret: Buffer): unknown {
  const salt = body.subarray(0, 16)
  const senderPublic = body.subarray(21, 21 + body[20]!)
  const ciphertext = body.subarray(21 + body[20]!)
  const derive = (ikm: Buffer, salt: Buffer, info: Buffer, length: number) =>
    Buffer.from(hkdfSync("sha256", ikm, salt, info, length))
  const ikm = derive(
    keys.computeSecret(senderPublic),
    secret,
    Buffer.concat([
      Buffer.from("WebPush: info\0"),
      keys.getPublicKey(),
      senderPublic,
    ]),
    32,
  )
  const decipher = createDecipheriv(
    "aes-128-gcm",
    derive(ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16),
    derive(ikm, salt, Buffer.from("Content-Encoding: nonce\0"), 12),
  )
  decipher.setAuthTag(ciphertext.subarray(-16))
  const record = Buffer.concat([
    decipher.update(ciphertext.subarray(0, -16)),
    decipher.final(),
  ])
  expect(record.at(-1)).toBe(0x02)
  return JSON.parse(record.subarray(0, -1).toString("utf8"))
}

describe("createWebAdapter", () => {
  it("encrypts a body the subscriber can decrypt, with the RFC 8030 headers", async () => {
    const { adapter, received, target } = await startPushService()
    const message: PushMessage = {
      title: "Your order shipped",
      body: "It arrives Friday",
      badge: 2,
      data: { orderId: 42 },
      collapseKey: "orders",
      ttlSeconds: 600,
      priority: "high",
      web: { icon: "/icon.png", url: "/orders/42" },
    }

    await adapter.send(target(), message, {})
    const [request] = received

    expect(request?.headers).toMatchObject({
      "content-encoding": "aes128gcm",
      "content-type": "application/octet-stream",
      ttl: "600",
      urgency: "high",
      topic: "orders",
    })
    expect(decrypt(request!.bytes, subscriber, auth)).toEqual({
      title: "Your order shipped",
      body: "It arrives Friday",
      badge: 2,
      icon: "/icon.png",
      url: "/orders/42",
      data: { orderId: 42 },
    })
  })

  it("signs one VAPID JWT per origin that verifies with the public key", async () => {
    const now = 1_700_000_000_000
    const { adapter, received, origin, target } = await startPushService(
      undefined,
      () => now,
    )

    await Promise.all(
      Array.from({ length: 100 }, (_, i) =>
        adapter.send(target(`/push/${i}`), {}, {}),
      ),
    )
    const headers = new Set(received.map((r) => r.headers.authorization))
    const [, jwt, key] =
      /^vapid t=([^,]+), k=(.+)$/.exec([...headers][0] ?? "") ?? []
    const [head, claims, signature] = (jwt ?? "").split(".")

    expect(headers.size).toBe(1)
    expect(key).toBe(vapidPublicKey)
    expect(
      verify(
        "sha256",
        Buffer.from(`${head}.${claims}`),
        { key: testKeys.ec.publicKey, dsaEncoding: "ieee-p1363" },
        Buffer.from(signature ?? "", "base64url"),
      ),
    ).toBe(true)
    const payload = JSON.parse(
      Buffer.from(claims ?? "", "base64url").toString(),
    )
    expect(payload).toMatchObject({
      aud: origin,
      sub: "mailto:ops@example.com",
    })
    expect(payload.exp - now / 1000).toBeLessThanOrEqual(24 * 60 * 60)
    expect(() =>
      createWebAdapter({ vapid: { ...config.vapid, privateKey: "nope" } }),
    ).toThrow(CredentialError)
  })

  it("maps push service answers to results", async () => {
    const replies: Record<string, Reply> = {
      "/created": { status: 201, headers: { location: "/m/1" } },
      "/missing": { status: 404 },
      "/gone": { status: 410 },
      "/busy": { status: 429, headers: { "retry-after": "30" } },
      "/proxy": { status: 502 },
      "/forbidden": { status: 403 },
      "/large": { status: 413 },
    }
    const { adapter, target } = await startPushService(
      (path) => replies[path] ?? { status: 500 },
    )

    const results = await Promise.all(
      Object.keys(replies).map((path) => adapter.send(target(path), {}, {})),
    )

    expect(
      results.map(({ status, reason, retryAfterSeconds, id }) => ({
        status,
        reason,
        retryAfterSeconds,
        id,
      })),
    ).toEqual([
      { status: "sent", id: "/m/1" },
      { status: "invalid_token", reason: "NotFound" },
      { status: "invalid_token", reason: "Gone" },
      { status: "retryable", reason: "TooManyRequests", retryAfterSeconds: 30 },
      { status: "uncertain" },
      { status: "auth_error", reason: "Forbidden" },
      { status: "rejected", reason: "PayloadTooLarge" },
    ])
  })

  it("merges web.raw over the defaults and sends the declarative format", async () => {
    const { adapter, received, target } = await startPushService()

    await adapter.send(
      target(),
      {
        title: "Shipped",
        data: { a: 1 },
        web: { raw: { title: "Raw", data: { b: 2 } } },
      },
      {},
    )
    await adapter.send(
      target(),
      {
        title: "Shipped",
        badge: 1,
        web: { declarative: true, url: "https://shop.example/orders/42" },
      },
      {},
    )
    const [plain, declarative] = received

    expect(decrypt(plain!.bytes, subscriber, auth)).toEqual({
      title: "Raw",
      data: { a: 1, b: 2 },
    })
    expect(declarative?.headers["content-type"]).toBe(
      "application/notification+json",
    )
    expect(decrypt(declarative!.bytes, subscriber, auth)).toEqual({
      web_push: 8030,
      notification: {
        title: "Shipped",
        navigate: "https://shop.example/orders/42",
        app_badge: 1,
      },
    })
  })

  it("throws for an oversized payload and skips a malformed subscription", async () => {
    const { adapter, received, target } = await startPushService()
    const valid = target()

    await expect(
      adapter.send(valid, { data: { blob: "x".repeat(4000) } }, {}),
    ).rejects.toThrow(PayloadTooLargeError)
    const malformed = [
      web({ ...valid.subscription, endpoint: "not a url" }),
      web({
        ...valid.subscription,
        keys: { ...valid.subscription.keys, auth: "short" },
      }),
      web({
        ...valid.subscription,
        keys: {
          ...valid.subscription.keys,
          p256dh: Buffer.alloc(65, 4).toString("base64url"),
        },
      }),
    ]
    for (const bad of malformed) {
      await expect(adapter.send(bad, { title: "Hi" }, {})).resolves.toEqual({
        status: "invalid_token",
        target: bad,
      })
    }
    expect(received).toHaveLength(0)
  })
})
