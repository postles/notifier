import { describe, expect, it } from "vitest"

import { type Adapter } from "./adapter"
import { leaseAdapter } from "./pool"

describe("leaseAdapter", () => {
  it("shares one adapter per credentials and closes it after the last release", async () => {
    let created = 0
    let closed = 0
    const create = (): Adapter => {
      created++
      return {
        async send(target) {
          return { status: "sent", target }
        },
        async close() {
          closed++
        },
      }
    }
    const pem = "-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----"
    const escaped = pem.replace(/\n/g, "\\n")

    const first = leaseAdapter(
      "fcm",
      { projectId: "p", privateKey: pem },
      create,
    )
    const second = leaseAdapter(
      "fcm",
      { privateKey: escaped, projectId: "p" },
      create,
    )
    await first.release()
    const closedAfterFirst = closed
    await second.release()

    expect(second.adapter).toBe(first.adapter)
    expect(created).toBe(1)
    expect(closedAfterFirst).toBe(0)
    expect(closed).toBe(1)
  })
})
