import { type TransportReason } from "./types"

/** A failure to reach the push service; the client reports it as `retryable`. */
export class TransportError extends Error {
  override readonly name = "TransportError"
  readonly reason: TransportReason

  constructor(
    reason: TransportReason,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options)
    this.reason = reason
  }
}
