import { execFileSync, spawn, spawnSync } from "node:child_process"
import { appendFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { parseArgs } from "node:util"

import { selfSignedCertificate } from "../../src/test/http2-server"
import { round } from "../lib/measure"
import {
  REAL_HOSTS,
  type ServerConfig,
  type ServerReport,
  startServers,
  STREAM_LIMITS,
} from "../lib/servers"
import { type Footprint, footprint } from "./footprint"
import { diffPayloads, PAYLOAD_MESSAGES, type PayloadDiff } from "./payloads"
import {
  type BenchMessage,
  DELAY_MS,
  type Library,
  type RunJob,
  type RunResult,
  type Scenario,
  scenarios,
} from "./scenarios"

const LIBRARIES: Library[] = ["legacy", "postles"]
const LIBRARY_NAMES: Record<Library, string> = {
  legacy: "node-pushnotifications 6",
  postles: "@postles/push",
}

interface Row {
  scenario: Scenario
  library: Library
  /** The client's result, or why its process ended without one. */
  result: RunResult | string
  server: ServerReport
  correct?: { matched: number; total: number }
}

interface Results {
  rows: Row[]
  payloads: PayloadDiff[]
}

const { values: flags } = parseArgs({
  options: {
    quick: { type: "boolean", default: false },
    "in-docker": { type: "boolean", default: false },
    only: { type: "string" },
  },
})
const quick = flags.quick
const inDocker = flags["in-docker"]

async function run(
  scenario: Scenario,
  library: Library,
  tls?: ServerConfig["tls"],
  messages?: BenchMessage[],
): Promise<Omit<Row, "scenario" | "library">> {
  const behavior = { ...scenario.behavior, record: messages !== undefined }
  const servers = await startServers({
    platforms: scenario.platforms,
    behavior,
    streams: STREAM_LIMITS,
    tls,
  })
  try {
    const job: RunJob = { library, scenario, endpoints: servers, messages }
    const result = await runClient(job, tls?.certPath)
    const server = await servers.report()
    const byToken = typeof result === "string" ? undefined : result.byToken
    const correct = byToken && {
      matched: Object.entries(byToken).filter(
        ([token, outcome]) =>
          (server.answers[token] ?? "retryable") === outcome,
      ).length,
      total: Object.keys(byToken).length,
    }
    return { result, server: { ...server, answers: {} }, correct }
  } finally {
    await servers.close()
  }
}

function runClient(job: RunJob, extraCa?: string): Promise<RunResult | string> {
  const child = spawn(
    process.execPath,
    [resolve(".build/bench/compare/run.js"), JSON.stringify(job)],
    {
      env: { ...process.env, ...(extraCa && { NODE_EXTRA_CA_CERTS: extraCa }) },
      stdio: ["ignore", "pipe", "pipe"],
    },
  )
  let output = ""
  let errors = ""
  child.stdout.on("data", (chunk: Buffer) => (output += chunk))
  child.stderr.on("data", (chunk: Buffer) => {
    errors += chunk
    process.stderr.write(chunk)
  })
  return new Promise((resolvePromise) => {
    child.on("exit", (code) => {
      const line = output.split("\n").find((l) => l.startsWith("RESULT "))
      if (line) return resolvePromise(JSON.parse(line.slice(7)) as RunResult)
      const error = errors.split("\n").findLast((l) => /^\w*Error\b/.test(l))
      resolvePromise(
        `process exited with code ${code}: ${error ?? "no error printed"}`,
      )
    })
  })
}

/** Certificate for the real API hostnames, which Docker points at loopback addresses. */
function realHostCertificate(): ServerConfig["tls"] {
  const names = Object.values(REAL_HOSTS).flatMap(({ host, ip }) => [
    `DNS:${host}`,
    `IP:${ip}`,
  ])
  const { key, cert } = selfSignedCertificate(names)
  const dir = mkdtempSync(join(tmpdir(), "push-bench-"))
  const keyPath = join(dir, "key.pem")
  const certPath = join(dir, "cert.pem")
  writeFileSync(keyPath, key)
  writeFileSync(certPath, cert)
  return { keyPath, certPath }
}

async function runAll(
  selected: Scenario[],
  tls?: ServerConfig["tls"],
): Promise<Results> {
  const rows: Row[] = []
  for (const scenario of selected) {
    for (const library of LIBRARIES) {
      process.stderr.write(`${scenario.id} ${library}\n`)
      rows.push({ scenario, library, ...(await run(scenario, library, tls)) })
    }
  }
  const payloads: PayloadDiff[] = []
  const single = selected.filter((s) => s.platforms.length === 1)
  const platforms = [...new Set(single.flatMap((s) => s.platforms))]
  for (const platform of platforms) {
    const scenario: Scenario = {
      id: `${platform}-payloads`,
      label: "Same messages",
      platforms: [platform],
      workload: { kind: "batch", size: 1 },
      behavior: { delayMs: 0 },
      quick: true,
    }
    const legacy = await run(scenario, "legacy", tls, PAYLOAD_MESSAGES)
    const postles = await run(scenario, "postles", tls, PAYLOAD_MESSAGES)
    payloads.push(
      ...diffPayloads(
        platform,
        legacy.server.recorded,
        postles.server.recorded,
      ),
    )
  }
  return { rows, payloads }
}

function dockerAvailable(): boolean {
  return spawnSync("docker", ["info"], { stdio: "ignore" }).status === 0
}

function runInDocker(): Results {
  const cwd = process.cwd()
  const hosts = Object.values(REAL_HOSTS).flatMap(({ host, ip }) => [
    "--add-host",
    `${host}:${ip}`,
  ])
  const output = execFileSync(
    "docker",
    [
      "run",
      "--rm",
      ...hosts,
      "-v",
      `${cwd}:${cwd}`,
      "-w",
      cwd,
      `node:${process.versions.node.split(".")[0]}`,
      "node",
      ".build/bench/compare/index.js",
      "--in-docker",
      ...(quick ? ["--quick"] : []),
      ...(flags.only ? ["--only", flags.only] : []),
    ],
    {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "inherit"],
      maxBuffer: 1 << 30,
    },
  )
  const line = output.split("\n").find((l) => l.startsWith("RESULTS "))
  if (!line) throw new Error("The Docker run printed no results")
  return JSON.parse(line.slice(8)) as Results
}

