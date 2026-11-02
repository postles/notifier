# @postles/notifier

Typed push notifications for APNs, FCM HTTP v1, Web Push and Amazon ADM. It talks to each service directly over `node:http2` and signs tokens with `node:crypto`, so it has no runtime dependencies.

Requires Node 24 or later.

> The platform adapters are not built yet. Until they land, every target resolves as `rejected` with reason `not_configured`.

## Usage

```ts
import { apns, createPushClient, fcm, web } from "@postles/notifier"

const push = createPushClient({
  apns: { teamId, keyId, key: apnsKeyPem, topic: "com.example.app" },
  fcm: { serviceAccount: { projectId, clientEmail, privateKey } },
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
    ttl: 3600,
    apns: { interruptionLevel: "time-sensitive", mutableContent: true },
    fcm: { channelId: "orders" },
  },
)

for (const result of results) {
  if (result.status === "invalid_token") removeDevice(result.target)
  if (result.status === "retryable") requeue(result.target, result.retryAfter)
}

await push.close()
```

## API

- **Targets** are explicit, never guessed from the token: `apns(token, { pushType, topic })`, `fcm(token)`, `web(subscription)`, `adm(token)`.
- **`send(targets, message, { signal })`** resolves with one result per target, in input order. Aborting the signal rejects the call, and so does an unexpected error from a send; either way no further targets are sent.
- **`sendStream(targets, message, { concurrency, signal })`** takes any iterable or async iterable of targets and yields results as they complete. It only pulls the next target while fewer than `concurrency` (default 100) sends are in flight. `concurrency` must be a whole number of at least 1.
- **`close()`** releases connections. Clients created with identical credentials share connections, so a provider per project does not open one connection each.
- **Hooks**: `onRequest({ target, message })` runs before each send, `onResult(result)` after it. Hooks only observe: an error thrown by a hook is ignored and cannot change what is delivered or what `send` returns.

The message has shared fields (`title`, `body`, `data`, `badge`, `sound`, `threadId`, `category`, `collapseKey`, `ttl`, `priority`) and one override block per platform (`apns`, `fcm`, `web`, `adm`), each with a `raw` escape hatch for fields the library does not model. FCM only accepts string values in `data`, so the FCM adapter sends any value that is not a string as `JSON.stringify(value)`.

Each result has a `status`:

- `sent`: accepted by the push service; `id` holds its message id when it returns one.
- `invalid_token`: the device or subscription is gone; stop sending to it.
- `retryable`: a transient failure (a refused stream, a reset or failed connection, a timeout, or a service-side retry reason); `retryAfter` is set when the service gave one.
- `rejected`: the message or request was wrong, or the platform is not configured.
- `auth_error`: the credentials were refused.

For FCM, `serviceAccount` also takes the service account JSON file from the Firebase console, parsed or as a string. A malformed account throws `FcmCredentialError` when the client is created; an account Google refuses gives `auth_error` results. `fcm.delivery: "data-only"` sends no notification block and moves `title`, `body`, `badge`, `sound`, `category`, `fcm.channelId` and `fcm.tag` into `data`, for apps that draw their own notification.

`reason` is a typed union of the real APNs reasons, FCM error codes, Web Push and ADM errors, plus the transport reasons above.

## Testing your code

```ts
import { apns } from "@postles/notifier"
import { createTestClient } from "@postles/notifier/testing"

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
