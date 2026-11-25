import http2 from "node:http2"

/** firebase-admin sends `:scheme: https:`; Google accepts it, Node's HTTP/2 server rejects the stream. */
export function acceptSchemeWithColon(): void {
  const connect = http2.connect
  const patched = (...args: Parameters<typeof connect>) => {
    const session = connect(...args)
    const request = session.request.bind(session)
    session.request = (headers?: http2.OutgoingHttpHeaders, options?) => {
      const scheme = headers?.[":scheme"]
      if (typeof scheme === "string" && scheme.endsWith(":")) {
        headers = { ...headers, ":scheme": scheme.slice(0, -1) }
      }
      return request(headers, options)
    }
    return session
  }
  http2.connect = patched as typeof connect
}
