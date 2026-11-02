import { describe, expect, it } from "vitest"
import { startH2Server } from "../../test/support/h2-server"
import { Http2Client } from "./http2"

describe("Http2Client", () => {
  it("reconnects after the server sends GOAWAY", async () => {
    const server = await startH2Server(() => ({ status: 200, body: "ok" }))
    const client = new Http2Client({
      origin: server.origin,
      connectOptions: { ca: server.cert },
    })
    try {
      expect(await client.request({ path: "/first" })).toMatchObject({
        status: 200,
        body: "ok",
      })
      await server.goaway()
      expect(await client.request({ path: "/second" })).toMatchObject({
        status: 200,
        body: "ok",
      })
      expect(server.sessionCount).toBe(2)
    } finally {
      await client.close()
      await server.close()
    }
  })
})
