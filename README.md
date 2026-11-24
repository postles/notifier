# @postles/push

Typed push notifications for APNs, FCM HTTP v1, Web Push and Amazon ADM. It talks to each service directly over `node:http2` and signs tokens with `node:crypto`, so it has no runtime dependencies.

Requires Node 24 or later.

> APNs and FCM are supported. The Web Push and ADM adapters are not built yet; until they land, those targets resolve as `rejected` with reason `not_configured`.

## Usage

```ts
import { apns, createPushClient, fcm, web } from "@postles/push"

const push = createPushClient({
  apns: { teamId, keyId, key: apnsKeyPem, topic: "com.example.app" },
  fcm: { projectId, clientEmail, privateKey },
  web: { vapid: { subject: "mailto:ops@example.com", publicKey, privateKey } },
  hooks: { onResult: (result) => log(result) },
})

const results = await push.send(
  [apns(iosToken), fcm(androidToken), web(subscription)],
  {
    title: "Your order shipped",
    body: "It arrives on Thursday",
    data: { url: "/orders/42" },
    badge: 1,
    threadId: "orders",
    ttlSeconds: 3600,
    apns: { interruptionLevel: "time-sensitive", mutableContent: true },
    fcm: { channelId: "orders" },
  },
)

for (const result of results) {
  if (result.status === "invalid_token") removeDevice(result.target)
  if (result.status === "retryable")
    requeue(result.target, result.retryAfterSeconds)
}

await push.close({ timeoutMs: 10_000 })
```

## API

- **Targets** are explicit, never guessed from the token: `apns(token, { pushType, topic })`, `fcm(token)`, `web(subscription)`, `adm(token)`.
- **`send(targets, message, { concurrency, signal })`** resolves with one result per target, in input order. Aborting the signal rejects the call, and so does an unexpected error from a send; either way no further targets are sent.
- **`sendStream(targets, message, { concurrency, signal })`** takes any iterable or async iterable of targets and yields results as they complete. It only pulls the next target while fewer than `concurrency` (default 100) sends are in flight. `concurrency` must be a whole number of at least 1.
- **`close({ timeoutMs })`** stops new sends and releases connections. Clients created with identical credentials share connections, so a provider per project does not open one connection each. The last client to close a shared connection drains it: sends still waiting resolve `retryable`, sends still in flight after `timeoutMs` (default 10 seconds) resolve `uncertain`, and none of them throws. A client that shares its connection with another client only lets go of it.
- **`stats()`** returns, per origin, the open `sessions`, the sends `inFlight` and `queued`, and `pausedUntil` (epoch milliseconds) while the origin is paused by a `Retry-After`.
- **Hooks**: `onRequest({ target, message })` runs before each send, `onResult(result)` after it, and `onConnection(event)` on each connection event (`connect`, `goaway`, `ping_timeout`, `idle_close`, `rotate`, `close`) with its `origin`. Hooks only observe: an error thrown by a hook is ignored and cannot change what is delivered or what `send` returns. A hook that is not set costs nothing per send.

The message has shared fields (`title`, `body`, `data`, `badge`, `sound`, `threadId`, `category`, `collapseKey`, `ttlSeconds`, `priority`) and one override block per platform (`apns`, `fcm`, `web`, `adm`), each with a `raw` escape hatch for fields the library does not model. FCM only accepts string values in `data`, so the FCM adapter sends any value that is not a string as `JSON.stringify(value)`.

Each result has a `status`:

- `sent`: accepted by the push service; `id` holds its message id when it returns one.
- `invalid_token`: the device or subscription is gone; stop sending to it.
- `retryable`: the push was provably not delivered, so sending it again is safe: a refused stream, a failed connection, a full queue (`queue_full`), HTTP 429 or 503, or a service-side retry reason. `retryAfterSeconds` is set when the service gave one, either as seconds or as an HTTP date.
- `uncertain`: the request reached the service but no clear answer came back (a timeout or a reset after the write, or a server error other than 503 such as a 502 from a proxy or FCM `INTERNAL`), so the push may have arrived. Retrying it can show the notification twice; retry only when a duplicate is better than a missed push.
- `rejected`: the message or request was wrong, or the platform is not configured.
- `auth_error`: the credentials were refused.

`reason` is a typed union of the real APNs reasons, FCM error codes, Web Push and ADM errors, plus the transport reasons above. Every result also has `attempts` (sends made for that target, retries included) and `durationMs`.

## Limits and retry

```ts
const push = createPushClient({
  fcm: { projectId, clientEmail, privateKey },
  maxQueued: 10_000,
  rateLimit: { perSecond: 5_000 },
  retry: {
    attempts: 3,
    baseDelayMs: 200,
    maxDelayMs: 30_000,
    deadlineMs: 60_000,
  },
})
```

