import { generateKeyPairSync, type KeyObject } from "node:crypto"
import { type IncomingHttpHeaders, type OutgoingHttpHeaders } from "node:http2"
import https from "node:https"
import { type AddressInfo } from "node:net"

import {
  type FakeHttp2Server,
  selfSignedCertificate,
  startFakeHttp2Server,
} from "./http2-server"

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
  bytes: Buffer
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
      const bytes = Buffer.concat(chunks)
      const request = {
        path: String(headers[":path"]),
        headers,
        body: bytes.toString("utf8"),
        bytes,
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

export interface HttpsJsonServer {
  origin: string
  ca: string
  received: ReceivedRequest[]
  close(): Promise<void>
}

export async function serveHttpsJson(
  handle: (request: ReceivedRequest) => JsonReply | Promise<JsonReply>,
): Promise<HttpsJsonServer> {
  const { key, cert } = selfSignedCertificate()
  const received: ReceivedRequest[] = []
  const server = https.createServer({ key, cert }, (req, res) => {
    const chunks: Buffer[] = []
    req.on("data", (chunk: Buffer) => chunks.push(chunk))
    req.on("end", async () => {
      const bytes = Buffer.concat(chunks)
      const request = {
        path: req.url ?? "",
        headers: req.headers,
        body: bytes.toString("utf8"),
        bytes,
      }
      received.push(request)
      const reply = await handle(request)
      res.writeHead(reply.status, reply.headers)
      res.end(reply.body === undefined ? "" : JSON.stringify(reply.body))
    })
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const { port } = server.address() as AddressInfo
  return {
    origin: `https://127.0.0.1:${port}`,
    ca: cert,
    received,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections()
        server.close(() => resolve())
      }),
  }
}
