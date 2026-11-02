import { createHash } from "node:crypto"

import { type Adapter } from "./adapter"
import { normalizePem } from "./jwt"
import { type Platform } from "./types"

interface PoolEntry {
  adapter: Adapter
  refs: number
}

export interface AdapterLease {
  adapter: Adapter
  release(): Promise<void>
}

const pool = new Map<string, PoolEntry>()

function credentialKey(platform: Platform, config: unknown): string {
  const hash = createHash("sha256").update(stableStringify(config))
  return `${platform}:${hash.digest("hex")}`
}

export function leaseAdapter(
  platform: Platform,
  config: unknown,
  create: () => Adapter,
): AdapterLease {
  const key = credentialKey(platform, config)
  let entry = pool.get(key)
  if (!entry) {
    entry = { adapter: create(), refs: 0 }
    pool.set(key, entry)
  }
  entry.refs++

  const leased = entry
  let released = false
  return {
    adapter: leased.adapter,
    async release() {
      if (released) return
      released = true
      leased.refs--
      if (leased.refs > 0) return
      pool.delete(key)
      await leased.adapter.close()
    },
  }
}

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`
  if (typeof value === "string" && value.includes("-----BEGIN")) {
    return JSON.stringify(normalizePem(value))
  }
  if (value === null || typeof value !== "object") return JSON.stringify(value)
  const fields = Object.entries(value)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`)
  return `{${fields.join(",")}}`
}
