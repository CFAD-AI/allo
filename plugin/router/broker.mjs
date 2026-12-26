// One connection to a site's broker, with MQTT.js. When to connect, and what to subscribe to, is decided in sites.mjs.
import tls from 'node:tls'
import net from 'node:net'
import { isInside, isLocal, lookup } from './web.mjs'

const LIMIT = 15_000, MOST = 200_000      // for connecting and for one answer; bytes that may come without a whole message

function open(site, { host, port }, which) {   // gives a connection whose certificate is already checked
  const plain = isLocal(site) && host.toLowerCase() === 'localhost'
  return new Promise((ok, no) => {
    const s = plain ? net.connect({ host, port, lookup: lookup('loop') })
      : tls.connect({ host, port, servername: host, rejectUnauthorized: true, minVersion: 'TLSv1.2', lookup: lookup(which) })
    const timer = setTimeout(() => s.destroy(Object.assign(new Error('No answer.'), { code: 'time' })), LIMIT)
    s.once('error', no).once('close', () => { clearTimeout(timer); no(new Error('closed')) })
    s.once(plain ? 'connect' : 'secureConnect', () => { clearTimeout(timer); s.off('error', no); s.setKeepAlive(true, 60_000); ok(s) })
  })
}

// message({ topic, text, retain }) saves what came; only then the broker is told that it has arrived.
// Gives { conn }, or { code } if the broker refuses, or { why } if it cannot be reached.
export async function signIn(site, credential, message, TIME = LIMIT, inside = isInside) {   // TIME, inside: for tests
  const { MqttClient } = await import('../vendor/mqtt.mjs')
  let socket
  try { socket = await open(site, credential, isLocal(site) || await inside(site) ? 'any' : 'public') } catch (e) { return { why: e.code ?? e.message } }
  let bytes = 0, heard = 0                 // heard: when the last whole message came
  socket.prependListener('data', d => { if ((bytes += d.length) > MOST) socket.destroy() })
  const client = new MqttClient(() => socket, { clientId: credential.client_id, username: credential.username, password: credential.password,
    protocolVersion: 4, clean: false, keepalive: 60, reconnectPeriod: 0, connectTimeout: TIME, resubscribe: false })
  // A message with QoS 2 would be kept in memory until the broker releases it. Pings have QoS 1 (9.1).
  client.on('packetreceive', p => { bytes = 0; heard = performance.now(); if (p.cmd === 'publish' && p.qos === 2) socket.destroy() })
  const closed = new Promise(r => client.once('close', r))
  client.handleMessage = (p, done) => {
    let wait
    try { wait = message({ topic: String(p.topic), text: p.payload.toString('utf8'), retain: !!p.retain }) } catch { return socket.destroy() }   // it comes again
    if (wait) setTimeout(done, wait); else setImmediate(done)   // so that many messages do not keep everybody else waiting
  }
  const answer = await new Promise(r => {
    client.once('connect', () => r({}))
    client.on('error', e => r(Number.isInteger(e.code) ? { code: e.code } : { why: e.code ?? 'error' }))
    closed.then(() => r({ why: 'closed' }))
  })
  if (answer.code || answer.why) { client.end(true); socket.destroy(); return answer }
  const ask = (what, topic, more = []) => new Promise(r => {
    // The answer may come after many waiting messages, so time counts from the last message, but not for ever.
    const since = performance.now(), late = () => { const now = performance.now(), left = Math.min(heard + TIME, since + 40 * TIME) - now; if (left > 0) timer = setTimeout(late, left); else { socket.destroy(); r('closed') } }
    let timer = setTimeout(late, TIME)
    const end = x => { clearTimeout(timer); r(x) }
    closed.then(() => end('closed'))
    client[what](topic, ...more, (e, given, packet) => end(!e ? 'ok' : (e.packet ?? packet)?.granted?.[0] === 128 ? 'refused' : 'closed'))
  })
  return { conn: { closed, subscribe: t => ask('subscribe', t, [{ qos: 1 }]), unsubscribe: t => ask('unsubscribe', t), close: () => { client.end(true); socket.destroy() } } }
}
