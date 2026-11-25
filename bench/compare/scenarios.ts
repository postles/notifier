import { type SendStatus } from "../../src/types"
import { type Measurement } from "../lib/measure"
import {
  type Behavior,
  type BenchPlatform,
  type ServerStarted,
} from "../lib/servers"

export const DELAY_MS = 50

export type Library = "postles" | "legacy"

export type Outcome = SendStatus | "error"

export interface BenchMessage {
  title?: string
  body?: string
  badge?: number
  sound?: string
  data?: Record<string, string>
  threadId?: string
  category?: string
  collapseKey?: string
  ttlSeconds?: number
  priority?: "high" | "normal"
  contentAvailable?: boolean
  mutableContent?: boolean
}

export interface DriverOptions {
  concurrency?: number
  maxConnections?: number
}

export type Workload =
  | { kind: "calls"; callers: number; calls: number }
  | { kind: "batch"; size: number }
  | { kind: "cold" }

export interface Scenario {
  id: string
  label: string
  platforms: BenchPlatform[]
  workload: Workload
  behavior: Behavior
  options?: DriverOptions
  /** Compare every result with the server's last answer for its token. */
  check?: boolean
  quick: boolean
}

export const MESSAGE: BenchMessage = {
  title: "Your order shipped",
  body: "It arrives on Thursday",
}

const BATCH_OPTIONS: DriverOptions = { concurrency: 1000 }

export function scenarios(quick: boolean): Scenario[] {
  const perPlatform = (platform: BenchPlatform): Scenario[] => [
    {
      id: `${platform}-1-caller`,
      label: "1 push per call, 1 caller",
      platforms: [platform],
      workload: { kind: "calls", callers: 1, calls: quick ? 100 : 200 },
      behavior: { delayMs: DELAY_MS },
      quick: true,
    },
    {
      id: `${platform}-50-callers`,
      label: "1 push per call, 50 callers",
      platforms: [platform],
      workload: { kind: "calls", callers: 50, calls: quick ? 2_000 : 5_000 },
      behavior: { delayMs: DELAY_MS },
      quick: true,
    },
    {
      id: `${platform}-10k`,
      label: "10,000 tokens in one send",
      platforms: [platform],
      workload: { kind: "batch", size: 10_000 },
      behavior: { delayMs: DELAY_MS },
      options: BATCH_OPTIONS,
      quick: true,
    },
    {
      id: `${platform}-100k`,
      label: "100,000 tokens in one send",
      platforms: [platform],
      workload: { kind: "batch", size: 100_000 },
      behavior: { delayMs: DELAY_MS },
      options: BATCH_OPTIONS,
      quick: false,
    },
    {
      id: `${platform}-errors`,
      label: "20% dead tokens, 429 bursts",
      platforms: [platform],
      workload: { kind: "batch", size: 10_000 },
      behavior: {
        delayMs: DELAY_MS,
        deadEvery: 5,
        burst: { every: 1_000, length: 100, retryAfterSeconds: 1 },
      },
      options: BATCH_OPTIONS,
      check: true,
      quick: true,
    },
    {
      id: `${platform}-goaway`,
      label: "GOAWAY partway",
      platforms: [platform],
      workload: { kind: "batch", size: 10_000 },
      behavior: { delayMs: DELAY_MS, goawayAfter: 3_000 },
      options: BATCH_OPTIONS,
      check: true,
      quick: true,
    },
    {
      id: `${platform}-cold`,
      label: "Cold start (new client, first push)",
      platforms: [platform],
      workload: { kind: "cold" },
      behavior: { delayMs: DELAY_MS },
      quick: true,
    },
  ]
  const all: Scenario[] = [
    ...perPlatform("apns"),
    ...perPlatform("fcm"),
    {
      id: "mixed",
      label: "Mixed iOS and Android, 10,000 tokens",
      platforms: ["apns", "fcm"],
      workload: { kind: "batch", size: 10_000 },
      behavior: { delayMs: DELAY_MS },
      options: BATCH_OPTIONS,
      quick: true,
    },
  ]
  return quick ? all.filter((scenario) => scenario.quick) : all
}

export interface RunJob {
  library: Library
  scenario: Scenario
  endpoints: ServerStarted
  /** Sends these messages one by one instead of running the scenario's workload. */
  messages?: BenchMessage[]
}

export interface RunResult {
  measurement: Measurement
  outcomes: Record<string, number>
  connections?: number
  byToken?: Record<string, Outcome>
}
