import { generateKeyPairSync } from "node:crypto"

import { createClient } from "../src/client"
import { createFcmAdapter } from "../src/fcm/adapter"
import { startFakeHttp2Server } from "../src/test/http2-server"
import { type FcmTarget } from "../src/types"

const SENDS = 10_000
const concurrency = Number(process.argv[2] ?? 1000)

const server = await startFakeHttp2Server((stream, headers) => {
  stream.resume()
  stream.on("end", () => {
    const body =
      headers[":path"] === "/token"
        ? { access_token: "bench", expires_in: 3600 }
        : { name: "projects/bench/messages/1" }
    stream.respond({ ":status": 200, "content-type": "application/json" })
    stream.end(JSON.stringify(body))
  })
})

const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 })
const adapter = createFcmAdapter(
  {
    serviceAccount: {
      projectId: "bench",
      clientEmail: "bench@bench.iam.gserviceaccount.com",
      privateKey: String(privateKey.export({ type: "pkcs8", format: "pem" })),
    },
  },
  {
    connect: { ca: server.ca },
    fcmOrigin: server.origin,
    tokenUrl: `${server.origin}/token`,
  },
)
const client = createClient({ fcm: adapter })
const targets = Array.from({ length: SENDS }, (_, i): FcmTarget => ({
  platform: "fcm",
  token: `device-${i}`,
}))

const started = performance.now()
let sent = 0
for await (const result of client.sendStream(
  targets,
  { title: "Your order shipped", body: "It arrives on Thursday" },
  { concurrency },
)) {
  if (result.status === "sent") sent++
}
const seconds = (performance.now() - started) / 1000

console.log(
  `${sent}/${SENDS} sent in ${seconds.toFixed(2)}s at concurrency ${concurrency}: ` +
    `${Math.round(SENDS / seconds)} sends/s over ${server.sessionCount()} HTTP/2 session(s)`,
)
await adapter.close()
await server.close()
