import { readFileSync } from "node:fs"
import { parseArgs } from "node:util"

import { createPushClient, fcm } from "../src/index"

const { values } = parseArgs({
  options: {
    token: { type: "string" },
    credentials: {
      type: "string",
      default: process.env.GOOGLE_APPLICATION_CREDENTIALS,
    },
  },
})
if (!values.token || !values.credentials) {
  console.error(
    "Usage: pnpm example:fcm --token <device token> [--credentials <service-account.json>]",
  )
  process.exit(1)
}

const push = createPushClient({
  fcm: { serviceAccount: readFileSync(values.credentials, "utf8") },
})
const [result] = await push.send([fcm(values.token)], {
  title: "Your order shipped",
  body: "It arrives on Thursday",
  data: { url: "/orders/42" },
})
console.log(result)
await push.close()
