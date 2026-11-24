import { parseArgs } from "node:util"

import { createPushClient, web } from "../src/index"

const { values } = parseArgs({ options: { subscription: { type: "string" } } })
if (!values.subscription) {
  throw new Error("Pass --subscription '<PushSubscription JSON>'")
}

const { VAPID_SUBJECT, VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY } = process.env
if (!VAPID_SUBJECT || !VAPID_PUBLIC_KEY || !VAPID_PRIVATE_KEY) {
  throw new Error("Set VAPID_SUBJECT, VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY")
}

const push = createPushClient({
  web: {
    vapid: {
      subject: VAPID_SUBJECT,
      publicKey: VAPID_PUBLIC_KEY,
      privateKey: VAPID_PRIVATE_KEY,
    },
  },
})
const [result] = await push.send([web(JSON.parse(values.subscription))], {
  title: "Your order shipped",
  body: "It arrives on Thursday",
  web: { url: "/orders/42" },
})
await push.close()

console.log(result)
