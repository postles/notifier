import { type TransportReason } from "./types"

/** A failure to reach the push service; the client reports it as `retryable`. */
export class TransportError extends Error {
  override readonly name = "TransportError"
  readonly reason: TransportReason
  /** Whether the request was handed to the socket, so the service may have acted on it. */
  readonly written: boolean

  constructor(
    reason: TransportReason,
    message: string,
    options: ErrorOptions & { written: boolean },
  ) {
    super(message, options)
    this.reason = reason
    this.written = options.written
  }
}
