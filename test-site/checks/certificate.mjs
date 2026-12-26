// The key and certificate for "localhost" with which the tests use https. Made anew by each program that needs them, and
// kept only in its memory, so that no key lies in the project. Node.js itself cannot make certificates, so this writes one
// (X.509, RFC 5280), signed by itself.
import { generateKeyPairSync, randomBytes, sign } from 'node:crypto'

const der = (type, ...parts) => {                                        // one element: type, length, content
  const body = Buffer.concat(parts.map(p => Buffer.from(p))), n = body.length
  return Buffer.concat([Buffer.from(n < 128 ? [type, n] : n < 256 ? [type, 0x81, n] : [type, 0x82, n >> 8, n & 255]), body])
}
const list = (...parts) => der(0x30, ...parts), id = (...bytes) => der(6, bytes)
const DAY = 86400_000, date = ms => der(0x17, new Date(ms).toISOString().slice(2, 19).replace(/[-:T]/g, '') + 'Z')

const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
const method = list(id(0x2a, 0x86, 0x48, 0xce, 0x3d, 4, 3, 2))           // ECDSA with SHA-256
const name = list(der(0x31, list(id(0x55, 4, 3), der(12, 'localhost'))))
const content = list(
  der(0xa0, der(2, [2])), der(2, [1], randomBytes(8)), method, name,     // version 3, serial number, issuer
  list(date(Date.now() - DAY), date(Date.now() + 7 * DAY)), name, publicKey.export({ type: 'spki', format: 'der' }),
  der(0xa3, list(
    list(id(0x55, 0x1d, 0x11), der(4, list(der(0x82, 'localhost')))),    // the host name it is for
    list(id(0x55, 0x1d, 0x13), der(4, list(der(1, [255]))))              // it is its own authority
  ))
)
const bytes = list(content, method, der(3, [0], sign('sha256', content, privateKey)))

export const key = privateKey.export({ type: 'pkcs8', format: 'pem' })
export const cert = `-----BEGIN CERTIFICATE-----\n${bytes.toString('base64').match(/.{1,64}/g).join('\n')}\n-----END CERTIFICATE-----\n`
