import { type Http2Response } from "./http2"
import { isPlainObject, type PlainObject } from "./objects"
import {
  type DeliveryResult,
  type PushTarget,
  type SendReason,
  type SendStatus,
} from "./types"

export type StatusByHttp = Readonly<Partial<Record<number, SendStatus>>>

export interface ResultOptions<R extends SendReason> {
  target: PushTarget
  nowMs: number
  id?: string
  reason?: R
  detail?: string
  statusByReason: Readonly<Record<R, SendStatus>>
  statusByHttp?: StatusByHttp
}

export function parseJson(body: string): PlainObject | undefined {
  if (!body) return undefined
  try {
    const parsed: unknown = JSON.parse(body)
    return isPlainObject(parsed) ? parsed : undefined
  } catch {
    return undefined
  }
}

export function header(
  response: Http2Response,
  name: string,
): string | undefined {
  const value = response.headers[name]
  return Array.isArray(value) ? value[0] : value
}

export function retryAfterSeconds(
  response: Http2Response,
  nowMs: number,
): number | undefined {
  const value = header(response, "retry-after")
  if (!value) return undefined
  if (/^\d+$/.test(value)) return Number(value)
  const date = Date.parse(value)
  if (Number.isNaN(date)) return undefined
  return Math.max(0, Math.ceil((date - nowMs) / 1000))
}

export function statusFromHttp(
  httpStatus: number,
  statusByHttp: StatusByHttp = {},
): SendStatus {
  const status = statusByHttp[httpStatus]
  if (status) return status
  if (httpStatus === 401 || httpStatus === 403) return "auth_error"
  if (httpStatus === 429 || httpStatus === 503) return "retryable"
  if (httpStatus >= 500) return "uncertain"
  return "rejected"
}

export function toSendResult<R extends SendReason>(
  response: Http2Response,
  options: ResultOptions<R>,
): DeliveryResult {
  const { target, id, reason, detail } = options
  if (response.status >= 200 && response.status < 300)
    return { status: "sent", ...(id && { id }), target }

  const status = reason
    ? options.statusByReason[reason]
    : statusFromHttp(response.status, options.statusByHttp)
  const retryAfter =
    status === "retryable"
      ? retryAfterSeconds(response, options.nowMs)
      : undefined
  return {
    status,
    ...(reason && { reason }),
    ...(retryAfter !== undefined && { retryAfterSeconds: retryAfter }),
    ...(id && { id }),
    ...(detail && { detail }),
    target,
  }
}
