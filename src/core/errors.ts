import type { Platform, Target } from "./targets"

export class PushConfigError extends Error {
  override readonly name = "PushConfigError"

  constructor(
    readonly platform: Platform,
    message = `No ${platform} config was given to createPushClient`,
  ) {
    super(message)
  }
}

export class PayloadTooLargeError extends Error {
  override readonly name = "PayloadTooLargeError"

  constructor(
    readonly target: Target,
    readonly size: number,
    readonly limit: number,
  ) {
    super(
      `${target.platform} payload is ${size} bytes, over the ${limit} byte limit`,
    )
  }
}
