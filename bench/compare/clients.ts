import PushNotifications from "node-pushnotifications"

import { testKeys } from "../../src/test/fixtures"
import { type PushMessage } from "../../src/types"
import {
  BENCH_CREDENTIALS,
  createPostlesClient,
  toTarget,
} from "../lib/postles"
import { type BenchTarget, type ServerStarted } from "../lib/servers"
import {
  type BenchMessage,
  type DriverOptions,
  type Library,
  type Outcome,
} from "./scenarios"
import { acceptSchemeWithColon } from "./scheme-shim"

export interface Driver {
  send(targets: BenchTarget[], message: BenchMessage): Promise<Outcome[]>
  connections(): number | undefined
  close(): Promise<void>
}

export function createDriver(
  library: Library,
  endpoints: ServerStarted,
  options: DriverOptions = {},
): Driver {
  return library === "postles"
    ? postlesDriver(endpoints, options)
    : legacyDriver(endpoints)
}

function postlesDriver(
  endpoints: ServerStarted,
  options: DriverOptions,
): Driver {
  const { client, connections } = createPostlesClient(endpoints, options)
  return {
    async send(targets, message) {
      const results = await client.send(
        targets.map(toTarget),
        toPushMessage(message),
        { concurrency: options.concurrency },
      )
      return results.map((result) => result.status)
    },
    connections,
    close: () => client.close(),
  }
}

export function toPushMessage({
  contentAvailable,
  mutableContent,
  ...message
}: BenchMessage): PushMessage {
  const apnsOverrides = { contentAvailable, mutableContent }
  return contentAvailable || mutableContent
    ? { ...message, apns: apnsOverrides }
    : message
}

function legacyDriver(endpoints: ServerStarted): Driver {
  acceptSchemeWithColon()
  const apnsUrl = endpoints.apns && new URL(endpoints.apns.origin)
  const push = new PushNotifications({
    apn: apnsUrl && {
      token: {
        key: testKeys.ec.pem,
        keyId: BENCH_CREDENTIALS.apns.keyId,
        teamId: BENCH_CREDENTIALS.apns.teamId,
      },
      production: false,
      address: apnsUrl.hostname,
      port: Number(apnsUrl.port || 443),
      ca: endpoints.apns?.ca,
    },
    fcm: {
      appName: "bench",
      serviceAccountKey: BENCH_CREDENTIALS.fcm,
    },
  })

  return {
    async send(targets, message) {
      const regIds = targets.map(({ platform, token }) => ({
        id: token,
        type: platform === "apns" ? "apn" : "fcm",
      }))
      const results = await push.send(regIds, toLegacyData(message))
      const outcomes = new Map<string, Outcome>()
      for (const { message: entries } of results) {
        for (const entry of entries) {
          outcomes.set(String(entry.regId), legacyOutcome(entry.error))
        }
      }
      return targets.map(({ token }) => outcomes.get(token) ?? "error")
    },
    connections: () => undefined,
    close: async () => {
      const apn = (push as unknown as { apn?: { shutdown?: () => void } }).apn
      apn?.shutdown?.()
    },
  }
}

export function toLegacyData(message: BenchMessage): Record<string, unknown> {
  const { data, ttlSeconds, contentAvailable, mutableContent, ...rest } =
    message
  return {
    ...rest,
    topic: BENCH_CREDENTIALS.apns.topic,
    custom: data,
    ...(ttlSeconds !== undefined && { timeToLive: ttlSeconds }),
    ...(contentAvailable && { contentAvailable: true }),
    ...(mutableContent && { mutableContent: 1 }),
  }
}

function legacyOutcome(error: unknown): Outcome {
  if (!error) return "sent"
  const text = [
    (error as { code?: string }).code,
    error instanceof Error ? error.message : String(error),
  ].join(" ")
  if (/Unregistered|BadDeviceToken|not-registered/i.test(text)) {
    return "invalid_token"
  }
  if (/TooManyRequests|rate-exceeded|quota|429/i.test(text)) return "retryable"
  return "error"
}
