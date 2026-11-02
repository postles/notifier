import { readFileSync } from "node:fs"
import { parseArgs } from "node:util"

import { apns, createPushClient } from "../src/index"

const { values } = parseArgs({ options: { token: { type: "string" } } })
if (!values.token) throw new Error("Pass --token <device token>")

const env = (name: string): string => {
  const value = process.env[name]
  if (!value) throw new Error(`Set ${name}`)
  return value
}

const push = createPushClient({
  apns: {
    teamId: env("APNS_TEAM_ID"),
    keyId: env("APNS_KEY_ID"),
    key: readFileSync(env("APNS_KEY_FILE"), "utf8"),
    topic: env("APNS_TOPIC"),
    production: false,
  },
})
const [result] = await push.send([apns(values.token)], {
  title: "Your order shipped",
  body: "It arrives on Thursday",
})
await push.close()

console.log(result)
if (result?.status !== "sent") process.exitCode = 1
