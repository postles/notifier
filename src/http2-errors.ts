import http2 from "node:http2"

import { TransportError } from "./errors"

const REFUSED_STREAM = http2.constants.NGHTTP2_REFUSED_STREAM

const CONNECTION_FAILED =
  /^(ECONNREFUSED|EHOSTUNREACH|ENETUNREACH|EAI_AGAIN|ETIMEDOUT)$/
const RESET =
  /^(ECONNRESET|EPIPE|ERR_HTTP2_(STREAM_ERROR|STREAM_CANCEL|SESSION_ERROR))$/

export function isOutOfStreams(failure: Error | undefined): boolean {
  return errorCode(failure) === "ERR_HTTP2_OUT_OF_STREAMS"
}

export function streamError(
  stream: http2.ClientHttp2Stream,
  failure: Error | undefined,
  lastStreamId: number,
): Error {
  const code = errorCode(failure)
  const aboveGoaway = (stream.id ?? Infinity) > lastStreamId
  if (
    isOutOfStreams(failure) ||
    aboveGoaway ||
    stream.rstCode === REFUSED_STREAM
  ) {
    return transportError("refused_stream", "HTTP/2 stream refused", failure)
  }
  if (failure && !CONNECTION_FAILED.test(code) && !RESET.test(code)) {
    return failure
  }
  const reason = CONNECTION_FAILED.test(code) ? "connection_failed" : "reset"
  const message = failure?.message ?? `HTTP/2 stream reset ${stream.rstCode}`
  return transportError(reason, message, failure, stream.id !== undefined)
}

export function aborted(
  reason: unknown,
  stream: http2.ClientHttp2Stream,
): unknown {
  if (!(reason instanceof TransportError) || stream.id === undefined) {
    return reason
  }
  return transportError("timeout", reason.message, reason, true)
}

export function transportError(
  reason: TransportError["reason"],
  message: string,
  cause?: unknown,
  written = false,
): TransportError {
  return new TransportError(reason, message, { cause, written })
}

export function connectionFailed(cause: Error | undefined): TransportError {
  const message = cause?.message ?? "HTTP/2 connection failed"
  return transportError("connection_failed", message, cause)
}

export function closedError(): TransportError {
  return transportError("refused_stream", "HTTP/2 client is closed")
}

function errorCode(failure: Error | undefined): string {
  return (failure as NodeJS.ErrnoException | undefined)?.code ?? ""
}
