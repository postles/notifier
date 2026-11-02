import { generateKeyPairSync, type KeyObject } from "node:crypto"
import { type IncomingHttpHeaders, type OutgoingHttpHeaders } from "node:http2"

import { type FakeHttp2Server, startFakeHttp2Server } from "./http2-server"

interface KeyPair {
  privateKey: KeyObject
  publicKey: KeyObject
}

export interface TestKey extends KeyPair {
  pem: string
  escapedPem: string
}

export interface ReceivedRequest {
  path: string
  headers: IncomingHttpHeaders
  body: string
}

export interface JsonReply {
  status: number
  body?: unknown
  headers?: OutgoingHttpHeaders
}

export interface JsonServer extends FakeHttp2Server {
  received: ReceivedRequest[]
}

function testKey({ privateKey, publicKey }: KeyPair): TestKey {
  const pem = String(privateKey.export({ type: "pkcs8", format: "pem" }))
  return { privateKey, publicKey, pem, escapedPem: pem.replace(/\n/g, "\\n") }
}

export const testKeys = {
  ec: testKey(generateKeyPairSync("ec", { namedCurve: "P-256" })),
  rsa: testKey(generateKeyPairSync("rsa", { modulusLength: 2048 })),
}

export async function serveJson(
  handle: (request: ReceivedRequest) => JsonReply | Promise<JsonReply>,
): Promise<JsonServer> {
  const received: ReceivedRequest[] = []
  const server = await startFakeHttp2Server((stream, headers) => {
    const chunks: Buffer[] = []
    stream.on("data", (chunk: Buffer) => chunks.push(chunk))
    stream.on("end", async () => {
      const request = {
        path: String(headers[":path"]),
        headers,
        body: Buffer.concat(chunks).toString("utf8"),
      }
      received.push(request)
      const reply = await handle(request)
      if (stream.destroyed) return
      stream.respond({ ":status": reply.status, ...reply.headers })
      stream.end(reply.body === undefined ? "" : JSON.stringify(reply.body))
    })
  })
  return { ...server, received }
}
