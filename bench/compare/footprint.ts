import { execFileSync } from "node:child_process"
import {
  existsSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
} from "node:fs"
import { basename, dirname, join, resolve } from "node:path"
import { pathToFileURL } from "node:url"

import { type Library } from "./scenarios"

export interface Footprint {
  library: Library
  importMs: number
  installBytes: number
  packages: number
}

const IMPORTS = 5

export async function footprint(): Promise<Footprint[]> {
  const pack = JSON.parse(
    execFileSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], {
      encoding: "utf8",
    }),
  ) as Array<{ unpackedSize: number }>
  const legacy = dependencyClosure(packageDir("node-pushnotifications")!)
  return [
    {
      library: "legacy",
      importMs: importTime("node-pushnotifications"),
      installBytes: legacy.bytes,
      packages: legacy.packages,
    },
    {
      library: "postles",
      importMs: importTime(pathToFileURL(resolve("dist/index.js")).href),
      installBytes: pack[0]!.unpackedSize,
      packages: 1,
    },
  ]
}

function importTime(specifier: string): number {
  const script = `const t = performance.now(); await import(${JSON.stringify(specifier)}); console.log(performance.now() - t)`
  const times = Array.from({ length: IMPORTS }, () =>
    Number(
      execFileSync(process.execPath, ["--input-type=module", "-e", script], {
        encoding: "utf8",
      }),
    ),
  ).sort((a, b) => a - b)
  return times[Math.floor(IMPORTS / 2)]!
}

/** Finds an installed package the way Node does, without going through its `exports`. */
function packageDir(name: string, from = process.cwd()): string | undefined {
  for (let dir = from; ; dir = dirname(dir)) {
    const modules =
      basename(dir) === "node_modules" ? dir : join(dir, "node_modules")
    const candidate = join(modules, name)
    if (existsSync(join(candidate, "package.json")))
      return realpathSync(candidate)
    if (dirname(dir) === dir) return undefined
  }
}

function dependencyClosure(root: string) {
  const seen = new Set<string>()
  const queue = [root]
  let bytes = 0
  while (queue.length > 0) {
    const dir = queue.pop()!
    if (seen.has(dir)) continue
    seen.add(dir)
    bytes += directoryBytes(dir)
    const manifest = JSON.parse(
      readFileSync(join(dir, "package.json"), "utf8"),
    ) as {
      dependencies?: Record<string, string>
      optionalDependencies?: Record<string, string>
    }
    const names = Object.keys({
      ...manifest.dependencies,
      ...manifest.optionalDependencies,
    })
    for (const name of names) {
      const found = packageDir(name, dir)
      if (found) queue.push(found)
    }
  }
  return { bytes, packages: seen.size }
}

function directoryBytes(dir: string): number {
  let total = 0
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules") continue
    const path = join(dir, entry.name)
    if (entry.isDirectory()) total += directoryBytes(path)
    else if (entry.isFile()) total += statSync(path).size
  }
  return total
}
