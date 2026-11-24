import { afterEach, describe, expect, it } from "vitest"

import { type Adapter, type AdapterOptions } from "../adapter"
import { PayloadTooLargeError } from "../errors"
import { adm } from "../targets"
import {
  type HttpsJsonServer,
  type JsonReply as Reply,
  type ReceivedRequest as Received,
  serveHttpsJson,
} from "../test/fixtures"
import { createAdmAdapter } from "./adapter"
import { type AdmTarget } from "./types"

const config = {
  clientId: "amzn1.application-oa2-client.demo",
  clientSecret: "secret",
}
const target = adm("amzn1.adm-registration.v1.device-1")

let server: HttpsJsonServer | undefined
let adapter: Adapter<AdmTarget> | undefined

afterEach(async () => {
  await adapter?.close()
  await server?.close()
})

const tokenReply = (token: string): Reply => ({
  status: 200,
  body: { access_token: token, expires_in: 3600, token_type: "bearer" },
})

async function startAdm(
  handle: (request: Received) => Reply | Promise<Reply>,
  options: Omit<AdapterOptions, "connect" | "origin"> = {},
) {
  server = await serveHttpsJson(handle)
  adapter = createAdmAdapter(config, {
    ...options,
    connect: { ca: server.ca },
    origin: server.origin,
  })
  return { adapter, received: server.received }
}

const sends = (received: Received[]) =>
  received.filter((request) => request.path !== "/auth/O2/token")

describe("createAdmAdapter", () => {
  it("shares one token refresh across concurrent sends and refreshes before expiry", async () => {
    let now = 1_700_000_000_000
    let issued = 0
    const { adapter, received } = await startAdm(
      async ({ path }) => {
        if (path !== "/auth/O2/token") return { status: 200, body: {} }
        await new Promise((resolve) => setTimeout(resolve, 20))
        return tokenReply(`token-${++issued}`)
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

    expect(issued).toBe(2)
    expect(
      sends(received).map((request) => request.headers.authorization),
    ).toEqual([...Array(21).fill("Bearer token-1"), "Bearer token-2"])
    expect(Object.fromEntries(new URLSearchParams(received[0]?.body))).toEqual({
      grant_type: "client_credentials",
      scope: "messaging:push",
      client_id: config.clientId,
      client_secret: config.clientSecret,
    })
  })

  it("sends string-only data with the ADM headers, consolidation key and expiry", async () => {
    const { adapter, received } = await startAdm(({ path }) =>
      path === "/auth/O2/token"
        ? tokenReply("t")
        : {
            status: 200,
            body: { registrationID: target.token },
            headers: { "x-amzn-requestid": "request-1" },
          },
    )

    const result = await adapter.send(
      target,
      {
        title: "Your order shipped",
        body: "It arrives Friday",
        badge: 3,
        data: { orderId: 42, items: ["book"], note: "gift", missing: null },
        collapseKey: "orders",
        ttlSeconds: 10,
        priority: "high",
      },
      {},
    )
    const [send] = sends(received)

    expect(result).toEqual({ status: "sent", id: "request-1", target })
    expect(send?.path).toBe(
      "/messaging/registrations/amzn1.adm-registration.v1.device-1/messages",
    )
    expect(send?.headers).toMatchObject({
      "content-type": "application/json",
      accept: "application/json",
      "x-amzn-type-version": "com.amazon.device.messaging.ADMMessage@1.0",
      "x-amzn-accept-type": "com.amazon.device.messaging.ADMSendResult@1.0",
    })
    expect(JSON.parse(send?.body ?? "")).toEqual({
      data: {
        title: "Your order shipped",
        body: "It arrives Friday",
        badge: "3",
        orderId: "42",
        items: '["book"]',
        note: "gift",
      },
      consolidationKey: "orders",
      expiresAfter: 60,
      priority: "high",
    })
    await expect(
      adapter.send(target, { data: { blob: "x".repeat(6200) } }, {}),
    ).rejects.toThrow(PayloadTooLargeError)
  })

  it("maps every ADM answer to a result", async () => {
    const replies: Record<string, Reply> = {
      unregistered: { status: 400, body: { reason: "Unregistered" } },
      badRegistration: {
        status: 400,
        body: { reason: "InvalidRegistrationId" },
      },
      badData: { status: 400, body: { reason: "InvalidData" } },
      tooLarge: { status: 413, body: { reason: "MessageTooLarge" } },
      rateLimited: {
        status: 429,
        body: { reason: "MaxRateExceeded" },
        headers: { "retry-after": "120" },
      },
      serverError: { status: 500, headers: { "retry-after": "30" } },
      unavailable: { status: 503, headers: { "retry-after": "5" } },
      badGateway: { status: 502, headers: { "retry-after": "7" } },
      expired: { status: 401, body: { reason: "AccessTokenExpired" } },
    }
    let issued = 0
    const { adapter, received } = await startAdm(({ path }) => {
      if (path === "/auth/O2/token") return tokenReply(`token-${++issued}`)
      const registration = path.split("/")[3] ?? ""
      return replies[registration] ?? { status: 200, body: {} }
    })

    const results = await Promise.all(
      Object.keys(replies).map(async (token) => {
        const { target, ...result } = await adapter.send(adm(token), {}, {})
        return [token, result] as const
      }),
    )

    expect(Object.fromEntries(results)).toEqual({
      unregistered: { status: "invalid_token", reason: "Unregistered" },
      badRegistration: {
        status: "invalid_token",
        reason: "InvalidRegistrationId",
      },
      badData: { status: "rejected", reason: "InvalidData" },
      tooLarge: { status: "rejected", reason: "MessageTooLarge" },
      rateLimited: {
        status: "retryable",
        reason: "MaxRateExceeded",
        retryAfterSeconds: 120,
      },
      serverError: { status: "retryable", retryAfterSeconds: 30 },
      unavailable: { status: "retryable", retryAfterSeconds: 5 },
      badGateway: { status: "retryable", retryAfterSeconds: 7 },
      expired: { status: "auth_error", reason: "AccessTokenExpired" },
    })
    expect(
      sends(received).filter((request) => request.path.includes("/expired/")),
    ).toHaveLength(2)
    expect(issued).toBe(2)
  })
})
