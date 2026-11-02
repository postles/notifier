import { type KeyObject } from "node:crypto"
import { type SecureClientSessionOptions } from "node:http2"

import { type Adapter } from "../adapter"
import { Http2Client } from "../http2"
import { JwtCache, toPrivateKey } from "../jwt"
import { type ApnsConfig, type ApnsTarget } from "../types"
import { ApnsCredentialError } from "./errors"
import { buildHeaders, resolvePushType } from "./headers"
import { buildPayload, encodePayload } from "./payload"
import { responseReason, toResult } from "./results"

export const APNS_ORIGINS = {
  production: "https://api.push.apple.com",
  sandbox: "https://api.sandbox.push.apple.com",
}

// APNs rejects tokens older than an hour and refreshes more often than every 20 minutes.
const TOKEN_LIFETIME_SECONDS = 3600
const TOKEN_REFRESH_BEFORE_SECONDS = 600

const APPLE_ID = /^[A-Z0-9]{10}$/

export interface ApnsAdapterOptions {
  /** Replaces the APNs origin, e.g. with a local test server. */
  origin?: string
  connect?: SecureClientSessionOptions
  now?: () => number
}

interface SharedClient {
  client: Http2Client
  refs: number
}

const clients = new Map<string, SharedClient>()

export function createApnsAdapter(
  config: ApnsConfig,
  options: ApnsAdapterOptions = {},
): Adapter<ApnsTarget> {
  const key = signingKey(config)
  const now = options.now ?? Date.now
  const origin =
    options.origin ??
    (config.production ? APNS_ORIGINS.production : APNS_ORIGINS.sandbox)
  const clientKey = `${config.teamId} ${origin}`
  const http = acquireClient(clientKey, options.connect)
  const newTokens = () =>
    new JwtCache({
      algorithm: "ES256",
      key,
      keyId: config.keyId,
      claims: (iat) => ({ iss: config.teamId, iat }),
      lifetimeSeconds: TOKEN_LIFETIME_SECONDS,
      refreshBeforeSeconds: TOKEN_REFRESH_BEFORE_SECONDS,
      now,
    })
  let tokens = newTokens()
  let closed = false

  return {
    async send(target, message, { signal }) {
      const nowMs = now()
      const pushType = resolvePushType(target, message)
      const body = encodePayload(
        pushType,
        buildPayload(pushType, message, nowMs),
      )
      const headers = buildHeaders({
        pushType,
        target,
        message,
        defaultTopic: config.topic,
        nowMs,
      })
      const url = `${origin}/3/device/${encodeURIComponent(target.token)}`
      const post = (token: string) =>
        http.request(url, {
          headers: { ...headers, authorization: `bearer ${token}` },
          body,
          signal,
        })

      const token = tokens.get()
      let response = await post(token)
      if (responseReason(response) === "ExpiredProviderToken") {
        if (tokens.get() === token) tokens = newTokens()
        response = await post(tokens.get())
      }
      return toResult(target, response)
    },

    async close() {
      if (closed) return
      closed = true
      await releaseClient(clientKey)
    },
  }
}

function signingKey(config: ApnsConfig): KeyObject {
  if (!APPLE_ID.test(config.teamId)) {
    throw new ApnsCredentialError(
      "teamId",
      "APNs teamId must be the 10-character Team ID of the developer account",
    )
  }
  if (!APPLE_ID.test(config.keyId)) {
    throw new ApnsCredentialError(
      "keyId",
      "APNs keyId must be the 10-character Key ID of the .p8 key",
    )
  }
  let key: KeyObject
  try {
    key = toPrivateKey(config.key)
  } catch (error) {
    throw new ApnsCredentialError(
      "key",
      "APNs key is not a readable PEM private key; pass the .p8 file contents",
      { cause: error },
    )
  }
  if (
    key.asymmetricKeyType !== "ec" ||
    key.asymmetricKeyDetails?.namedCurve !== "prime256v1"
  ) {
    throw new ApnsCredentialError(
      "key",
      "APNs key must be the P-256 key from a .p8 file",
    )
  }
  return key
}

function acquireClient(
  key: string,
  connect: SecureClientSessionOptions | undefined,
): Http2Client {
  let shared = clients.get(key)
  if (!shared) {
    shared = { client: new Http2Client({ connect }), refs: 0 }
    clients.set(key, shared)
  }
  shared.refs++
  return shared.client
}

async function releaseClient(key: string): Promise<void> {
  const shared = clients.get(key)
  if (!shared) return
  shared.refs--
  if (shared.refs > 0) return
  clients.delete(key)
  await shared.client.close()
}
