import { performance } from "node:perf_hooks"
import { afterEach, describe, expect, it } from "vitest"

import { type Adapter } from "./adapter"
import { admit } from "./admission"
import { createClient } from "./client"
import { createFcmAdapter } from "./fcm/adapter"
import { leaseAdapter } from "./pool"
import { fcm } from "./targets"
import { type JsonReply, serveJson, testKeys } from "./test/fixtures"
import { type FakeHttp2Server, startFakeHttp2Server } from "./test/http2-server"

const config = {
  projectId: "demo-project",
  clientEmail: "sender@demo-project.iam.gserviceaccount.com",
  privateKey: testKeys.rsa.escapedPem,
}

const token: JsonReply = {
  status: 200,
  body: { access_token: "token", expires_in: 3600 },
}

let server: FakeHttp2Server | undefined
const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup()
  await server?.close()
  server = undefined
})

const fcmAdapter = (
  { origin, ca }: FakeHttp2Server,
  options: { maxConnections?: number } = {},
) =>
  createFcmAdapter(config, {
    ...options,
    connect: { ca },
    origin,
    tokenUrl: `${origin}/token`,
  })

describe("admit", () => {
  it("holds every send to an origin for the Retry-After of a 429", async () => {
    const arrivals: number[] = []
    const json = await serveJson(({ path }) => {
      if (path === "/token") return token
      arrivals.push(performance.now())
      if (arrivals.length > 1) return { status: 200, body: { name: "m" } }
      return { status: 429, headers: { "retry-after": "2" } }
    })
    server = json
    const adapter = admit(fcmAdapter(json))
    cleanups.push(() => adapter.close())

    const first = await adapter.send(fcm("a"), {}, {})
    const rest = await Promise.all(
      ["b", "c", "d"].map((device) => adapter.send(fcm(device), {}, {})),
    )

    expect(first).toMatchObject({ status: "retryable", retryAfterSeconds: 2 })
    expect(rest.map((result) => result.status)).toEqual([
      "sent",
      "sent",
      "sent",
    ])
    const [paused = 0, ...resumed] = arrivals
    expect(Math.min(...resumed) - paused).toBeGreaterThanOrEqual(2_000)
  }, 10_000)

  it("answers retryable with queue_full once maxQueued sends are held", async () => {
    let finish = () => {}
    const held = new Promise<void>((resolve) => (finish = resolve))
    const adapter = admit(
      {
        async send(target) {
          await held
          return { status: "sent", target }
        },
        async close() {},
      } satisfies Adapter,
      { maxQueued: 2 },
    )

    const pending = ["a", "b"].map((device) =>
      adapter.send(fcm(device), {}, {}),
    )
    const full = await adapter.send(fcm("c"), {}, {})
    finish()
    await Promise.all(pending)

    expect(full).toEqual({
      status: "retryable",
      reason: "queue_full",
      target: fcm("c"),
    })
  })

  it("keeps parallel sends from two clients on one shared adapter within the stream limit", async () => {
    let open = 0
    let maxOpen = 0
    server = await startFakeHttp2Server(
      (stream, headers) => {
        open++
        maxOpen = Math.max(maxOpen, open)
        stream.on("close", () => open--)
        stream.resume()
        stream.on("end", () => {
          setTimeout(() => {
            if (stream.destroyed) return
            stream.respond({ ":status": 200 })
            const reply = headers[":path"] === "/token" ? token.body : {}
            stream.end(JSON.stringify(reply))
          }, 10)
        })
      },
      { maxConcurrentStreams: 2 },
    )
    const shared = server
    const create = () => admit(fcmAdapter(shared, { maxConnections: 2 }))
    const leases = [1, 2].map(() => leaseAdapter("fcm", config, create))
    cleanups.push(async () => {
      for (const lease of leases) await lease.release()
    })
    const targets = Array.from({ length: 10 }, (_, i) => fcm(`device-${i}`))

    const results = await Promise.all(
      leases.map(({ adapter }) =>
        createClient({ fcm: adapter }).send(targets, {}),
      ),
    )

    expect(leases[0]?.adapter).toBe(leases[1]?.adapter)
    expect(results.flat().map((result) => result.status)).toEqual(
      Array(20).fill("sent"),
    )
    expect(maxOpen).toBeLessThanOrEqual(2 * 2)
  })
})
