// A small MQTT 3.1.1 client for the checks, and the packets, which the stand-in for the broker uses too.
import net from 'node:net'
import tls from 'node:tls'

export const TYPE = { connect: 1, connack: 2, publish: 3, puback: 4, subscribe: 8, suback: 9, unsubscribe: 10, unsuback: 11, pingreq: 12, pingresp: 13, disconnect: 14 }
export const str = s => { const b = Buffer.from(s); return Buffer.concat([Buffer.from([b.length >> 8, b.length & 255]), b]) }
export const num = n => Buffer.from([n >> 8, n & 255])
export function packet(type, flags, ...parts) {
  const body = Buffer.concat(parts), head = [type << 4 | flags]
  let n = body.length
  do { head.push(n % 128 | (n > 127 ? 128 : 0)); n = Math.floor(n / 128) } while (n)
  return Buffer.concat([Buffer.from(head), body])
}
export const publish = (topic, payload, id, flags = 2) => packet(TYPE.publish, flags, str(topic), num(id), Buffer.from(payload))

// Calls on(type, flags, body) for each whole packet of a connection.
export function packets(socket, on) {
  let have = Buffer.alloc(0)
  socket.on('data', d => {
    have = Buffer.concat([have, d])
    for (;;) {
      let n = 0, i = 1, shift = 1
      for (;; i++) { if (i >= have.length) return; n += (have[i] & 127) * shift; shift *= 128; if (have[i] < 128) break }
      if (have.length < i + 1 + n) return
      const type = have[0] >> 4, flags = have[0] & 15, body = have.subarray(i + 1, i + 1 + n)
      have = have.subarray(i + 1 + n); on(type, flags, body)
    }
  })
}
export function readPublish(flags, body) {
  const n = body.readUInt16BE(0), qos = flags >> 1 & 3, at = 2 + n + (qos ? 2 : 0)
  return { topic: body.toString('utf8', 2, 2 + n), id: qos ? body.readUInt16BE(2 + n) : 0, qos, retained: !!(flags & 1), text: body.toString('utf8', at) }
}

const LONGEST = 8000
export class Refusal extends Error { constructor(code) { super(`the broker refuses the sign-in with ${code}`); this.code = code } }

// credential: as section 7.2 gives it. The client keeps every message in `messages`.
export async function connect({ host, port, username, password, client_id }, { clean = false, messages = [], plain = host === 'localhost' } = {}) {
  const socket = plain ? net.connect(port, host) : tls.connect({ host, port, servername: host })
  const waiting = new Map()
  let id = 0, signIn
  const c = { messages, open: true, sessionThere: false, closed: new Promise(r => socket.on('close', () => { c.open = false; r() })) }
  packets(socket, (type, flags, body) => {
    if (type === TYPE.connack) { c.sessionThere = !!(body[0] & 1); return signIn.answer(body[1]) }
    if (type === TYPE.publish) {
      const m = readPublish(flags, body); messages.push(m)
      if (m.qos) socket.write(packet(TYPE.puback, 0, num(m.id)))
      return
    }
    if (type === TYPE.suback || type === TYPE.unsuback || type === TYPE.puback) waiting.get(body.readUInt16BE(0))?.(body.subarray(2))
  })
  await new Promise((ok, no) => {
    const timer = setTimeout(() => { socket.destroy(); no(new Error('the broker does not answer')) }, LONGEST)
    const end = f => v => { clearTimeout(timer); f(v) }
    signIn = { answer: code => code ? end(no)(new Refusal(code)) : end(ok)() }
    socket.on('error', end(no)).on('close', () => end(no)(new Error('the broker closed the connection')))
    const flags = (username !== undefined ? 0xc0 : 0) | (clean ? 2 : 0)
    socket.write(packet(TYPE.connect, 0, str('MQTT'), Buffer.from([4, flags]), num(60), str(client_id), ...(username !== undefined ? [str(username), str(password)] : [])))
  }).catch(e => { socket.destroy(); throw e })
  const alive = setInterval(() => socket.write(packet(TYPE.pingreq, 0)), 30_000)
  alive.unref(); c.closed.then(() => clearInterval(alive))
  // A PUBACK, SUBACK or UNSUBACK, or null if the connection ends first.
  const answered = make => new Promise((ok, no) => {
    const n = ++id, timer = setTimeout(() => no(new Error('the broker does not answer')), LONGEST), done = v => { clearTimeout(timer); waiting.delete(n); ok(v) }
    waiting.set(n, done); c.closed.then(() => done(null)); socket.write(make(n))
  })
  return Object.assign(c, {
    // The return code of the broker: 0 to 2, or 0x80 for "refused".
    subscribe: async topic => (await answered(n => packet(TYPE.subscribe, 2, num(n), str(topic), Buffer.from([1]))))?.[0],
    unsubscribe: topic => answered(n => packet(TYPE.unsubscribe, 2, num(n), str(topic))),
    publish: (topic, text) => answered(n => publish(topic, text, n)),
    async close() { if (c.open) { socket.end(packet(TYPE.disconnect, 0)); await c.closed } },
    drop() { socket.destroy(); return c.closed }
  })
}
