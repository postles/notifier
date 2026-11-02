export interface IssuedToken {
  token: string
  refreshAtMs: number
}

type MaybePromise<T> = T | Promise<T>

export type TokenSource = (nowMs: number) => MaybePromise<IssuedToken>

export class TokenCache {
  private current?: IssuedToken
  private pending?: Promise<string>
  private readonly issue: TokenSource
  private readonly now: () => number

  constructor(issue: TokenSource, now: () => number = Date.now) {
    this.issue = issue
    this.now = now
  }

  get(): string | Promise<string> {
    if (this.current && this.now() < this.current.refreshAtMs) {
      return this.current.token
    }
    this.pending ??= this.refresh().finally(() => {
      this.pending = undefined
    })
    return this.pending
  }

  invalidate(token: string): void {
    if (this.current?.token === token) this.current = undefined
  }

  private async refresh(): Promise<string> {
    this.current = await this.issue(this.now())
    return this.current.token
  }
}
