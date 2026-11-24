import { createClient } from "../src/client"
import { createFcmAdapter } from "../src/fcm/adapter"
import { fcm } from "../src/targets"
import { serveJson, testKeys } from "../src/test/fixtures"

const SENDS = 10_000
const concurrency = Number(process.argv[2] ?? 1000)

const server = await serveJson(({ path }) => ({
  status: 200,
  headers: { "content-type": "application/json" },
  body:
    path === "/token"
      ? { access_token: "bench", expires_in: 3600 }
      : { name: "projects/bench/messages/1" },
}))

const adapter = createFcmAdapter(
  {
    projectId: "bench",
    clientEmail: "bench@bench.iam.gserviceaccount.com",
    privateKey: testKeys.rsa.pem,
  },
  {
    connect: { ca: server.ca },
    origin: server.origin,
    tokenUrl: `${server.origin}/token`,
  },
)
const client = createClient({ fcm: adapter })
const targets = Array.from({ length: SENDS }, (_, i) => fcm(`device-${i}`))

const cpu = process.cpuUsage()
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
const { user, system } = process.cpuUsage(cpu)

console.log(
  `${sent}/${SENDS} sent in ${seconds.toFixed(2)}s at concurrency ${concurrency}: ` +
    `${Math.round(SENDS / seconds)} sends/s over ${server.sessionCount()} HTTP/2 session(s), ` +
    `${((user + system) / SENDS).toFixed(1)}ms CPU per 1,000 sends`,
)
await adapter.close()
await server.close()
