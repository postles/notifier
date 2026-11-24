import { CredentialError, TransportError } from "./errors"
import { type Http2Response } from "./http2"
import { parseJson, retryAfterSeconds } from "./response"
import { type IssuedToken, type TokenCache } from "./tokens"

const DEFAULT_ACCESS_TOKEN_LIFETIME_SECONDS = 3600
const REFRESH_BEFORE_SECONDS = 300

export function readAccessToken(
  response: Http2Response,
  issuedAtMs: number,
  refused: () => CredentialError,
): IssuedToken {
  const body = parseJson(response.body)
  if (response.status === 200 && typeof body?.access_token === "string") {
    const lifetime =
      typeof body.expires_in === "number"
        ? body.expires_in
        : DEFAULT_ACCESS_TOKEN_LIFETIME_SECONDS
    const refreshBefore = Math.min(REFRESH_BEFORE_SECONDS, lifetime / 2)
    const issuedAt = Math.floor(issuedAtMs / 1000)
    return {
      token: body.access_token,
      refreshAtMs: (issuedAt + lifetime - refreshBefore) * 1000,
    }
  }
  if (response.status === 429 || response.status >= 500) {
    throw new TransportError(
      undefined,
      `OAuth token endpoint answered ${response.status}`,
      {
        written: false,
        retryAfterSeconds: retryAfterSeconds(response, issuedAtMs),
      },
    )
  }
  throw refused()
}

/** The current access token, or undefined when the credentials were refused. */
export async function bearerToken(
  tokens: TokenCache,
): Promise<string | undefined> {
  try {
    return await tokens.get()
  } catch (error) {
    if (error instanceof CredentialError) return undefined
    if (!(error instanceof TransportError)) throw error
    const { reason, message, retryAfterSeconds } = error
    const options = { cause: error, written: false, retryAfterSeconds }
    throw new TransportError(reason, message, options)
  }
}
