# @postles/push

Typed push notifications for APNs, FCM HTTP v1, Web Push and Amazon ADM. It talks to each service directly over `node:http2` and signs tokens with `node:crypto`, so it has no runtime dependencies.

Requires Node 24 or later.

## Usage

```ts
import { apns, createPushClient } from "@postles/push"

const push = createPushClient({
  apns: { teamId, keyId, key: apnsKeyPem, topic: "com.example.app" },
  fcm: { projectId, clientEmail, privateKey },
  web: { vapid: { subject: "mailto:ops@example.com", publicKey, privateKey } },
  hooks: { onResult: (result) => log(result) },
})

const results = await push.send(
  [iosToken, androidToken, subscription, apns(voipToken, { pushType: "voip" })],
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

**Targets** can be plain token strings, Web Push subscriptions or explicit target objects. `detectPlatform(token)` returns the service selected for a string.

| Input            | Service  |
| ---------------- | -------- |
| Hex-only string  | APNs     |
| amzn1.adm prefix | ADM      |
| Other string     | FCM      |
| endpoint object  | Web Push |
| platform object  | As named |

Hex tokens can be any length or letter case; the ADM prefix also ignores case. An empty string returns `invalid_token` without a request. Use `apns(token, { pushType: "voip" })` for VoIP tokens, `apns(token, { pushType: "liveactivity" })` for Live Activity tokens, `apns(token, { topic })` to choose a topic, or `apns`, `fcm`, `web` and `adm` to force a service.

- **`send(targets, message, { concurrency, signal })`** resolves with one result per target, in input order. Aborting the signal rejects the call, and so does an unexpected error from a send; either way no further targets are sent.
- **`sendStream(targets, message, { concurrency, signal })`** takes any iterable or async iterable of targets and yields results as they complete. It only pulls the next target while fewer than `concurrency` (default 100) sends are in flight. `concurrency` must be a whole number of at least 1.
- **`close({ timeoutMs })`** stops new sends and releases connections. Clients created with identical credentials share connections, so a provider per project does not open one connection each. The last client to close a shared connection drains it: sends still waiting resolve `retryable`, sends still in flight after `timeoutMs` (default 10 seconds) resolve `uncertain`, and none of them throws. A client that shares its connection with another client only lets go of it.
- **A message object is encoded once and that encoding is reused** for every device and every later send of the same object, so treat a message as read-only once sent and build a new object for new content.
- **`stats()`** returns, per origin, the open `sessions`, the requests in flight (`streams`), and the requests `waiting` for a free stream or a session to open.
- **Hooks**: `onRequest({ target, message })` runs before each send, `onResult(result)` after it, and `onConnection(event)` on each connection event (`connect`, `goaway`, `ping_timeout`, `idle_close`, `rotate`, `close`) with its `origin`. Hooks only observe: an error thrown by a hook is ignored and cannot change what is delivered or what `send` returns. A hook that is not set costs nothing per send.

The message has shared fields (`title`, `body`, `data`, `badge`, `sound`, `threadId`, `category`, `collapseKey`, `ttlSeconds`, `priority`) and one override block per platform (`apns`, `fcm`, `web`, `adm`), each with a `raw` escape hatch for fields the library does not model. FCM only accepts string values in `data`, so the FCM adapter sends any value that is not a string as `JSON.stringify(value)`.

Each result has a `status`:

- `sent`: accepted by the push service; `id` holds its message id when it returns one.
- `invalid_token`: the device or subscription is gone; stop sending to it.
- `retryable`: the push was provably not delivered, so sending it again is safe: a refused stream, a failed connection, HTTP 429 or 503, or a service-side retry reason. `retryAfterSeconds` is set when the service gave one, either as seconds or as an HTTP date.
- `uncertain`: the request reached the service but no clear answer came back (a timeout or a reset after the write, or a server error other than 503 such as a 502 from a proxy or FCM `INTERNAL`), so the push may have arrived. Retrying it can show the notification twice; retry only when a duplicate is better than a missed push.
- `rejected`: the message or request was wrong, or the platform is not configured.
- `auth_error`: the credentials were refused.

`reason` is a typed union of the real APNs reasons, FCM error codes, Web Push and ADM errors, plus the transport reasons above. Every result also has `durationMs`.

## Retrying and rate limits

The library does not retry, rate limit or hold sends back: it reports what happened, with `retryAfterSeconds` when the service asked for a wait, and the caller decides when to send again. The only wait is for a free HTTP/2 stream or a connection that is still opening, within the request timeout.

Clients with the same credentials share one connection, and with it the `onConnection` hook of the client that opened it: only that client's hook receives connection events, and it keeps receiving them until the shared connection closes.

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

## Web Push

- **Credentials**: `vapid: { subject, publicKey, privateKey }` with base64url keys, the format `web-push` uses, so existing VAPID keys work unchanged. `subject` is a `mailto:` or `https:` URL. A malformed or mismatched key throws `CredentialError` when the client is created.
- **Encryption**: each push is encrypted for its subscription with `aes128gcm` (RFC 8291) using a fresh sender key, and signed with a VAPID JWT (RFC 8292) that is cached per push service origin for 11 hours. A subscription with a malformed endpoint or keys resolves `invalid_token` without a request.
- **Connections**: push services live on many hosts, so Web Push uses keep-alive HTTPS/1.1 with up to `maxConnections` sockets per host (default 100). `onConnection` events are not emitted, and `stats()` reports every push service together under `web`.
- **Headers**: `ttlSeconds` sets `TTL` (default 28 days), `web.urgency` or else `priority` sets `Urgency`, and `web.topic` or else `collapseKey` sets `Topic`, which must be URL-safe base64 of at most 32 characters or the send throws `RangeError`.
- **Payload**: a JSON object with `title`, `body`, `badge`, `sound`, `web.icon`, `web.image`, `web.url` and `data`, with `web.raw` deep-merged over it so it can match what your service worker already reads. `web.declarative: true` sends Safari's [Declarative Web Push](https://webkit.org/blog/16535/meet-declarative-web-push/) format instead (`web_push: 8030`, `notification.title` and `notification.navigate` from `web.url`, both required) with `Content-Type: application/notification+json`. A body over 4096 bytes after encryption throws `PayloadTooLargeError` before anything is sent.
- **Results**: any 2xx is `sent`, with the push service's `Location` as `id`. 404 and 410 give `invalid_token`, 413 gives `rejected`, and the rest follow the defaults above.

To send one real push, set `VAPID_SUBJECT`, `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY`, then run `pnpm example:web --subscription '<PushSubscription JSON>'`.

## ADM

- **Credentials**: `clientId` and `clientSecret` from the Amazon security profile. An empty value throws `CredentialError` when the client is created; credentials Amazon refuses give `auth_error` results.
- **Connections**: Amazon does not offer HTTP/2, so ADM uses keep-alive HTTPS/1.1 with up to `maxConnections` sockets (default 100), one request each. `onConnection` events are not emitted for ADM. The access token is cached until 5 minutes before it expires, concurrent sends share one refresh, and a `401` refreshes it once and sends again.
- **Payload**: ADM only accepts strings in `data`, so `title`, `body`, `badge`, `sound`, `category`, `threadId` and `data` are all sent as string values in `data`, with anything that is not a string sent as `JSON.stringify(value)`. `data` over 6144 bytes throws `PayloadTooLargeError` before anything is sent.
- **Fields**: `collapseKey` (or `adm.consolidationKey`) sets `consolidationKey`, `ttlSeconds` sets `expiresAfter`, kept between 60 seconds and 31 days, and `priority` is sent as is. `id` holds the `x-amzn-RequestId` of a sent push.
- **Results**: `Unregistered` and `InvalidRegistrationId` give `invalid_token`, and HTTP 429, 500, 502, 503 and 504 give `retryable` with any `Retry-After`, since Amazon asks senders to retry its server errors.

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
