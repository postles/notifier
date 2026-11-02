import { type Adapter } from "./adapter"
import { createClient } from "./client"
import {
  type PushClient,
  type PushHooks,
  type PushMessage,
  type PushTarget,
  type SendResult,
} from "./types"

export type ScriptedResult = Omit<SendResult, "target">

/** A device token, a Web Push endpoint, or a predicate over the target. */
export type TargetMatcher = string | ((target: PushTarget) => boolean)

export interface RecordedSend {
  target: PushTarget
  message: PushMessage
}

export interface TestPushClient extends PushClient {
  readonly sends: RecordedSend[]
  /** Scripts the result for matching targets; the latest matching script wins, unmatched targets are `sent`. */
  respond(match: TargetMatcher, result: ScriptedResult): void
  reset(): void
}

export function createTestClient(
  options: { hooks?: PushHooks } = {},
): TestPushClient {
  const sends: RecordedSend[] = []
  let scripts: Array<{ match: TargetMatcher; result: ScriptedResult }> = []

  const adapter: Adapter = {
    async send(target, message) {
      sends.push({ target, message })
      const script = scripts.findLast(({ match }) => matches(match, target))
      return { status: "sent", ...script?.result, target }
    },
    async close() {},
  }

  const client = createClient(
    { apns: adapter, fcm: adapter, web: adapter, adm: adapter },
    options.hooks,
  )

  return {
    ...client,
    sends,
    respond(match, result) {
      scripts.push({ match, result })
    },
    reset() {
      sends.length = 0
      scripts = []
    },
  }
}

function matches(match: TargetMatcher, target: PushTarget): boolean {
  if (typeof match === "function") return match(target)
  if (target.platform === "web") return target.subscription.endpoint === match
  return target.token === match
}