const count = (value: number) => value.toLocaleString("en-US")
const ms = (value: number | undefined) => round(value, 1)

function cells({ scenario, library, result, server, correct }: Row): string[] {
  const platform = scenario.platforms
    .map((p) => (p === "apns" ? "APNs" : "FCM"))
    .join(" + ")
  const name = [`${platform}: ${scenario.label}`, LIBRARY_NAMES[library]]
  const tokens = scenario.platforms.includes("fcm")
    ? count(server.tokenRequests)
    : "n/a"
  const connections =
    (typeof result !== "string" && result.connections) || server.sessions
  const traffic = [count(connections), tokens, count(server.retried)]
  if (typeof result === "string") {
    return [
      ...name,
      ...Array<string>(7).fill("n/a"),
      ...traffic,
      result.replaceAll("|", "\\|"),
    ]
  }
  const m = result.measurement
  const outcomes = Object.entries(result.outcomes)
    .map(([status, n]) => `${status} ${count(n)}`)
    .join(", ")
  const verdict = correct
    ? `; ${count(correct.matched)}/${count(correct.total)} correct`
    : ""
  return [
    ...name,
    round(m.sendsPerSecond),
    ms(m.latencyMs?.p50),
    ms(m.latencyMs?.p95),
    ms(m.latencyMs?.p99),
    scenario.workload.kind === "cold" ? "n/a" : ms(m.cpuMsPer1000),
    round(m.peakRssMb),
    ms(m.eventLoopDelayP99Ms),
    ...traffic,
    outcomes + verdict,
  ]
}

function render(
  results: Results,
  skipped: string | undefined,
  sizes: Footprint[],
): string {
  const lines = [
    `Fake APNs and FCM servers answer after ${DELAY_MS} ms and allow ${STREAM_LIMITS.apns} (APNs) and ${STREAM_LIMITS.fcm} (FCM) streams per connection. ` +
      "Each run is a fresh client process; the servers run in their own process. " +
      "`@postles/push` uses `concurrency: 1000` for one-send batches and its defaults otherwise. " +
      "A result is correct when it matches the server's last answer for that token, or is `retryable` when the server never received it.",
    "",
    "| Scenario | Library | Sends/s | p50 ms | p95 ms | p99 ms | CPU ms per 1,000 | Peak RSS MB | Event loop p99 ms | Connections | OAuth token requests | Retried requests | Results |",
    "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |",
    ...results.rows.map((row) => `| ${cells(row).join(" | ")} |`),
  ]
  if (skipped) lines.push("", `FCM and mixed scenarios skipped: ${skipped}`)
  lines.push(
    "",
    "| Library | Import time ms (median of 5) | Install size MB | Packages installed |",
    "| --- | ---: | ---: | ---: |",
    ...sizes.map(
      (size) =>
        `| ${LIBRARY_NAMES[size.library]} | ${round(size.importMs, 1)} | ${round(size.installBytes / 1e6, 2)} | ${size.packages} |`,
    ),
  )
  lines.push("", "Request differences for the same messages:", "")
  if (results.payloads.length === 0) lines.push("None.")
  else {
    lines.push(
      "| Platform | Message | Field | node-pushnotifications 6 | @postles/push |",
      "| --- | --- | --- | --- | --- |",
    )
    for (const diff of results.payloads) {
      lines.push(
        `| ${diff.platform} | ${diff.message} | \`${diff.field}\` | ${cell(diff.legacy)} | ${cell(diff.postles)} |`,
      )
    }
  }
  return lines.join("\n")
}

function cell(value: string | undefined): string {
  return value === undefined ? "absent" : `\`${value.replaceAll("|", "\\|")}\``
}

async function main() {
  const all = scenarios(quick).filter(
    (s) => !flags.only || s.id.startsWith(flags.only),
  )
  const needsRealHosts = (s: Scenario) => s.platforms.includes("fcm")
  if (inDocker) {
    const results = await runAll(
      all.filter(needsRealHosts),
      realHostCertificate(),
    )
    const line = `RESULTS ${JSON.stringify(results)}\n`
    await new Promise((done) => process.stdout.write(line, done))
    return
  }
  const local = await runAll(all.filter((s) => !needsRealHosts(s)))
  let skipped: string | undefined
  if (dockerAvailable()) {
    const docker = runInDocker()
    local.rows.push(...docker.rows)
    local.payloads.push(...docker.payloads)
  } else {
    skipped =
      "Docker is not available. firebase-admin always calls fcm.googleapis.com and oauth2.googleapis.com, so the comparison points those names at the fake servers inside a container."
  }
  const table = render(local, skipped, await footprint())
  mkdirSync(".build/bench", { recursive: true })
  writeFileSync(".build/bench/compare.md", `${table}\n`)
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      `## Benchmark on Node ${process.version}: @postles/push vs node-pushnotifications\n\n${table}\n`,
    )
  }
  console.log(table)
}

await main()
process.exit(0)
