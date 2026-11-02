import { generateKeyPairSync } from "node:crypto"
import { performance } from "node:perf_hooks"

import { createApnsAdapter } from "../src/apns/adapter"
import { createClient } from "../src/client"
import { startFakeHttp2Server } from "../src/test/http2-server"
import { apns } from "../src/targets"

const PUSHES = 10_000

const server = await startFakeHttp2Server((stream) => {
  stream.resume()
  stream.on("end", () => {
    stream.respond({ ":status": 200 })
    stream.end()
  })
})
const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" })
const adapter = createApnsAdapter(
  {
    teamId: "TEAM123456",
    keyId: "KEY1234567",
    key: String(privateKey.export({ type: "pkcs8", format: "pem" })),
    topic: "com.example.app",
  },
  { origin: server.origin, connect: { ca: server.ca } },
)
const client = createClient({ apns: adapter })
const targets = Array.from({ length: PUSHES }, (_, i) =>
  apns(i.toString(16).padStart(64, "0")),
)

const started = performance.now()
const results = await client.send(targets, {
  title: "Your order shipped",
  body: "It arrives on Thursday",
})
const seconds = (performance.now() - started) / 1000
const sent = results.filter((result) => result.status === "sent").length

console.log(
  `${sent}/${PUSHES} sent in ${seconds.toFixed(2)}s: ${Math.round(PUSHES / seconds)} pushes/s`,
)
await client.close()
await adapter.close()
await server.close()
