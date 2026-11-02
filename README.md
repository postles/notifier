# @postles/notifier

Typed push notifications for APNs, FCM, Web Push and Amazon ADM. It talks to each provider directly with `node:http2` and `node:crypto` and has no runtime dependencies.

> Status: core only. The APNs, FCM, Web Push and ADM adapters land in follow-up releases, so `createPushClient` cannot send to a real provider yet.

Requires Node.js 24 or later.

## Usage

```ts
import { apns, createPushClient, fcm, web } from "@postles/notifier"

const push = createPushClient({
  apns: { ... },
  fcm: { ... },
  web: { ... },
  hooks: {
    onResult: (result, { durationMs }) => metrics.record(result.status, durationMs),
  },
})

const results = await push.send(
  [apns(iosToken), fcm(androidToken), web(subscription)],
  {
    title: "Evening prayer",
    body: "Your session is ready",
    data: { sessionId: "123" },
    ttl: "1d",
    apns: { raw: { "content-available": 1 } },
  },
)

for (const result of results) {
  if (result.status === "invalid_token") await removeDevice(result.target)
  if (result.status === "retryable") retryLater(result.target, result.retryAfter)
}

await push.close()
```

### Targets

Every target says which platform it is for. The library never guesses the platform from the shape of a token.

- `apns(token, { pushType?, topic? })`: APNs, `pushType` defaults to `alert`
- `apns.voip(token)`, `apns.background(token)`, `apns.liveActivity(token)`: APNs with that push type
- `fcm(token)`: Firebase Cloud Messaging
- `web(subscription)`: Web Push, using the browser's `PushSubscription` JSON
- `adm(registrationId)`: Amazon Device Messaging

### Message

Shared fields: `title`, `body`, `data`, `badge`, `sound`, `category`, `threadId`, `collapseKey`, `priority` (`"high"` or `"normal"`), `ttl` (seconds, or a duration such as `"30m"` or `"28d"`) and `silent`.

Each platform also has an optional override block (`apns`, `fcm`, `web`, `adm`). Its fields are defined by that platform's adapter, and every block has a `raw` escape hatch that is merged into the provider payload as is.

### Results

`send` returns one result per target, in the same order. It does not throw for a failed target; check `status` instead:

- `sent`: accepted by the provider. `id` is the provider's message id.
- `invalid_token`: the token or subscription is gone. Remove it.
- `retryable`: try again later. `retryAfter` is in seconds when the provider gives one.
- `rejected`: the provider refused this message. Retrying will not help.
- `auth_error`: your credentials were refused.

Every failed result has a typed `reason` and the original error or response as `cause`.

`send` only throws for programmer errors: a target whose platform has no config (`PushConfigError`) and a payload over the provider's size limit (`PayloadTooLargeError`). Aborting through `signal` rejects with the signal's reason.

### Large sends

`sendStream` takes an iterable or async iterable of `{ target, message }` and yields results as they finish. It never has more than `concurrency` sends in flight (default 100), and it only pulls the next item from your source when a slot frees up.

```ts
const stream = push.sendStream(devicesFromDatabase(), { concurrency: 200 })
for await (const result of stream) {
  await record(result)
}
```

### One client per set of credentials

`getPushClient(key, config)` returns the same client for the same key, so a multi-tenant service keeps one HTTP/2 connection per tenant. Change the key when the credentials change. `client.close()` removes it from the pool and `closePushClients()` closes every pooled client.

### Testing

`createTestClient()` returns a client that sends nothing. It records every send in `client.sends`, returns `sent` by default, and lets you script a result per target:

```ts
const push = createTestClient()
push.script(apns("expired"), {
  status: "invalid_token",
  reason: "transport_error",
})

await notifyUser(push, user)
expect(push.sends).toHaveLength(2)
```

Pass `respond: (target, message) => result` to compute results instead.

## Adding an adapter

Each platform lives in its own folder under `src/`, for example `src/apns/`. `src/core` holds nothing platform specific.

1. Declare the adapter's config, override block and failure reasons by augmenting the registry interfaces:

   ```ts
   declare module "../core/registry" {
     interface PlatformConfigs {
       apns: ApnsConfig
     }
     interface PlatformOverrides {
       apns: ApnsOverrides
     }
     interface PlatformReasons {
       apns: "BadDeviceToken" | "Unregistered" | "TooManyRequests"
     }
   }
   ```

2. Implement a `Transport`: `send(target, message, signal)` resolves to a `PushResult` for every provider response, and `close()` releases connections. Throw `PayloadTooLargeError` before sending an oversized payload. Any other thrown error becomes a `retryable` result with reason `transport_error` (or `timeout`).
3. Register it with `registerTransport("apns", (config) => new ApnsTransport(config))` and import the adapter from `src/index.ts`. The client creates the transport the first time a target for that platform is sent.

Shared helpers for adapters:

- `src/core/http2.ts`: `Http2Client`, one HTTP/2 session per origin. It connects on first use, queues requests beyond the server's `maxConcurrentStreams`, reconnects after GOAWAY or a socket error, retries a request the server refused before processing it, and has idle and request timeouts.
- `src/core/jwt.ts`: `signJwt` for ES256 and RS256, and `createJwtCache`, which reuses a token until it reaches `refreshAfterSeconds`.
- `test/support/h2-server.ts`: `startH2Server(handler)`, a local TLS HTTP/2 server with a throwaway self-signed certificate (needs `openssl` on the path), for replaying provider responses in adapter tests.

## Development

```sh
pnpm install
pnpm typecheck
pnpm test
pnpm build
```

## License

MIT
