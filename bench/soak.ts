import { appendFileSync, mkdirSync, readdirSync, writeFileSync } from "node:fs"
import { setTimeout as delay } from "node:timers/promises"
import { parseArgs } from "node:util"

import { type PushTarget } from "../src/types"
import { createPostlesClient, toTarget } from "./lib/postles"
import { DELAY_MS, MESSAGE } from "./compare/scenarios"
import { round } from "./lib/measure"
import {
  type BenchPlatform,
  benchToken,
  startServers,
  STREAM_LIMITS,
} from "./lib/servers"

interface Sample {
  minute: number
  heapMb: number
  rssMb: number
  fds: number
  sessions: number
  sendsPerSecond: number
  notSent: number
}

const { values } = parseArgs({
  options: {
    minutes: { type: "string", default: "300" },
    rate: { type: "string", default: "0" },
    "burst-every": { type: "string", default: "15" },
    "burst-seconds": { type: "string", default: "30" },
    window: { type: "string", default: "30" },
    out: { type: "string", default: ".build/soak" },
  },
})
const minutes = Number(values.minutes)
const burstEveryMs = Number(values["burst-every"]) * 60_000
const burstMs = Number(values["burst-seconds"]) * 1000
const TICK_MS = 100
const CONCURRENCY = 1000
const TOKENS = 100_000
const PLATFORMS: BenchPlatform[] = ["apns", "fcm"]

const gc = (globalThis as { gc?: () => void }).gc
if (!gc) throw new Error("Run with node --expose-gc")

const servers = await startServers({
  platforms: PLATFORMS,
  behavior: { delayMs: DELAY_MS },
  streams: STREAM_LIMITS,
})
const { client } = createPostlesClient(servers)
const targets = Array.from({ length: TOKENS }, (_, i) =>
  toTarget({
    platform: PLATFORMS[i % 2]!,
    token: benchToken(PLATFORMS[i % 2]!, i),
  }),
)

let sent = 0
let notSent = 0
let stopped = false

/** Yields targets at `rate` a second, ten times that during a burst; budget a tick does not use is dropped. */
async function* paced(rate: () => number): AsyncGenerator<PushTarget> {
  let index = 0
  while (!stopped) {
    const tickEnds = Date.now() + TICK_MS
    const budget = Math.max(1, Math.round((rate() * TICK_MS) / 1000))
    for (let i = 0; i < budget && !stopped; i++) {
      yield targets[index++ % TOKENS]!
    }
    await delay(Math.max(0, tickEnds - Date.now()))
  }
}

async function pump(source: AsyncIterable<PushTarget>): Promise<void> {
  for await (const result of client.sendStream(source, MESSAGE, {
    concurrency: CONCURRENCY,
  })) {
    if (result.status === "sent") sent++
    else notSent++
  }
}

async function calibrate(): Promise<number> {
  const seconds = 30
  stopped = false
  const done = pump(paced(() => 1e9))
  await delay(seconds * 1000)
  stopped = true
  await done
  const max = sent / seconds
  sent = 0
  notSent = 0
  return max
}

const maxRate = await calibrate()
const steady = Number(values.rate) || Math.floor(maxRate / 10)
console.log(
  `Soaking ${minutes} min at ${steady}/s, ` +
    `${steady * 10}/s for ${burstMs / 1000}s every ${burstEveryMs / 60_000} min`,
)

mkdirSync(values.out, { recursive: true })
const seriesPath = `${values.out}/series.jsonl`
writeFileSync(seriesPath, "")
const started = Date.now()
const inBurst = () =>
  (Date.now() - started) % burstEveryMs < burstMs &&
  Date.now() - started > burstMs
stopped = false
const sending = pump(paced(() => (inBurst() ? steady * 10 : steady)))

const samples: Sample[] = []
for (let minute = 1; minute <= minutes; minute++) {
  await delay(started + minute * 60_000 - Date.now())
  const sentThisMinute = sent
  sent = 0
  gc()
  const sample: Sample = {
    minute,
    heapMb: process.memoryUsage().heapUsed / 1e6,
    rssMb: process.memoryUsage().rss / 1e6,
    fds: readdirSync("/proc/self/fd").length,
    sessions: Object.values(client.stats()).reduce(
      (sum, origin) => sum + origin.sessions,
      0,
    ),
    sendsPerSecond: sentThisMinute / 60,
    notSent,
  }
  samples.push(sample)
  appendFileSync(seriesPath, `${JSON.stringify(sample)}\n`)
  console.log(JSON.stringify(sample))
}
stopped = true
await sending
await client.close()
await servers.close()

const window = Math.min(Number(values.window), Math.floor(samples.length / 2))
const mean = (list: Sample[], key: keyof Sample) =>
  list.reduce((sum, sample) => sum + sample[key], 0) / list.length
const first = samples.slice(0, window)
const last = samples.slice(-window)
const checks = (["heapMb", "fds", "sessions"] as const).map((key) => {
  const before = mean(first, key)
  const after = mean(last, key)
  return { key, before, after, ok: after <= before * 1.1 }
})
const passed = checks.every((check) => check.ok)
const summary = [
  `## Soak: ${passed ? "PASS" : "FAIL"}`,
  "",
  `${minutes} minutes at ${steady} sends/s with ${steady * 10}/s bursts; ${DELAY_MS} ms server delay. ` +
    `Results other than sent: ${notSent}.`,
  "",
  `| Metric | First ${window} min (mean) | Last ${window} min (mean) | Within 10% |`,
  "| --- | ---: | ---: | --- |",
  ...checks.map(
    ({ key, before, after, ok }) =>
      `| ${key} | ${round(before, 2)} | ${round(after, 2)} | ${ok ? "yes" : "no"} |`,
  ),
].join("\n")
writeFileSync(`${values.out}/summary.md`, `${summary}\n`)
if (process.env.GITHUB_STEP_SUMMARY)
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${summary}\n`)
console.log(summary)
process.exit(passed ? 0 : 1)
