export type PlainObject = Record<string, unknown>

export function isPlainObject(value: unknown): value is PlainObject {
  return (
    typeof value === "object" &&
    value !== null &&
    Object.getPrototypeOf(value) === Object.prototype
  )
}

export function deepMerge(base: PlainObject, extra: PlainObject): PlainObject {
  const merged = { ...base }
  for (const [key, value] of Object.entries(extra)) {
    const current = merged[key]
    merged[key] =
      isPlainObject(current) && isPlainObject(value)
        ? deepMerge(current, value)
        : value
  }
  return merged
}

export function compact(fields: PlainObject): PlainObject | undefined {
  let defined: PlainObject | undefined
  for (const key in fields) {
    const value = fields[key]
    if (value !== undefined) (defined ??= {})[key] = value
  }
  return defined
}

export function stringifyValues(
  data: Record<string, unknown>,
): Record<string, string> {
  const strings: Record<string, string> = {}
  for (const [key, value] of Object.entries(data)) {
    if (value === undefined || value === null) continue
    strings[key] = typeof value === "string" ? value : JSON.stringify(value)
  }
  return strings
}
