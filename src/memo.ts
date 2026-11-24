export class MessageCache<T> {
  private readonly entries = new WeakMap<object, Map<string, T>>()

  get(
    message: object,
    key: string,
    build: () => T,
    isFresh: (entry: T) => boolean = () => true,
  ): T {
    let byKey = this.entries.get(message)
    if (!byKey) this.entries.set(message, (byKey = new Map()))
    const cached = byKey.get(key)
    if (cached !== undefined && isFresh(cached)) return cached
    const entry = build()
    byKey.set(key, entry)
    return entry
  }
}
