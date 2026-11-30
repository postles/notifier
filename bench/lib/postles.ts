import { createApnsAdapter } from "../../src/apns/adapter"
import { createClient } from "../../src/client"
import { createFcmAdapter } from "../../src/fcm/adapter"
import { apns, fcm } from "../../src/targets"
import { testKeys } from "../../src/test/fixtures"
import { type ConnectionEvent, type PushTarget } from "../../src/types"
import { type BenchTarget, type ServerStarted } from "./servers"

export const BENCH_CREDENTIALS = {
  apns: {
    teamId: "TEAM123456",
    keyId: "KEY1234567",
    key: testKeys.ec.pem,
    topic: "com.example.app",
  },
  fcm: {
    projectId: "bench",
    clientEmail: "bench@bench.iam.gserviceaccount.com",
    privateKey: testKeys.rsa.pem,
  },
}

export function toTarget({ platform, token }: BenchTarget): PushTarget {
  return platform === "apns" ? apns(token) : fcm(token)
}

export function createPostlesClient(
  endpoints: ServerStarted,
  { maxConnections }: { maxConnections?: number } = {},
) {
  let connections = 0
  const shared = {
    maxConnections,
    onEvent: (event: ConnectionEvent) => {
      if (event.type === "connect") connections++
    },
  }
  const adapters: Parameters<typeof createClient>[0] = {}
  if (endpoints.apns) {
    adapters.apns = createApnsAdapter(BENCH_CREDENTIALS.apns, {
      ...shared,
      origin: endpoints.apns.origin,
      connect: { ca: endpoints.apns.ca },
    })
  }
  if (endpoints.fcm) {
    adapters.fcm = createFcmAdapter(BENCH_CREDENTIALS.fcm, {
      ...shared,
      origin: endpoints.fcm.origin,
      tokenUrl: `${endpoints.fcm.origin}/token`,
      connect: { ca: endpoints.fcm.ca },
    })
  }
  const client = createClient(adapters)
  return { client, connections: () => connections }
}
