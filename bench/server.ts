import { readFileSync } from "node:fs"
import { performance } from "node:perf_hooks"
import { setTimeout as delay } from "node:timers/promises"

import {
  type JsonReply,
  type ReceivedRequest,
  serveHttpsJson,
  serveJson,
} from "../src/test/fixtures"
import { type ListenOptions } from "../src/test/http2-server"
import {
  type Answer,
  type BenchPlatform,
  isDead,
  REAL_HOSTS,
  type ServerConfig,
  type ServerReport,
  type ServerStarted,
} from "./lib/servers"

const FCM_ERROR_TYPE = "type.googleapis.com/google.firebase.fcm.v1.FcmError"

const config = JSON.parse(process.argv[2]!) as ServerConfig
const { behavior } = config
const tls = config.tls && {
  key: readFileSync(config.tls.keyPath, "utf8"),
  cert: readFileSync(config.tls.certPath, "utf8"),
}
const listen = (host: string): ListenOptions =>
  tls ? { host, port: 443, tls } : {}

const answers = new Map<string, { requests: number; last: Answer }>()
const recorded: ReceivedRequest[] = []
let requests = 0
let tokenRequests = 0
let goawaySent = false
let busySince = performance.eventLoopUtilization()

const servers = {
  apns: config.platforms.includes("apns")
    ? await serveJson((request) => answer("apns", request), {
        settings: { maxConcurrentStreams: config.streams.apns },
        ...listen(REAL_HOSTS.apns.ip),
      })
    : undefined,
  fcm: config.platforms.includes("fcm")
    ? await serveJson((request) => answer("fcm", request), {
        settings: { maxConcurrentStreams: config.streams.fcm },
        ...listen(REAL_HOSTS.fcm.ip),
      })
    : undefined,
  oauth:
    config.platforms.includes("fcm") && tls
      ? await serveHttpsJson(
          (request) => answer("fcm", request),
          listen(REAL_HOSTS.oauth.ip),
        )
      : undefined,
}

async function answer(
  platform: BenchPlatform,
  request: ReceivedRequest,
): Promise<JsonReply> {
  for (const server of Object.values(servers)) {
    if (server) server.received.length = 0
  }
  await delay(behavior.delayMs)
  if (request.path.endsWith("/token")) {
    tokenRequests++
    return json(200, { access_token: "bench", expires_in: 3600 })
  }
  const sequence = requests++
  if (behavior.record) recorded.push(request)
  if (behavior.goawayAfter === sequence) {
    goawaySent = true
    servers[platform]?.goaway()
  }
  const token = tokenOf(platform, request)
  const { burst, deadEvery } = behavior
  const status: Answer =
    burst && sequence % burst.every < burst.length
      ? "retryable"
      : deadEvery && isDead(token, deadEvery)
        ? "invalid_token"
        : "sent"
  const seen = answers.get(token)
  if (seen) {
    seen.requests++
    seen.last = status
  } else {
    answers.set(token, { requests: 1, last: status })
  }
  return reply(platform, status, burst?.retryAfterSeconds)
}

function tokenOf(platform: BenchPlatform, request: ReceivedRequest): string {
  if (platform === "apns") return request.path.split("/").pop() ?? ""
  try {
    const body = JSON.parse(request.body) as { message?: { token?: string } }
    return body.message?.token ?? ""
  } catch {
    return ""
  }
}

function reply(
  platform: BenchPlatform,
  status: Answer,
  retryAfterSeconds = 1,
): JsonReply {
  const retryAfter = { "retry-after": String(retryAfterSeconds) }
  if (platform === "apns") {
    if (status === "sent") return { status: 200, headers: { "apns-id": "id" } }
    if (status === "invalid_token") {
      return json(410, { reason: "Unregistered", timestamp: Date.now() })
    }
    return json(429, { reason: "TooManyRequests" }, retryAfter)
  }
  if (status === "sent") return json(200, { name: "projects/bench/messages/1" })
  if (status === "invalid_token") {
    return fcmError(404, "NOT_FOUND", "UNREGISTERED")
  }
  return fcmError(429, "RESOURCE_EXHAUSTED", "QUOTA_EXCEEDED", retryAfter)
}

function fcmError(
  code: number,
  status: string,
  errorCode: string,
  headers?: Record<string, string>,
): JsonReply {
  const details = [{ "@type": FCM_ERROR_TYPE, errorCode }]
  return json(
    code,
    { error: { code, message: status, status, details } },
    headers,
  )
}

function json(
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): JsonReply {
  return {
    status,
    body,
    headers: { "content-type": "application/json", ...headers },
  }
}

function report(): ServerReport {
  let retried = 0
  const last: Record<string, Answer> = {}
  for (const [token, seen] of answers) {
    retried += seen.requests - 1
    last[token] = seen.last
  }
  const busy = performance.eventLoopUtilization(busySince).utilization
  busySince = performance.eventLoopUtilization()
  return {
    busy,
    requests,
    retried,
    tokenRequests,
    goawaySent,
    sessions:
      (servers.apns?.sessionCount() ?? 0) + (servers.fcm?.sessionCount() ?? 0),
    answers: last,
    recorded: behavior.record ? recorded : [],
  }
}

process.on("message", async (message: "report" | "close") => {
  if (message === "report") return process.send!(report())
  await Promise.all(Object.values(servers).map((server) => server?.close()))
  process.exit(0)
})

const endpoint = (platform: BenchPlatform) => {
  const server = servers[platform]
  if (!server) return undefined
  const origin = tls ? `https://${REAL_HOSTS[platform].host}` : server.origin
  return { origin, ca: server.ca }
}
const started: ServerStarted = { apns: endpoint("apns"), fcm: endpoint("fcm") }
process.send!(started)
process.on("disconnect", () => process.exit(0))
