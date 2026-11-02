import {
  buildPushClient,
  type PushClient,
  type PushHooks,
} from "./core/client"
import type { Message } from "./core/message"
import type { Transport } from "./core/registry"
import type { PushResult } from "./core/result"
import { targetKey, type Target } from "./core/targets"

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown
  ? Omit<T, K>
  : never

export type ScriptedResult = DistributiveOmit<PushResult, "target">

export interface RecordedSend {
  target: Target
  message: Message
}

export interface TestClientOptions {
  respond?: (
    target: Target,
    message: Message,
  ) => ScriptedResult | Promise<ScriptedResult>
  hooks?: PushHooks
}

export interface TestPushClient extends PushClient {
  readonly sends: readonly RecordedSend[]
  script(target: Target, result: ScriptedResult): void
}

export function createTestClient(
  options: TestClientOptions = {},
): TestPushClient {
  const sends: RecordedSend[] = []
  const scripted = new Map<string, ScriptedResult>()
  let sentCount = 0
  const nextSent = (): ScriptedResult => ({
    status: "sent",
    id: `test-${++sentCount}`,
  })

  const transport: Transport = {
    async send(target, message) {
      sends.push({ target, message })
      const result =
        scripted.get(targetKey(target)) ??
        (await options.respond?.(target, message)) ??
        nextSent()
      return { ...result, target } as PushResult
    },
    close() {},
  }

  const client = buildPushClient(
    { get: () => transport, close: async () => {} },
    options.hooks,
  )

  return {
    ...client,
    sends,
    script(target, result) {
      scripted.set(targetKey(target), result)
    },
  }
}
