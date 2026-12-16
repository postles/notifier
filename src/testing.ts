import { type OutgoingHttpHeaders } from "node:http2"

import { type Adapter } from "./adapter"
import { SEND_HEADERS as ADM_SEND_HEADERS } from "./adm/adapter"
import { encodeBody as encodeAdmBody } from "./adm/payload"
import { encodeRequest as encodeApnsRequest } from "./apns/payload"
import { createClient } from "./client"
import { SEND_HEADERS as FCM_SEND_HEADERS } from "./fcm/adapter"
import { encodeBody as encodeFcmBody } from "./fcm/payload"
import {
  type DeliveryResult,
  type PushClient,
  type PushHooks,
  type PushMessage,
  type PushTarget,
} from "./types"
import { encodePush } from "./web/payload"

export type ScriptedResult = Omit<DeliveryResult, "target">

export type TargetMatcher = string | ((target: PushTarget) => boolean)

/** What the service would receive, without the authorization header; Web Push shows the payload before encryption. */
export interface RecordedRequest {
  headers: OutgoingHttpHeaders
  body: unknown
}

export interface RecordedSend {
  target: PushTarget
  message: PushMessage
  request: RecordedRequest
}

export interface TestPushClient extends PushClient {
  readonly sends: RecordedSend[]
  respond(match: TargetMatcher, result: ScriptedResult): void
  reset(): void
}

export interface TestClientOptions {
  hooks?: PushHooks
  apnsTopic?: string
}

export function createTestClient(
  options: TestClientOptions = {},
): TestPushClient {
  const { apnsTopic = "com.example.app" } = options
  const sends: RecordedSend[] = []
  let scripts: Array<{ match: TargetMatcher; result: ScriptedResult }> = []

  const adapter: Adapter = {
    async send(target, message) {
      const request = encode(target, message, apnsTopic, Date.now())
      sends.push({ target, message, request })
      const script = scripts.findLast(({ match }) => matches(match, target))
      return { status: "sent", ...script?.result, target }
    },
    async close() {},
  }

  const client = createClient(
    { apns: adapter, fcm: adapter, web: adapter, adm: adapter },
    { hooks: options.hooks },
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

function encode(
  target: PushTarget,
  message: PushMessage,
  apnsTopic: string,
  nowMs: number,
): RecordedRequest {
  switch (target.platform) {
    case "apns": {
      const request = encodeApnsRequest(target, message, apnsTopic, nowMs)
      return { headers: request.headers, body: JSON.parse(request.body) }
    }
    case "fcm":
      return {
        headers: FCM_SEND_HEADERS,
        body: JSON.parse(encodeFcmBody(target.token, message, nowMs)),
      }
    case "web": {
      const { headers, plaintext } = encodePush(message)
      return { headers, body: JSON.parse(plaintext.toString("utf8")) }
    }
    case "adm":
      return {
        headers: ADM_SEND_HEADERS,
        body: JSON.parse(encodeAdmBody(message)),
      }
  }
}

function matches(match: TargetMatcher, target: PushTarget): boolean {
  if (typeof match === "function") return match(target)
  if (target.platform === "web") return target.subscription.endpoint === match
  return target.token === match
}
