import {
  createCipheriv,
  createECDH,
  type ECDH,
  hkdfSync,
  randomBytes,
} from "node:crypto"

export const RECORD_SIZE = 4096
const SALT_LENGTH = 16
const PUBLIC_KEY_LENGTH = 65
const TAG_LENGTH = 16
const HEADER_LENGTH = SALT_LENGTH + 4 + 1 + PUBLIC_KEY_LENGTH
const LAST_RECORD = 0x02

export interface SubscriberKeys {
  p256dh: Buffer
  auth: Buffer
}

export interface EncryptOptions {
  salt?: Buffer
  privateKey?: Buffer
}

export function encryptedLength(plaintextLength: number): number {
  return HEADER_LENGTH + plaintextLength + 1 + TAG_LENGTH
}

// https://www.rfc-editor.org/rfc/rfc8291#section-3.4 and https://www.rfc-editor.org/rfc/rfc8188#section-2
export function encrypt(
  plaintext: Uint8Array,
  subscriber: SubscriberKeys,
  { salt = randomBytes(SALT_LENGTH), privateKey }: EncryptOptions = {},
): Buffer {
  const sender = senderKey(privateKey)
  const senderPublic = sender.getPublicKey()
  const secret = sender.computeSecret(subscriber.p256dh)

  const keyInfo = Buffer.concat([
    Buffer.from("WebPush: info\0"),
    subscriber.p256dh,
    senderPublic,
  ])
  const ikm = derive(secret, subscriber.auth, keyInfo, 32)
  const cek = derive(
    ikm,
    salt,
    Buffer.from("Content-Encoding: aes128gcm\0"),
    16,
  )
  const nonce = derive(ikm, salt, Buffer.from("Content-Encoding: nonce\0"), 12)

  const header = Buffer.alloc(HEADER_LENGTH)
  salt.copy(header, 0)
  header.writeUInt32BE(RECORD_SIZE, SALT_LENGTH)
  header.writeUInt8(PUBLIC_KEY_LENGTH, SALT_LENGTH + 4)
  senderPublic.copy(header, SALT_LENGTH + 5)

  const record = Buffer.alloc(plaintext.length + 1, LAST_RECORD)
  record.set(plaintext)

  const cipher = createCipheriv("aes-128-gcm", cek, nonce)
  return Buffer.concat([
    header,
    cipher.update(record),
    cipher.final(),
    cipher.getAuthTag(),
  ])
}

function senderKey(privateKey: Buffer | undefined): ECDH {
  const ecdh = createECDH("prime256v1")
  if (privateKey) ecdh.setPrivateKey(privateKey)
  else ecdh.generateKeys()
  return ecdh
}

function derive(
  ikm: Buffer,
  salt: Buffer,
  info: Buffer,
  length: number,
): Buffer {
  return Buffer.from(hkdfSync("sha256", ikm, salt, info, length))
}
