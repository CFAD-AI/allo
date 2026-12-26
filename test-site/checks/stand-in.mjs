// A stand-in for the broker, only for automatic tests: MQTT 3.1.1 as section 12.1 of the standard asks for it, and of
// the web interface of mqtt-broker the requests that the test site uses, as strict as there. It keeps everything in
// memory.
import net from 'node:net'
import https from 'node:https'
import { key as ownKey, cert } from './certificate.mjs'
import { TYPE, num, str, packet, packets, publish, readPublish } from './mqtt.mjs'

export const ca = cert

export async function standIn({ account = 'test-site', room = 100 } = {}) {
  const credentials = new Map(), sessions = new Map(), online = new Map(), open = new Set()
  const keys = { publish: 'mqp_test_publish', credentials: 'mqk_test_credentials' }
  const b = { credentials, sessions, online, keys, refuse: {}, silent: false, requests: [], published: [], retained: new Map(), room, late: 0, held: null, before() {} }   // before: a test may do something at a request. refuse: a status for a key, as { publish: 429 }
  const allowed = (c, topic) => c.subscribe.includes(topic)
  const fits = (pattern, topic) => pattern === topic || pattern === '#' || (pattern.endsWith('/#') && topic.startsWith(pattern.slice(0, -1)))
  const goodPattern = t => typeof t === 'string' && t.length > 0 && t.split('/').every((x, i, all) => !/[#+]/.test(x) || x === '+' || (x === '#' && i === all.length - 1))
  const list = v => Array.isArray(v) && v.every(x => typeof x === 'string'), patterns = v => list(v) && v.every(goodPattern), flag = v => typeof v === 'boolean', text = v => typeof v === 'string'
  const SPEC = { password: text, publish: patterns, subscribe: patterns, retain: patterns, client_ids: list, observer: flag }
  const FORMS = {                                                        // the fields a body may have. A wrong type is refused too: `retain: false` is not a list
    publish: { topic: text, payload: v => v === null || text(v), payload_base64: v => v === null || text(v), qos: v => [0, 1, 2].includes(v), retain: flag },
    POST: { name: text, ...SPEC }, PATCH: { ...SPEC, subscribe_add: patterns, subscribe_remove: patterns }
  }
  function send({ topic, payload = '', qos = 0, retain = false }) {
    if (retain) b.retained.set(topic, payload)
    for (const x of sessions.values()) if (x.topics.has(topic)) deliver(x, topic, payload, qos)
  }

  b.hold = () => { let go; b.held = new Promise(r => { go = r }); return () => { b.held = null; go() } }
  b.say = (m, retained = false) => { if (!retained) return send(m); for (const x of sessions.values()) if (x.topics.has(m.topic)) online.get(x.client)?.write(packet(TYPE.publish, 1, str(m.topic), Buffer.from(m.payload))) }   // a test publishes something itself

  // ---- MQTT
  function deliver(session, topic, text, qos) {
    if (!qos) return void online.get(session.client)?.write(packet(TYPE.publish, 0, str(topic), Buffer.from(text)))
    session.id = session.id % 65535 + 1
    const m = { topic, text, id: session.id }
    session.waiting.push(m)
    online.get(session.client)?.write(publish(topic, text, m.id))
  }
  const mqtt = net.createServer(socket => {
    let client = null, name = null
    open.add(socket)
    socket.on('error', () => {}).on('close', () => { open.delete(socket); if (online.get(client) === socket) online.delete(client) })
    packets(socket, (type, flags, body) => {
      if (type === TYPE.connect) {
        const f = body[7]; let at = 10
        const field = () => { const n = body.readUInt16BE(at), s = body.toString('utf8', at + 2, at + 2 + n); at += 2 + n; return s }
        const id = field(), user = f & 0x80 ? field() : '', password = f & 0x40 ? field() : ''
        const c = credentials.get(user.split('@')[0]), refuse = code => socket.end(packet(TYPE.connack, 0, Buffer.from([0, code])))
        if (!c || user !== `${c.name}@${account}` || c.password !== password) return refuse(4)
        if (!c.client_ids.includes(id)) return refuse(2)
        online.get(id)?.destroy()
        client = id; name = c.name
        const there = sessions.has(id) && !(f & 2)
        if (!there) sessions.set(id, { client: id, topics: new Set(), waiting: [], id: 0 })
        online.set(id, socket)
        socket.write(packet(TYPE.connack, 0, Buffer.from([there ? 1 : 0, 0])))
        for (const m of sessions.get(id).waiting) socket.write(publish(m.topic, m.text, m.id))
        return
      }
      const c = credentials.get(name), session = sessions.get(client)
      if (!c || !session) return socket.destroy()
      if (type === TYPE.subscribe) {
        const topic = body.toString('utf8', 4, 4 + body.readUInt16BE(2)), ok = allowed(c, topic)
        if (ok) session.topics.add(topic)
        socket.write(packet(TYPE.suback, 0, body.subarray(0, 2), Buffer.from([ok ? 1 : 0x80])))
        if (ok && b.retained.has(topic)) socket.write(packet(TYPE.publish, 1, str(topic), Buffer.from(b.retained.get(topic))))
      } else if (type === TYPE.unsubscribe) {
        session.topics.delete(body.toString('utf8', 4)); socket.write(packet(TYPE.unsuback, 0, body.subarray(0, 2)))
      } else if (type === TYPE.puback) { const id = body.readUInt16BE(0); session.waiting = session.waiting.filter(m => m.id !== id) }
      else if (type === TYPE.publish) {                                  // without the right it is acknowledged, and goes nowhere
        const m = readPublish(flags, body); if (m.qos) socket.write(packet(TYPE.puback, 0, num(m.id)))
        if (c.publish.some(p => fits(p, m.topic))) send({ topic: m.topic, payload: m.text, qos: m.qos })
      }
      else if (type === TYPE.pingreq) socket.write(packet(TYPE.pingresp, 0))
      else if (type === TYPE.disconnect) socket.end()
    })
  })
  const cutOff = name => { for (const id of credentials.get(name)?.client_ids ?? []) online.get(id)?.destroy() }
  b.change = (name, topics) => {                                         // fewer rights close the connection, and end the subscription
    const c = credentials.get(name), fewer = c.subscribe.some(t => !topics.includes(t))
    c.subscribe = [...topics]
    if (!fewer) return
    for (const id of c.client_ids) { const s = sessions.get(id); if (s) for (const t of s.topics) if (!topics.includes(t)) s.topics.delete(t) }
    cutOff(name)
  }
  b.remove = name => { cutOff(name); for (const id of credentials.get(name).client_ids) sessions.delete(id); credentials.delete(name) }

  // ---- the web interface
  const web = https.createServer({ key: ownKey, cert }, async (req, res) => {
    let s = ''; for await (const d of req) s += d
    const at = req.url.replace('/api/v1/', ''), key = req.headers.authorization?.replace('Bearer ', '')
    let body = null
    try { body = JSON.parse(s) } catch { /* none, or refused below */ }
    b.requests.push({ method: req.method, at, body, key }); b.before(req.method, at, body)
    if (b.silent) return                                                 // takes the request, and never answers
    if (b.late) await new Promise(r => setTimeout(r, b.late))
    await b.held                                                         // set by b.hold(): no answer before the test lets it go
    const answer = (status, v) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(v)) }
    const error = (status, code) => answer(status, { error: code, message: code })
    const asked = `${req.method} ${at.replace(/^credentials\/.*/, 'credentials/*')}`, publish = key === keys.publish
    if (!publish && key !== keys.credentials) return error(401, 'unauthorized')
    const no = b.refuse[publish ? 'publish' : 'credentials']; if (no) return error(no, no === 429 ? 'too_many_requests' : 'forbidden')
    if (asked === 'GET key') {                                           // a key asks about itself
      const what = publish ? { kind: 'publish-key', topics: ['allo/#'], retain: false } : { kind: 'api-key', scope: 'credentials', name_prefix: 'allo-router-', publish: [], subscribe: ['allo/#'], retain: [] }
      return answer(200, { ...what, name: publish ? 'pings' : 'credentials', expires_at_ms: Date.now() + (publish ? 40 : 20) * 86400_000 })
    }
    if (publish !== (asked === 'POST publish')) return publish ? error(401, 'unauthorized') : error(403, 'forbidden')
    if (['POST', 'PATCH'].includes(req.method)) {
      if (!/^application\/json/.test(req.headers['content-type'] ?? '')) return error(415, 'invalid')
      if (body === null || typeof body !== 'object' || Array.isArray(body)) return error(400, 'invalid')
      if (req.method === 'PATCH') for (const k in body) if (body[k] === null && FORMS.PATCH[k]) delete body[k]   // stays as it is
      const form = FORMS[publish ? 'publish' : req.method]
      if (Object.keys(body).some(k => !form[k]?.(body[k])) || body.password?.length < 12) return error(400, 'invalid')
    }
    if (publish) {
      const { topic, payload, payload_base64: coded, qos, retain } = body
      if (!topic || /[#+]/.test(topic) || (text(payload) && text(coded)) || (text(coded) && Buffer.from(coded, 'base64').toString('base64') !== coded)) return error(400, 'invalid')
      if (!topic.startsWith('allo/') || retain) return error(403, 'forbidden')
      b.published.push(body)
      send({ topic, payload: text(coded) ? Buffer.from(coded, 'base64').toString() : payload ?? '', qos }); return answer(200, {})
    }
    if (asked === 'GET usage') return answer(200, { gauges: [{ name: 'credentials', used: credentials.size, limit: b.room, level: credentials.size >= b.room ? 'full' : credentials.size >= b.room * 0.8 ? 'warn' : 'ok' }] })
    // This key is only for credentials whose names and client IDs begin with `allo-router-`, and which may only subscribe below
    // `allo/`. Any other does not exist for it.
    const mine = n => n.startsWith('allo-router-')
    const sees = c => mine(c.name) && !c.publish?.length && !c.retain?.length && (c.subscribe ?? []).every(t => t.startsWith('allo/'))
    const within = c => sees(c) && c.client_ids?.length > 0 && c.client_ids.every(i => mine(i) && !i.includes('*'))
    if (asked === 'GET credentials') return answer(200, { credentials: [...credentials.values()].filter(sees).map(({ password, ...c }) => c) })
    if (asked === 'POST credentials') {
      if (!/^[A-Za-z0-9_.-]+$/.test(body.name ?? '') || !body.password) return error(400, 'invalid')
      if (!within(body)) return error(403, 'forbidden')
      if (credentials.has(body.name)) return error(409, 'conflict')
      if (credentials.size >= b.room) return error(403, 'quota_exceeded')
      credentials.set(body.name, { publish: [], subscribe: [], retain: [], client_ids: [], ...body })
      return answer(200, { username: `${body.name}@${account}` })
    }
    if (!['PATCH credentials/*', 'DELETE credentials/*'].includes(asked)) return error(403, 'forbidden')
    const name = decodeURIComponent(at.replace('credentials/', '')), c = credentials.get(name)
    const { subscribe, subscribe_add: add, subscribe_remove: off, ...other } = body ?? {}
    if ((subscribe && (add || off)) || add?.some(t => off?.includes(t))) return error(400, 'invalid')
    if (!c || !sees(c)) return error(404, 'not_found')
    if (req.method === 'DELETE') { b.remove(name); return answer(200, {}) }
    const topics = [...new Set([...(subscribe ?? c.subscribe).filter(t => !off?.includes(t)), ...add ?? []])]
    if (!within({ ...c, ...other, subscribe: topics })) return error(403, 'forbidden')
    Object.assign(c, other); b.change(name, topics); if (other.password) cutOff(name)
    answer(200, {})
  })
  const listen = s => new Promise(r => s.listen(0, 'localhost', () => r(s.address().port)))
  const port = await listen(mqtt), webPort = await listen(web)
  b.settings = { api: `https://localhost:${webPort}`, account, host: 'localhost', port, publish_key: keys.publish, credentials_key: keys.credentials }
  b.close = () => { for (const s of open) s.destroy(); web.closeAllConnections(); mqtt.close(); web.close() }
  return b
}
