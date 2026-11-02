import { type Platform, type TransportReason } from "./types"

export class CredentialError extends Error {
  override readonly name = "CredentialError"
  readonly platform: Platform
  readonly field: string

  constructor(
    platform: Platform,
    field: string,
    problem: string,
    options?: ErrorOptions,
  ) {
    super(`Invalid ${platform} ${field}: ${problem}`, options)
    this.platform = platform
    this.field = field
  }
}

export class PayloadTooLargeError extends Error {
  override readonly name = "PayloadTooLargeError"
  readonly size: number
  readonly limit: number

  constructor(size: number, limit: number) {
    super(`Payload is ${size} bytes, over the ${limit} byte limit`)
    this.size = size
    this.limit = limit
  }
}

export class TransportError extends Error {
  override readonly name = "TransportError"
  readonly reason?: TransportReason
  /** Whether the request was handed to the socket, so the service may have acted on it. */
  readonly written: boolean
  readonly retryAfterSeconds?: number

  constructor(
    reason: TransportReason | undefined,
    message: string,
    options: ErrorOptions & { written: boolean; retryAfterSeconds?: number },
  ) {
    super(message, options)
    this.reason = reason
    this.written = options.written
    this.retryAfterSeconds = options.retryAfterSeconds
  }
}