- **`maxQueued`** (default 10,000) caps the sends one shared connection holds at once, waiting or in flight. Past it, a send resolves `retryable` with reason `queue_full` straight away instead of piling up memory. `concurrency` on `send` and `sendStream` still limits each call on its own.
- **Pausing**: when a service answers 429 or 503 with `Retry-After`, new sends to it wait until then instead of hammering it. A send that would wait longer than 30 seconds resolves `retryable` with `retryAfterSeconds`.
- **`rateLimit: { perSecond }`** spreads sends evenly, for example to stay under an FCM project quota.
- **`retry`** is off by default. It resends `retryable` results up to `attempts` sends in all, waiting a random time up to `baseDelayMs` doubled per attempt and capped at `maxDelayMs`, or the service's `Retry-After` when that is longer. No new attempt starts after `deadlineMs`. `uncertain` results are only retried with `retryUncertain: true`.

These limits belong to the shared connection, so clients with the same credentials share them too: the client that opens the connection sets them, and later clients with the same credentials use those, whatever they pass. The same goes for the `onConnection` hook: only the opening client's hook receives connection events, and it keeps receiving them until the shared connection closes.

## APNs

- **Credentials**: `teamId`, `keyId` and the `.p8` contents as `key`, with real or escaped (`\n`) line breaks. A malformed value throws `CredentialError` when the client is created, and its `field` names the one to fix. `production: true` sends to `api.push.apple.com`, otherwise the sandbox.
- **Connections**: one HTTP/2 connection per team and environment, shared by every client. The provider token is signed once and refreshed after 50 minutes, or once straight away if APNs answers `ExpiredProviderToken`.
- **Push types**: `apns(token, { pushType })` takes `alert`, `background`, `voip`, `liveactivity`, `location`, `complication`, `fileprovider`, `mdm` or `pushtotalk`. Without one, a message with `apns.liveActivity` is sent as `liveactivity`, a message with nothing to show as `background`, and anything else as `alert`. The topic suffix Apple requires for each type is added to `topic` for you.
- **Headers**: `priority: "normal"` and background pushes use `apns-priority: 5`, everything else `10`. `ttlSeconds` sets `apns-expiration` (`0` means deliver now or never), and `collapseKey` sets `apns-collapse-id`, at most 64 bytes.
- **Live Activities**: set `apns.liveActivity` to `{ event: "start", attributesType, attributes, contentState }`, `{ event: "update", contentState }` or `{ event: "end" }`, with optional `timestamp`, `staleDate` and `dismissalDate` in Unix seconds.
- **Payload size**: a payload over 4096 bytes (5120 for VoIP) throws `PayloadTooLargeError` with its `size` and `limit` before anything is sent.

To send one real push to a sandbox device, set `APNS_TEAM_ID`, `APNS_KEY_ID`, `APNS_KEY_FILE` (path to the `.p8`) and `APNS_TOPIC`, then run `pnpm example:apns --token <device token>`. `pnpm bench:apns` sends 10,000 pushes to a local HTTP/2 server and prints the throughput.

## FCM

- **Credentials**: `projectId`, `clientEmail` and `privateKey` from the Firebase service account JSON (`project_id`, `client_email`, `private_key`), with real or escaped (`\n`) line breaks. A malformed key throws `CredentialError` when the client is created; an account Google refuses gives `auth_error` results.
- **Connections**: one HTTP/2 connection, with as many sends in flight as FCM allows. The OAuth access token is cached until 5 minutes before it expires, and concurrent sends share one refresh.
- **Delivery**: `fcm.delivery: "data-only"` sends no notification block and moves `title`, `body`, `badge`, `sound`, `category`, `fcm.channelId` and `fcm.tag` into `data`, for apps that draw their own notification. `fcm.webpush` and `fcm.apns` are sent as is.

To send one real push, set `FCM_SERVICE_ACCOUNT_FILE` to the service account JSON file, then run `pnpm example:fcm --token <device token>`. `pnpm bench:fcm` sends 10,000 pushes to a local HTTP/2 server and prints the throughput.

## Testing your code

```ts
import { apns } from "@postles/push"
import { createTestClient } from "@postles/push/testing"

const push = createTestClient()
push.respond("bad-token", { status: "invalid_token", reason: "BadDeviceToken" })

await push.send([apns("bad-token"), apns("good-token")], { title: "Hi" })
push.sends // every target and message that was sent
```

## Development

```sh
pnpm install
pnpm format:check && pnpm typecheck && pnpm test && pnpm build
```
