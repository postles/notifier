import { readFileSync } from "node:fs"
import { parseArgs } from "node:util"

import { createPushClient, fcm } from "../src/index"

const { values } = parseArgs({ options: { token: { type: "string" } } })
if (!values.token) throw new Error("Pass --token <device token>")

const file = process.env.FCM_SERVICE_ACCOUNT_FILE
if (!file) throw new Error("Set FCM_SERVICE_ACCOUNT_FILE")
const { project_id, client_email, private_key } = JSON.parse(
  readFileSync(file, "utf8"),
)

const push = createPushClient({
  fcm: {
    projectId: project_id,
    clientEmail: client_email,
    privateKey: private_key,
  },
})
const [result] = await push.send([fcm(values.token)], {
  title: "Your order shipped",
  body: "It arrives on Thursday",
  data: { url: "/orders/42" },
})
await push.close()

console.log(result)
