# @postles/push

Typed push notifications for APNs, FCM HTTP v1, Web Push and Amazon ADM. It talks to each service directly over `node:http2` and signs tokens with `node:crypto`, so it has no runtime dependencies.

## Install

Requires Node 24 or later.

```sh
npm install @postles/push
```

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

## Performance

```sh
pnpm bench:compare          # every scenario, about 25 minutes
pnpm bench:compare --quick  # skips the 100,000-token runs; the Benchmark workflow runs this on every pull request
```

`pnpm bench:compare` sends the same messages through `@postles/push` and `node-pushnotifications` 6 to fake APNs and FCM servers that answer after 50 ms and allow 1,000 (APNs) and 100 (FCM) streams per connection. Every run is a fresh client process and the servers run in their own process, so CPU and memory are the client's alone. `firebase-admin` only talks to Google's hostnames, so the FCM and mixed scenarios run in a Docker container on the same Node major version that points those names at the fake servers; without Docker the command runs the APNs half and says the rest was skipped. Node's HTTP/2 server rejects the `:scheme: https:` header `firebase-admin` sends (Google accepts it), so the old library's process rewrites that one header to `https`; nothing else about it is changed.

Results on a 4-vCPU arm64 machine with Node 24 (`pnpm bench:compare`, 2026-11-25). A result is correct when it matches the server's last answer for that token, or is `retryable` when the server never received it. `@postles/push` uses `concurrency: 1000` for the one-send batches and its defaults otherwise.

