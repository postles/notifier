import { afterEach, describe, expect, it } from "vitest"

import { Http2Client } from "./http2"
import { type FakeHttp2Server, startFakeHttp2Server } from "./test/http2-server"

let server: FakeHttp2Server | undefined
let client: Http2Client | undefined

afterEach(async () => {
  await client?.close()
  await server?.close()
})

describe("Http2Client", () => {
  it("reconnects after the server sends GOAWAY", async () => {
    server = await startFakeHttp2Server((stream) => {
      stream.session?.goaway(0, stream.id ?? 0)
      stream.respond({ ":status": 200 })
      stream.end("ok")
    })
    client = new Http2Client({ connect: { ca: server.ca } })

    const first = await client.request(`${server.origin}/one`)
    const second = await client.request(`${server.origin}/two`)

    expect([first.status, second.status]).toEqual([200, 200])
    expect(server.sessionCount()).toBe(2)
  })

  it("re-sends requests the server refused with GOAWAY during a burst", async () => {
    let lastStreamId: number | undefined
    server = await startFakeHttp2Server((stream) => {
      if (lastStreamId === undefined) {
        lastStreamId = stream.id ?? 0
        stream.session?.goaway(0, lastStreamId)
      }
      setTimeout(() => {
        if (stream.destroyed) return
        stream.respond({ ":status": 200 })
        stream.end()
      }, 5)
    })
    const { origin, ca } = server
    const burst = new Http2Client({ connect: { ca } })
    client = burst

    const responses = await Promise.all(
      Array.from({ length: 50 }, (_, i) => burst.request(`${origin}/${i}`)),
    )

    expect(responses.map((response) => response.status)).toEqual(
      Array(50).fill(200),
    )
  })

  it("keeps a burst on a new connection within the server's stream limit", async () => {
    let open = 0
    let maxOpen = 0
    server = await startFakeHttp2Server(
      (stream) => {
        open++
        maxOpen = Math.max(maxOpen, open)
        stream.on("close", () => open--)
        setTimeout(() => {
          stream.respond({ ":status": 200 })
          stream.end()
        }, 5)
      },
      { maxConcurrentStreams: 2 },
    )
    const { origin, ca } = server
    const burst = new Http2Client({ connect: { ca } })
    client = burst

    const responses = await Promise.all(
      Array.from({ length: 20 }, (_, i) => burst.request(`${origin}/${i}`)),
    )

    expect(responses.map((response) => response.status)).toEqual(
      Array(20).fill(200),
    )
    expect(maxOpen).toBeLessThanOrEqual(2)
  })

  it("rejects with AbortError when the signal aborts", async () => {
    server = await startFakeHttp2Server(() => {})
    client = new Http2Client({ connect: { ca: server.ca } })
    const controller = new AbortController()

    const pending = client.request(`${server.origin}/hang`, {
      signal: controller.signal,
    })
    setTimeout(() => controller.abort(), 20)

    await expect(pending).rejects.toMatchObject({ name: "AbortError" })
  })
})
