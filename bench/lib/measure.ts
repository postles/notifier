import { monitorEventLoopDelay, performance } from "node:perf_hooks"

export interface Measurement {
  sends: number
  seconds: number
  sendsPerSecond: number
  latencyMs?: { p50: number; p95: number; p99: number }
  cpuMsPer1000: number
  peakRssMb: number
  eventLoopDelayP99Ms: number
  busy: number
}

export function percentile(sorted: ArrayLike<number>, p: number): number {
  if (sorted.length === 0) return Number.NaN
  const index = Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1)
  return sorted[Math.max(0, index)]!
}

export function latencies(values: readonly number[]) {
  if (values.length === 0) return undefined
  const sorted = Float64Array.from(values).sort()
  return {
    p50: percentile(sorted, 0.5),
    p95: percentile(sorted, 0.95),
    p99: percentile(sorted, 0.99),
  }
}

export async function measure(
  sends: number,
  work: () => Promise<readonly number[] | void>,
): Promise<Measurement> {
  const loop = monitorEventLoopDelay({ resolution: 10 })
  loop.enable()
  const cpu = process.cpuUsage()
  const elu = performance.eventLoopUtilization()
  const started = performance.now()
  const durations = await work()
  const seconds = (performance.now() - started) / 1000
  const { user, system } = process.cpuUsage(cpu)
  loop.disable()
  return {
    sends,
    seconds,
    sendsPerSecond: sends / seconds,
    latencyMs: durations ? latencies(durations) : undefined,
    cpuMsPer1000: (user + system) / sends,
    peakRssMb: process.resourceUsage().maxRSS / 1024,
    eventLoopDelayP99Ms: loop.percentile(99) / 1e6,
    busy: performance.eventLoopUtilization(elu).utilization,
  }
}

export function round(value: number | undefined, digits = 0): string {
  if (value === undefined || Number.isNaN(value)) return "n/a"
  return value.toLocaleString("en-US", {
    maximumFractionDigits: digits,
    minimumFractionDigits: digits,
  })
}