| Scenario                                         | Library                  | Sends/s | p50 ms | p95 ms | p99 ms | CPU ms per 1,000 | Peak RSS MB | Event loop p99 ms | Connections | OAuth token requests | Retried requests | Results                                                                                                                   |
| ------------------------------------------------ | ------------------------ | ------: | -----: | -----: | -----: | ---------------: | ----------: | ----------------: | ----------: | -------------------: | ---------------: | ------------------------------------------------------------------------------------------------------------------------- |
| APNs: 1 push per call, 1 caller                  | node-pushnotifications 6 |      19 |   51.6 |   52.2 |   52.6 |          1,453.9 |          77 |              10.6 |           1 |                  n/a |                0 | sent 200                                                                                                                  |
| APNs: 1 push per call, 1 caller                  | @postles/push            |      19 |   51.7 |   52.4 |   53.0 |          1,573.9 |          78 |              10.6 |           1 |                  n/a |                0 | sent 200                                                                                                                  |
| APNs: 1 push per call, 50 callers                | node-pushnotifications 6 |     916 |   53.6 |   56.3 |   68.1 |            250.8 |         146 |              13.8 |           1 |                  n/a |                0 | sent 5,000                                                                                                                |
| APNs: 1 push per call, 50 callers                | @postles/push            |     911 |   53.2 |   58.4 |   83.6 |            338.3 |         150 |              16.7 |           4 |                  n/a |                0 | sent 5,000                                                                                                                |
| APNs: 10,000 tokens in one send                  | node-pushnotifications 6 |   4,971 |    n/a |    n/a |    n/a |            255.5 |         311 |             234.6 |           1 |                  n/a |                0 | error 10,000                                                                                                              |
| APNs: 10,000 tokens in one send                  | @postles/push            |   5,231 |    n/a |    n/a |    n/a |            233.0 |         258 |             206.4 |           4 |                  n/a |                0 | sent 10,000                                                                                                               |
| APNs: 100,000 tokens in one send                 | node-pushnotifications 6 |     202 |    n/a |    n/a |    n/a |          5,000.9 |       1,485 |           2,409.6 |           1 |                  n/a |                0 | error 100,000                                                                                                             |
| APNs: 100,000 tokens in one send                 | @postles/push            |   8,186 |    n/a |    n/a |    n/a |            151.5 |         490 |             133.4 |           4 |                  n/a |                0 | sent 100,000                                                                                                              |
| APNs: 20% dead tokens, 429 bursts                | node-pushnotifications 6 |   5,069 |    n/a |    n/a |    n/a |            248.5 |         312 |             227.7 |           1 |                  n/a |                0 | error 10,000; 0/10,000 correct                                                                                            |
| APNs: 20% dead tokens, 429 bursts                | @postles/push            |   4,898 |    n/a |    n/a |    n/a |            242.8 |         262 |             210.9 |           4 |                  n/a |                0 | retryable 1,000, invalid_token 1,798, sent 7,202; 10,000/10,000 correct                                                   |
| APNs: GOAWAY partway                             | node-pushnotifications 6 |   4,985 |    n/a |    n/a |    n/a |            256.2 |         312 |             231.6 |           1 |                  n/a |                0 | error 10,000; 0/10,000 correct                                                                                            |
| APNs: GOAWAY partway                             | @postles/push            |   4,390 |    n/a |    n/a |    n/a |            276.7 |         270 |             299.1 |           8 |                  n/a |                0 | sent 9,272, retryable 728; 10,000/10,000 correct                                                                          |
| APNs: Cold start (new client, first push)        | node-pushnotifications 6 |      12 |   84.4 |   84.4 |   84.4 |              n/a |          75 |              10.4 |           1 |                  n/a |                0 | sent 1                                                                                                                    |
| APNs: Cold start (new client, first push)        | @postles/push            |      12 |   83.1 |   83.1 |   83.1 |              n/a |          75 |              12.8 |           1 |                  n/a |                0 | sent 1                                                                                                                    |
| FCM: 1 push per call, 1 caller                   | node-pushnotifications 6 |      18 |   55.7 |   57.2 |   58.5 |          5,669.1 |          92 |              12.0 |         200 |                    2 |                0 | sent 200                                                                                                                  |
| FCM: 1 push per call, 1 caller                   | @postles/push            |      19 |   51.7 |   52.4 |   52.7 |          1,672.6 |          78 |              10.6 |           1 |                    1 |                0 | sent 200                                                                                                                  |
| FCM: 1 push per call, 50 callers                 | node-pushnotifications 6 |     329 |  147.0 |  197.4 |  280.1 |          3,264.2 |         180 |              52.3 |       5,000 |                    2 |                0 | sent 5,000                                                                                                                |
| FCM: 1 push per call, 50 callers                 | @postles/push            |     886 |   54.1 |   60.5 |   78.5 |            327.0 |         147 |              15.2 |           1 |                    1 |                0 | sent 5,000                                                                                                                |
| FCM: 10,000 tokens in one send                   | node-pushnotifications 6 |   3,445 |    n/a |    n/a |    n/a |            288.0 |         288 |              53.4 |          20 |                    1 |                0 | sent 10,000                                                                                                               |
| FCM: 10,000 tokens in one send                   | @postles/push            |   5,016 |    n/a |    n/a |    n/a |            219.7 |         223 |              45.7 |           4 |                    1 |                0 | sent 10,000                                                                                                               |
| FCM: 100,000 tokens in one send                  | node-pushnotifications 6 |   5,028 |    n/a |    n/a |    n/a |            237.4 |       1,603 |             184.3 |         200 |                    1 |                0 | sent 100,000                                                                                                              |
| FCM: 100,000 tokens in one send                  | @postles/push            |   6,129 |    n/a |    n/a |    n/a |            157.5 |         478 |              33.2 |           4 |                    1 |                0 | sent 100,000                                                                                                              |
| FCM: 20% dead tokens, 429 bursts                 | node-pushnotifications 6 |   3,869 |    n/a |    n/a |    n/a |            293.5 |         288 |              72.5 |          20 |                    1 |                0 | retryable 1,000, sent 7,210, invalid_token 1,790; 10,000/10,000 correct                                                   |
| FCM: 20% dead tokens, 429 bursts                 | @postles/push            |   4,672 |    n/a |    n/a |    n/a |            236.4 |         227 |              49.7 |           4 |                    1 |                0 | retryable 1,000, invalid_token 1,801, sent 7,199; 10,000/10,000 correct                                                   |
| FCM: GOAWAY partway                              | node-pushnotifications 6 |     n/a |    n/a |    n/a |    n/a |              n/a |         n/a |               n/a |          20 |                    1 |                0 | process exited with code 1: FirebaseMessagingSessionError: Error while making requests: GOAWAY - undefined, Error code: 0 |
| FCM: GOAWAY partway                              | @postles/push            |   4,856 |    n/a |    n/a |    n/a |            233.2 |         226 |              45.4 |           8 |                    1 |                0 | sent 10,000; 10,000/10,000 correct                                                                                        |
| FCM: Cold start (new client, first push)         | node-pushnotifications 6 |       5 |  211.9 |  211.9 |  211.9 |              n/a |          79 |              17.5 |           1 |                    1 |                0 | sent 1                                                                                                                    |
| FCM: Cold start (new client, first push)         | @postles/push            |       7 |  147.7 |  147.7 |  147.7 |              n/a |          75 |              13.5 |           1 |                    1 |                0 | sent 1                                                                                                                    |
| APNs + FCM: Mixed iOS and Android, 10,000 tokens | node-pushnotifications 6 |   4,696 |    n/a |    n/a |    n/a |            258.1 |         327 |             166.1 |          11 |                    1 |                0 | sent 10,000                                                                                                               |
| APNs + FCM: Mixed iOS and Android, 10,000 tokens | @postles/push            |   4,776 |    n/a |    n/a |    n/a |            243.9 |         247 |              94.8 |           8 |                    1 |                0 | sent 10,000                                                                                                               |

| Library                  | Import time ms (median of 5) | Install size MB | Packages installed |
| ------------------------ | ---------------------------: | --------------: | -----------------: |
| node-pushnotifications 6 |                        183.2 |           56.31 |                188 |
| @postles/push            |                         21.9 |            0.47 |                  1 |

