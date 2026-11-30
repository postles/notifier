import { type ChildProcess, fork } from "node:child_process"
import { once } from "node:events"
import { resolve } from "node:path"

import { type ReceivedRequest } from "../../src/test/fixtures"

export type BenchPlatform = "apns" | "fcm"

export type Answer = "sent" | "invalid_token" | "retryable"

export interface BenchTarget {
  platform: BenchPlatform
  token: string
}

export interface Behavior {
  delayMs: number
  /** Every n-th token is dead. */
  deadEvery?: number
  /** The first `length` of every `every` requests get a 429. */
  burst?: { every: number; length: number; retryAfterSeconds: number }
  /** Sends GOAWAY on every session after this many requests. */
  goawayAfter?: number
  record?: boolean
}

export interface ServerConfig {
  platforms: BenchPlatform[]
  behavior: Behavior
  streams: Record<BenchPlatform, number>
  /** Listens on port 443 of the loopback addresses in `REAL_HOSTS`, for clients that cannot change hosts. */
  tls?: { keyPath: string; certPath: string }
}

export interface Endpoint {
  origin: string
  ca: string
}

export type ServerStarted = Partial<Record<BenchPlatform, Endpoint>>

export interface ServerReport {
  requests: number
  /** Requests beyond the first for the same token. */
  retried: number
  tokenRequests: number
  busy: number
  goawaySent: boolean
  sessions: number
  answers: Record<string, Answer>
  recorded: ReceivedRequest[]
}

export const REAL_HOSTS = {
  fcm: { host: "fcm.googleapis.com", ip: "127.0.0.1" },
  oauth: { host: "oauth2.googleapis.com", ip: "127.0.0.2" },
  apns: { host: "api.sandbox.push.apple.com", ip: "127.0.0.3" },
}

export const STREAM_LIMITS: Record<BenchPlatform, number> = {
  apns: 1000,
  fcm: 100,
}

export function benchToken(platform: BenchPlatform, index: number): string {
  const hex = index.toString(16)
  return platform === "apns"
    ? hex.padStart(64, "0")
    : `APA91b${hex.padStart(140, "0")}`
}

export function isDead(token: string, deadEvery: number): boolean {
  return Number.parseInt(token.slice(-8), 16) % deadEvery === 0
}

export interface BenchServers extends ServerStarted {
  report(): Promise<ServerReport>
  close(): Promise<void>
}

/** Starts the fake servers in a child process so their CPU and memory stay out of the client's numbers. */
export async function startServers(
  config: ServerConfig,
): Promise<BenchServers> {
  const child: ChildProcess = fork(
    resolve(".build/bench/server.js"),
    [JSON.stringify(config)],
    {
      serialization: "advanced",
    },
  )
  const [started] = (await Promise.race([
    once(child, "message"),
    once(child, "exit").then(([code]) => {
      throw new Error(`Bench server exited with code ${code}`)
    }),
  ])) as [ServerStarted]
  return {
    ...started,
    async report() {
      child.send("report")
      const [report] = (await once(child, "message")) as [ServerReport]
      return report
    },
    async close() {
      if (child.exitCode !== null) return
      child.send("close")
      await once(child, "exit")
    },
  }
}
