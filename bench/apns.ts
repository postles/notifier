import { performance } from "node:perf_hooks"

import { createApnsAdapter } from "../src/apns/adapter"
import { createClient } from "../src/client"
import { apns } from "../src/targets"
import { serveJson, testKeys } from "../src/test/fixtures"

const PUSHES = 10_000

const server = await serveJson(() => ({ status: 200 }))
const adapter = createApnsAdapter(
  {
    teamId: "TEAM123456",
    keyId: "KEY1234567",
    key: testKeys.ec.pem,
    topic: "com.example.app",
  },
  { origin: server.origin, connect: { ca: server.ca } },
)
const client = createClient({ apns: adapter })
const targets = Array.from({ length: PUSHES }, (_, i) =>
  apns(i.toString(16).padStart(64, "0")),
)

const cpu = process.cpuUsage()
const started = performance.now()
const results = await client.send(targets, {
  title: "Your order shipped",
  body: "It arrives on Thursday",
})
const seconds = (performance.now() - started) / 1000
const { user, system } = process.cpuUsage(cpu)
const sent = results.filter((result) => result.status === "sent").length

console.log(
  `${sent}/${PUSHES} sent in ${seconds.toFixed(2)}s: ${Math.round(PUSHES / seconds)} pushes/s, ` +
    `${((user + system) / PUSHES).toFixed(1)}ms CPU per 1,000 sends`,
)
await client.close()
await adapter.close()
await server.close()
