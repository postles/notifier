import { parseArgs } from "node:util"

import { createPostlesClient, toTarget } from "./postles"
import { MESSAGE } from "../compare/scenarios"
import { measure, round } from "./measure"
import {
  type BenchPlatform,
  benchToken,
  startServers,
  STREAM_LIMITS,
} from "./servers"

export async function throughput(platform: BenchPlatform): Promise<void> {
  const { values } = parseArgs({
    options: {
      sends: { type: "string", default: "10000" },
      concurrency: { type: "string", default: "100" },
      "max-connections": { type: "string", default: "4" },
      delay: { type: "string", default: "50" },
      streams: { type: "string", default: String(STREAM_LIMITS[platform]) },
    },
  })
  const sends = Number(values.sends)
  const concurrency = Number(values.concurrency)
  const maxConnections = Number(values["max-connections"])
  const servers = await startServers({
    platforms: [platform],
    behavior: { delayMs: Number(values.delay) },
    streams: { ...STREAM_LIMITS, [platform]: Number(values.streams) },
  })
  const { client, connections } = createPostlesClient(servers, {
    maxConnections,
  })
  const targets = Array.from({ length: sends }, (_, i) =>
    toTarget({ platform, token: benchToken(platform, i) }),
  )
  let sent = 0
  const result = await measure(sends, async () => {
    const durations: number[] = []
    for await (const { status, durationMs } of client.sendStream(
      targets,
      MESSAGE,
      {
        concurrency,
      },
    )) {
      if (status === "sent") sent++
      durations.push(durationMs)
    }
    return durations
  })
  await client.close()
  const server = await servers.report()
  await servers.close()
  const { latencyMs } = result
  console.log(
    `${platform}: ${sent}/${sends} sent at ${values.delay} ms delay, concurrency ${concurrency}, ` +
      `up to ${maxConnections} connections of ${values.streams} streams: ` +
      `${round(result.sendsPerSecond)} sends/s, p50 ${round(latencyMs?.p50, 1)} ms, ` +
      `p99 ${round(latencyMs?.p99, 1)} ms, ${round(result.cpuMsPer1000, 1)} ms CPU per 1,000 sends, ` +
      `${connections()} connection(s), peak RSS ${round(result.peakRssMb)} MB; ` +
      `event loop busy ${round(result.busy * 100)}% (client), ${round(server.busy * 100)}% (fake server)`,
  )
}
