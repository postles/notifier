import { performance } from "node:perf_hooks"

import { measure } from "../lib/measure"
import { type BenchTarget, benchToken } from "../lib/servers"
import { createDriver, type Driver } from "./clients"
import { MESSAGE, type Outcome, type RunJob, type RunResult } from "./scenarios"

const job = JSON.parse(process.argv[2]!) as RunJob
const { scenario } = job

function targetsFor(size: number): BenchTarget[] {
  const { platforms } = scenario
  return Array.from({ length: size }, (_, i) => {
    const platform = platforms[i % platforms.length]!
    return { platform, token: benchToken(platform, i) }
  })
}

async function main(): Promise<RunResult> {
  const { workload } = scenario
  const all: Outcome[] = []
  let targets: BenchTarget[] = []
  let driver: Driver | undefined
  const open = () => createDriver(job.library, job.endpoints, scenario.options)

  const { messages } = job
  const sends = messages
    ? messages.length
    : workload.kind === "batch"
      ? workload.size
      : workload.kind === "cold"
        ? 1
        : workload.calls
  const measurement = await measure(sends, async () => {
    if (messages) {
      driver = open()
      targets = targetsFor(1)
      for (const message of messages) {
        all.push(...(await driver.send(targets, message)))
      }
      return
    }
    if (workload.kind === "cold") {
      targets = targetsFor(1)
      const started = performance.now()
      driver = open()
      all.push(...(await driver.send(targets, MESSAGE)))
      return [performance.now() - started]
    }
    driver = open()
    if (workload.kind === "batch") {
      targets = targetsFor(workload.size)
      all.push(...(await driver.send(targets, MESSAGE)))
      return
    }
    targets = targetsFor(workload.calls)
    const durations: number[] = []
    let next = 0
    const caller = async () => {
      while (next < targets.length) {
        const target = targets[next++]!
        const started = performance.now()
        all.push(...(await driver!.send([target], MESSAGE)))
        durations.push(performance.now() - started)
      }
    }
    await Promise.all(Array.from({ length: workload.callers }, caller))
    return durations
  })
  const connections = driver?.connections()
  await driver?.close()
  return {
    measurement,
    outcomes: tally(all),
    connections,
    byToken: scenario.check
      ? Object.fromEntries(targets.map(({ token }, i) => [token, all[i]!]))
      : undefined,
  }
}

function tally(outcomes: Outcome[]): Record<string, number> {
  const counts: Record<string, number> = {}
  for (const outcome of outcomes) counts[outcome] = (counts[outcome] ?? 0) + 1
  return counts
}

const line = `RESULT ${JSON.stringify(await main())}\n`
process.stdout.write(line, () => process.exit(0))