What the numbers show:

- **A 10,000-token APNs batch fails with the old library** (5,000 works). It opens a stream for every token at once on one connection; the server refuses streams beyond its 1,000 limit and, after 100 refusals, closes the connection (Node's default; Apple does not document its own limit). Every push in the batch comes back as an error. At 100,000 tokens it also needs 1.5 GB and 8 minutes to fail.
- **The old library opens a new HTTP/2 connection for every FCM `send()` call**, because it builds a new Firebase app each time. With 50 callers that is 5,000 connections and a third of the throughput. It does not ask for a new OAuth token each time: Google's auth library reuses the token, so the fake server saw 2 token requests.
- **A GOAWAY from FCM crashes the old library's process**: `firebase-admin` rejects a promise nobody handles. On APNs its batch had already failed for the stream limit above.
- **Results.** `@postles/push` returned the right status for every push in the error scenarios and resent nothing. When every connection gets GOAWAY at once, pushes that were refused twice come back `retryable` rather than lost.
- **Footprint.** One package and 0.5 MB against 188 packages and 56 MB; importing it takes 22 ms against 183 ms.

The same messages produce these request differences (`.build/bench/compare.md` lists every field):

| Platform | Difference                                                                                                                                      | Verdict                                                         |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| APNs     | The old library sends no `apns-push-type` header.                                                                                               | Bug in the old library; Apple requires it.                      |
| APNs     | A background push goes out at `apns-priority: 10` with the old library, `5` with this one.                                                      | Bug in the old library; Apple requires 5 for background pushes. |
| APNs     | The old library sets `apns-expiration` to 4 weeks when no TTL is given; this one sends none.                                                    | Intended: no TTL means the platform default.                    |
| FCM      | The old library copies title and body into `android.notification`, `android.data` and an `apns` block; this one sends one `notification` block. | Intended.                                                       |
| FCM      | The old library sets `android.priority: "high"` and a 4-week `android.ttl` by default; this one leaves both to FCM.                             | Intended: FCM's defaults are the same.                          |
| FCM      | `android.priority` is `"normal"` from the old library and `"NORMAL"` from this one.                                                             | Intended: the FCM v1 API spells the enum in capitals.           |
| FCM      | The old library adds `x-goog-api-client`, `x-firebase-client` and `access_token_auth` headers.                                                  | Intended: client telemetry only.                                |

### Throughput target

```sh
pnpm bench:apns --sends 100000 --concurrency 1000 --max-connections 4
pnpm bench:fcm --sends 100000 --concurrency 1000 --max-connections 8
```

Both scripts send one batch against a server that answers after `--delay` ms (default 50) and print sends a second, latency, CPU, connections and how busy each event loop was. To profile, run `pnpm bench:build` and then `node --cpu-prof .build/bench/apns.js` with the same flags.

| Platform | `concurrency` | `maxConnections` | Sends/s | p50 ms | p99 ms | Client event loop busy |
| -------- | ------------: | ---------------: | ------: | -----: | -----: | ---------------------: |
| APNs     |           500 |                4 |   6,918 |     67 |    131 |                    85% |
| APNs     |         1,000 |                1 |   7,818 |    116 |    234 |                    91% |
| APNs     |         1,000 |                4 |   8,208 |    115 |    322 |                    97% |
| FCM      |         1,000 |                4 |   6,059 |    159 |    239 |                    80% |
| FCM      |         1,000 |                8 |   7,963 |    118 |    258 |                    97% |
| FCM      |         1,000 |               12 |   8,309 |    109 |    284 |                   100% |

The target of 10,000 sends a second in one process at 50 ms is missed by about 18% on this machine: both platforms top out near 8,200 because the client's event loop is saturated, not the network. APNs gets there on one connection with `concurrency: 1000`; FCM needs at least 8 connections, since 4 connections of 100 streams cap it near 6,000. A CPU profile of the APNs run puts 17% of the time in this library's code, 16% in `node:http2`, 12% in `AbortController`, event listeners and `async_hooks` set up per request, 9% in garbage collection and 7% in promise scheduling.

### Soak

```sh
pnpm bench:soak --minutes 300
```

The `Soak` workflow runs this on demand, or when a pull request gets the `soak` label. It measures the most the runner can send, then sends at a tenth of that for the given time against both fake servers, with a 10x burst for 30 seconds every 15 minutes. Every minute it records heap after a forced garbage collection, RSS, open file descriptors and open sessions, uploads them as the `soak` artifact, and fails if the last 30 minutes average more than 10% above the first 30 for heap, descriptors or sessions.

## Development

```sh
pnpm install
pnpm format:check && pnpm typecheck && pnpm test && pnpm build
```

### Releasing

Push a `vX.Y.Z` tag on `main` to publish that version through npm trusted publishing.
