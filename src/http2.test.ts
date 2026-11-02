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
