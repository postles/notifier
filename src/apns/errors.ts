/** The APNs signing credentials are malformed; `field` names the one to fix. */
export class ApnsCredentialError extends Error {
  override readonly name = "ApnsCredentialError"
  readonly field: "key" | "keyId" | "teamId"

  constructor(
    field: ApnsCredentialError["field"],
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options)
    this.field = field
  }
}

/** The encoded payload is over the size APNs accepts for its push type. */
export class PayloadTooLargeError extends Error {
  override readonly name = "PayloadTooLargeError"
  readonly size: number
  readonly limit: number

  constructor(size: number, limit: number) {
    super(`APNs payload is ${size} bytes, over the ${limit} byte limit`)
    this.size = size
    this.limit = limit
  }
}
