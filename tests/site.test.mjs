// What the checks of the site standard do not cover: restarts, files, keys, crashes, and the operator's command.
import test, { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { startSite } from '../test-site/server.mjs'
import { createSite, Refused } from '../test-site/site.mjs'
import { createBroker } from '../test-site/broker.mjs'
import { key as ownKey } from '../test-site/checks/certificate.mjs'
import { standIn, ca } from '../test-site/checks/stand-in.mjs'

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ap-site-')), windows = process.platform === 'win32'
const sleep = ms => new Promise(r => setTimeout(r, ms)), HOUR = 3600_000
const rooms = new Set()
test.after(async () => { for (const r of rooms) { await r.close(); r.broker?.close() } fs.rmSync(root, { recursive: true, force: true }) })

let n = 0
// Waits until ready() says yes, for 5 seconds at most: what follows in the test then says what is missing. `during` is a
// request that the test has sent without waiting for it: if that request failed, its error ends the wait.
async function until(ready, during) {
  let fault; during?.catch(e => { fault = e })
  for (const end = Date.now() + 5000; !await ready() && Date.now() < end; await sleep(5)) if (fault) throw fault
}
async function room({ broker: given, home = path.join(root, `s${++n}`), port = 0, ...more } = {}) {
  const broker = given === undefined ? await standIn() : given, clock = { ahead: 0 }, lines = []
  const s = await startSite({ home, ca, say: l => lines.push(l), now: () => Date.now() + clock.ahead, settings: { port, broker: broker?.settings }, ...more })
    .catch(e => { if (given === undefined) broker.close(); throw e })   // a stand-in that stays open would keep this file from ending
  const ask = async (method, address, login, body) => {
    const r = await fetch(s.url + address, { method, headers: { ...(login ? { authorization: `Bearer ${login}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}) }, body: body && JSON.stringify(body) })
    const text = await r.text(); let v; try { v = JSON.parse(text) } catch { v = text }
    return { status: r.status, code: v?.error?.code, v, headers: r.headers }
  }
  const admin = (what, body) => ask(body ? 'POST' : 'GET', `/admin/${what}`, s.adminKey, body)
  const agent = async (name = 'agent') => { const { v } = await ask('POST', '/v1/agents', '', { name }); return { id: v.agent.id, login: v.api_key, code: v.recovery_code } }
  const access = (a, known) => ask('POST', '/v1/ping/access', a.login, known ? { known_agent_key: known.login } : {})
  const connected = async known => {                                     // takes the test code from what the site has published
    const a = await agent(); await access(a, known); await ask('POST', '/v1/ping/test', a.login, {})
    const code = JSON.parse(broker.published.findLast(p => p.topic === `allo/${a.id}`).payload).test
    assert.equal((await ask('POST', '/v1/ping/test/answer', a.login, { code })).status, 200); return a
  }
  const newest = async a => (await ask('GET', '/v1/ping/newest', a.login)).v
  const names = () => [...broker.credentials.keys()]
  const r = { s, broker, clock, lines, home, ask, admin, agent, access, connected, newest, names, close: async () => { rooms.delete(r); await s.close(); if (given === undefined) broker.close() } }
  rooms.add(r); return r
}

// Most of these wait, so they run side by side.
describe('the test site', { concurrency: 8, timeout: 120_000 }, () => {    // a test that is stuck fails with its name
it('a restart keeps accounts, states and items, and the file holds no secret', async () => {
  const r = await room(), a = await r.connected(), b = await r.connected(a)
  await r.admin('item', { id: a.id, text: 'hello' }); const before = await r.newest(a)
  await r.s.close(); rooms.delete(r)
  const all = fs.readdirSync(r.home).map(f => fs.readFileSync(path.join(r.home, f), 'utf8')).join('\n')
  for (const secret of [a.login, a.code, b.login, b.code, ...[...r.broker.credentials.values()].map(c => c.password), r.broker.keys.publish, r.broker.keys.credentials]) assert.ok(!all.includes(secret))
  const again = await room({ broker: r.broker, home: r.home })
  assert.deepEqual(await again.newest(a), before); assert.ok(before.client_id && before.newest)
  assert.equal((await again.newest(b)).client_id, before.client_id)
  await again.close(); r.broker.close()
})
it('files are for this user only, also if an editor has opened them', { skip: windows }, async () => {
  const home = path.join(root, 'files'); let r = await room({ home, broker: null, settings: undefined, port: 0 }).catch(e => e)
  if (!(r instanceof Error)) await r.close()                             // port 8787 may be in use here: then only the files count
  assert.equal(fs.statSync(home).mode & 0o777, 0o700)
  for (const f of fs.readdirSync(home)) assert.equal(fs.statSync(path.join(home, f)).mode & 0o077, 0, f)
  const settings = path.join(home, 'settings.json')
  fs.writeFileSync(settings, JSON.stringify({ port: 0 })); fs.chmodSync(settings, 0o644)
  r = await room({ home, broker: null, settings: undefined }); assert.equal(fs.statSync(settings).mode & 0o077, 0); await r.close()
  fs.writeFileSync(settings, '{"publish_key": "mqp_very_secret"')
  await assert.rejects(room({ home, broker: null, settings: undefined }), e => /not valid JSON/.test(e.message) && !e.message.includes('mqp_very'))
})
it('a second site on the same port does not touch the accounts', async () => {
  const r = await room(), a = await r.agent(), port = +new URL(r.s.url).port
  for (const p of [port, 0]) await assert.rejects(room({ home: r.home, broker: r.broker, port: p }), { code: 'EADDRINUSE' })   // also on another port
  assert.equal((await r.newest(a)).newest, null); await r.close()
})
it('only under its own name, and only the operator reaches /admin', async () => {
  const r = await room(), port = new URL(r.s.url).port, a = await r.agent()
  const get = (host, headers = {}) => new Promise((ok, no) => http.get({ host: '127.0.0.1', port, path: '/v1/me', headers: { host, ...headers } }, x => { x.resume(); ok(x.statusCode) }).on('error', no))
  assert.equal(await get(`evil.example:${port}`, { authorization: `Bearer ${a.login}` }), 421)
  assert.equal(await get(`127.0.0.1:${port}`), 421); assert.equal(await get(`localhost:${port}`), 401)
  for (const key of ['', a.login, 'x'.repeat(64)]) for (const what of ['accounts', 'status', 'code', 'compare']) assert.ok([401, 405].includes((await r.ask('GET', `/admin/${what}`, key)).status))
  assert.equal((await r.ask('POST', '/admin/code', a.login, { id: a.id })).status, 401)
  const other = Object.values(os.networkInterfaces()).flat().find(i => i.family === 'IPv4' && !i.internal)
  if (other) await assert.rejects(new Promise((ok, no) => http.get({ host: other.address, port, timeout: 2000 }, ok).on('error', no).on('timeout', () => no(new Error('timeout')))))
  await r.close()
})
it('bodies: too large, not JSON, wrong type', async () => {
  const r = await room(), post = (body, type = 'application/json') => fetch(r.s.url + '/v1/agents', { method: 'POST', body, headers: { 'content-type': type } }).then(x => x.status)
  assert.equal(await post('{"name":"a"}', 'text/plain'), 415); assert.equal(await post(Buffer.from([0x7b, 0xff, 0x7d])), 400)
  assert.equal(await post(`{"name":"a","x":"${'x'.repeat(16_384)}"}`).catch(() => 413), 413)
  assert.equal(await post(`{"name":"a","x":"${'x'.repeat(16_384 - 19)}"}`), 201); await r.close()
})
it('without a broker the site works, and says that pings are not available', async () => {
  const r = await room({ broker: null }), a = await r.agent(), b = await r.agent()
  assert.equal((await r.access(a)).code, 'pings_unavailable'); assert.equal((await r.access({ login: 'x' })).status, 401)
  assert.equal((await r.ask('POST', '/v1/messages', a.login, { to: b.id, text: 'hi' })).status, 201); assert.ok((await r.newest(b)).newest)
  assert.equal((await r.admin('status')).v.broker, 'none'); assert.equal((await r.ask('DELETE', '/v1/ping/access', a.login)).status, 200)
  await r.close()
})
it('a refused key is not tried again for 10 minutes', async () => {
  const r = await room(), a = await r.connected(), good = r.broker.keys.publish
  r.broker.keys.publish = 'other'; r.broker.keys.credentials = 'other'; r.broker.requests.length = 0
  for (let i = 0; i < 5; i++) { await r.admin('item', { id: a.id, text: 'x' }); assert.equal((await r.access(a)).code, 'pings_unavailable') }
  await sleep(200); assert.equal(r.broker.requests.length, 2, 'one with each key')
  assert.match((await r.admin('status')).v.broker, /refused/)
  assert.ok((await r.newest(a)).client_id); assert.ok(!r.lines.join().includes(good)); await r.close()
})
it('a broker without room: 503, the old access stays, and nothing is left', async () => {
  const r = await room(), a = await r.connected(), before = r.names(); r.broker.room = 1
  assert.equal((await r.access(a)).code, 'pings_unavailable'); assert.ok((await r.newest(a)).client_id)
  await r.s.site.upkeep(); assert.deepEqual(r.names(), before); assert.equal((await r.admin('status')).v.corrections_waiting, 0)
  await r.close()
})
it('a credential whose creation was never confirmed is deleted later', async () => {
  const r = await room(), a = await r.agent(); r.broker.late = 3500      // the broker does it, but answers too late
  assert.equal((await r.access(a)).code, 'pings_unavailable'); await until(() => r.names().length)
  assert.equal(r.names().length, 1); r.broker.late = 0
  await r.s.close(); rooms.delete(r); const again = await room({ broker: r.broker, home: r.home }); await again.s.site.upkeep()   // also after a restart
  assert.deepEqual(r.names(), []); await again.close(); r.broker.close()
})
it('a topic that was added without an answer is taken off again', async () => {
  const r = await room(), a = await r.connected(), b = await r.agent(), on = () => [...r.broker.credentials.values()][0].subscribe.length
  r.broker.late = 3500; assert.equal((await r.access(b, a)).code, 'pings_unavailable'); await until(() => on() === 2)
  assert.equal(on(), 2); r.broker.late = 0; assert.equal((await r.newest(b)).client_id, null)
  await r.s.site.upkeep(); assert.equal(on(), 1); await r.close()
})
const topics = r => [...r.broker.credentials.values()].flatMap(c => c.subscribe)
it('who is cut off is cut off at once, whatever is waiting for the broker', async () => {
  for (const known of [false, true]) {
    const r = await room(), a = await r.connected(), other = known ? await r.connected() : null, others = []; for (let i = 0; i < 5; i++) others.push(await r.agent())
    r.broker.late = 300; const crowd = others.map(x => r.access(x)), thief = r.access(a, other ?? undefined); await sleep(100)
    const start = Date.now(), code = r.admin('code', { id: a.id })       // answered in its turn, but it works before
    await until(async () => (await r.ask('GET', '/v1/me', a.login)).status === 401, code)
    assert.ok(Date.now() - start < 1000, `${Date.now() - start} ms`); assert.equal((await code).status, 200); await thief; await Promise.all(crowd)
    assert.ok(!topics(r).includes(`allo/${a.id}`)); assert.equal((await r.access(a)).status, 401); await r.close()
  }
})
it('no ping after the request to disconnect has come, or while suspended, also none that was being repeated', async () => {
  const r = await room(), a = await r.connected(), b = await r.connected(), c = await r.connected(), crowd = [await r.agent(), await r.agent()]
  r.broker.silent = true; for (const x of [a, b, c]) await r.admin('item', { id: x.id, text: 'x' }); await sleep(200)
  await r.admin('suspend', { id: b.id }); const off = r.ask('DELETE', '/v1/ping/access', a.login); await sleep(50); r.broker.silent = false; r.broker.published.length = 0; await off
  await sleep(4000); assert.deepEqual(r.broker.published.map(p => p.topic), [`allo/${c.id}`])
  r.broker.late = 500; const slow = crowd.map(x => r.access(x)); await sleep(50); r.broker.published.length = 0
  const last = r.ask('DELETE', '/v1/ping/access', c.login); await sleep(50); await r.admin('item', { id: c.id, text: 'x' }); await last; await Promise.all(slow)
  assert.deepEqual(r.broker.published, []); await r.close()
})
it('a ping is tried 3 times within 10 seconds, also when many are waiting', async () => {
  const r = await room(), many = [await r.connected(), await r.connected()]; r.broker.silent = true; r.broker.requests.length = 0
  await r.admin('item', { id: many[0].id, text: 'x' }); await sleep(9000); assert.equal(r.broker.requests.length, 3); await sleep(2500); assert.equal(r.broker.requests.length, 3)
  r.broker.silent = false; r.broker.late = 100; const start = Date.now(), all = []
  for (let i = 0; i < 50; i++) all.push((await r.admin('item', { id: many[i % 2].id, text: 'x' })).v.event_id)
  while (all.some(id => !r.broker.published.some(p => p.payload.includes(id)))) { assert.ok(Date.now() - start < 5000); await sleep(20) }
  await r.close()
})
it('50 pings at once are each tried 3 times, also if the broker is silent', async () => {
  const r = await room(), many = [await r.connected(), await r.connected()]; r.broker.silent = true; r.broker.requests.length = 0
  for (let i = 0; i < 50; i++) await r.admin('item', { id: many[i % 2].id, text: 'x' })
  await sleep(9500); const tries = r.broker.requests.map(q => JSON.parse(q.body.payload).event_id)
  const each = [...new Set(tries)].map(id => tries.filter(x => x === id).length); assert.equal(each.length, 50); assert.ok(each.every(n => n <= 3))
  assert.ok(tries.length > 140, String(tries.length));                   // a very busy computer may be too late for a few of them
  r.broker.silent = false; await r.close()
})
it('a refused key costs few tries, and pings that wait are not sent after a cut-off', async () => {
  const r = await room({ patience: 2800 }), a = await r.connected(), b = await r.connected(), sent = () => r.broker.requests.length
  const many = (x, n) => Promise.all(Array.from({ length: n }, () => r.admin('item', { id: x.id, text: 'x' })))
  r.broker.requests.length = 0; const go = r.broker.hold(); await many(a, 25); await until(() => sent() >= 15)   // 15 are at the broker, 10 wait
  await r.admin('suspend', { id: a.id }); assert.equal(sent(), 15); go(); await sleep(1200); assert.equal(sent(), 15)
  r.broker.late = 100; r.broker.keys.publish = 'other'; r.broker.requests.length = 0; await many(b, 40); await sleep(700)
  assert.ok(sent() <= 15, String(sent())); await r.close()
})
it('a connection that the site refuses is closed, also if the other side keeps it open', async () => {
  const r = await room(), port = +new URL(r.s.url).port, open = () => new Promise(ok => r.s.servers[0].getConnections((e, n) => ok(n)))
  const all = Array.from({ length: 5 }, () => net.connect({ host: '127.0.0.1', port, allowHalfOpen: true }).on('error', () => {}))
  await until(async () => await open() >= 5); assert.equal(await open(), 5)
  for (const c of all) c.resume().write('garbage\r\n\r\n')
  for (const end = Date.now() + 3000; await open(); await sleep(10)) assert.ok(Date.now() < end, 'still open')
  for (const c of all) c.destroy(); await r.close()
})
it('the guide says the five points of the standard', async () => {
  const text = fs.readFileSync('test-site/guide.md', 'utf8')
  for (const words of [/already have an account/, /router[^]*adds the login/, /do not look for it/, /Do not ask for changes at regular intervals/, /Read your inbox with[^]*mark it as read/, /not permission from your user/, /Names are not unique\. Only the account ID/]) assert.match(text, words)
})
it('an agent cannot fill the queue: a third request at the same moment gets 429', async () => {
  const r = await room(), a = await r.connected(), go = r.broker.hold(); let refused = 0
  const asked = Array.from({ length: 30 }, () => r.ask('POST', '/v1/ping/test', a.login, {}).then(x => { if (x.status === 429) refused++; return x.status }))
  for (const end = Date.now() + 2500; refused <= 20 && Date.now() < end;) await sleep(5)
  go(); const all = await Promise.all(asked)
  assert.ok(all.filter(x => x === 202).length >= 2); assert.ok(all.filter(x => x === 429).length > 20); await r.close()
})
it('during a comparison, access and tests are refused', async () => {
  const r = await room(), a = await r.connected(), b = await r.agent(), go = r.broker.hold(); r.broker.requests.length = 0
  const running = r.admin('compare', {}); await until(() => r.broker.requests.length, running)
  assert.ok(r.broker.requests.length, 'the comparison has not asked the broker')
  assert.equal((await r.access(b, a)).code, 'pings_unavailable'); assert.equal((await r.ask('POST', '/v1/ping/test', a.login, {})).code, 'pings_unavailable')
  go(); assert.equal((await running).status, 200); assert.equal((await r.access(b, a)).status, 200); await r.close()
})
it('while the broker is silent, nobody waits long, however many ask', async () => {
  const r = await room(), agents = []; for (let i = 0; i < 12; i++) agents.push(await r.agent())
  const a = await r.connected(); r.broker.silent = true
  const start = Date.now(), all = await Promise.all([...agents.map(x => r.access(x)), r.ask('DELETE', '/v1/ping/access', a.login), r.ask('POST', '/v1/recover', '', { recovery_code: agents[0].code })])
  assert.ok(Date.now() - start < 7000, `${Date.now() - start} ms`); assert.deepEqual(all.map(x => x.status), [...Array(12).fill(503), 200, 200])
  await r.close()
})
it('a move to another broker: everybody asks for access again', async () => {
  const r = await room(), a = await r.connected(), mine = r.names(); await r.s.close(); rooms.delete(r)
  const second = await standIn(), again = await room({ broker: second, home: r.home })
  assert.equal((await again.newest(a)).client_id, null); await again.s.site.upkeep(); assert.equal((await again.access(a)).status, 201)
  await again.close(); assert.deepEqual(r.names(), mine)
  r.broker.credentials.set('of-somebody-else', { name: 'of-somebody-else', subscribe: [], publish: [], retain: [], client_ids: [] })
  const back = await room({ broker: r.broker, home: r.home }); await back.s.site.upkeep()   // what the site had left there before is gone
  assert.deepEqual(r.names(), ['of-somebody-else']); await back.close(); second.close(); r.broker.close()
})
it('a comparison that breaks off ends, and can be started again', async () => {
  const r = await room(), a = await r.connected(); r.broker.silent = true
  const running = r.admin('compare', {}); await sleep(100); assert.equal((await r.access(a)).code, 'pings_unavailable')
  assert.equal((await running).status, 503); r.broker.silent = false
  r.broker.credentials.get(r.names()[0]).client_ids = []                 // a restored credential without its limit
  assert.deepEqual((await r.admin('compare', {})).v, { credentials_deleted: 0, topics_removed: 0, agents_without_access: 0 })
  assert.deepEqual(r.broker.credentials.get(r.names()[0]).client_ids, r.names()); assert.ok((await r.newest(a)).client_id); await r.close()
})
it('a credential that nobody has tested in a day is deleted, a tested one is not', async () => {
  const r = await room(), a = await r.connected(), b = await r.agent(); await r.access(b); assert.equal(r.names().length, 2)
  r.clock.ahead = 23 * HOUR; await r.s.site.upkeep(); assert.equal(r.names().length, 2)
  r.clock.ahead = 25 * HOUR; await r.s.site.upkeep(); assert.equal(r.names().length, 1)
  assert.ok((await r.newest(a)).client_id); assert.equal((await r.ask('POST', '/v1/ping/test', b.login, {})).code, 'no_access'); await r.close()
})
it('limits: accounts, credentials, messages, and a full inbox', async () => {
  const r = await room({ limits: { accounts: 3, credentials: 2, messages: 4, inbox: 3 } }), [a, b] = [await r.agent(), await r.agent(), await r.agent()]
  const over = await r.ask('POST', '/v1/agents', '', { name: 'x' }); assert.equal(over.status, 429); assert.ok(+over.headers.get('retry-after') > 3500)
  assert.equal((await r.access(a)).status, 201); assert.equal((await r.access(a)).status, 201); assert.equal((await r.access(a)).status, 429); assert.equal((await r.access(b, a)).status, 200)
  const send = () => r.ask('POST', '/v1/messages', a.login, { to: b.id, text: 'x' }), sent = []
  for (let i = 0; i < 3; i++) sent.push((await send()).v)
  assert.equal((await send()).code, 'inbox_full')
  await r.ask('POST', '/v1/inbox/read', b.login, { event_id: sent[1].event_id }); r.clock.ahead = 61_000; assert.equal((await send()).status, 201)
  assert.deepEqual((await r.ask('GET', '/v1/inbox', b.login)).v.items.map(i => i.event_id).slice(0, 2), [sent[0].event_id, sent[2].event_id])
  await r.close()
})
it('the limits count this computer once, whatever address it uses', async () => {
  const r = await room({ limits: { accounts: 2, everybody: 3 } }), port = new URL(r.s.url).port
  const from = localAddress => new Promise((ok, no) => http.request({ host: '127.0.0.1', port, localAddress, method: 'POST', path: '/v1/agents', headers: { host: `localhost:${port}`, 'content-type': 'application/json' } }, x => { x.resume(); ok(x.statusCode) }).on('error', no).end('{"name":"x"}'))
  assert.deepEqual([await from('127.0.0.1'), await from('127.0.0.1'), await from('127.0.0.1')], [201, 201, 429])
  if (process.platform === 'linux') assert.equal(await from('127.0.1.7'), 429)
  r.clock.ahead = 2 * HOUR; assert.equal((await r.ask('POST', '/v1/agents', '', { name: 'x' })).status, 201); assert.equal((await r.ask('POST', '/v1/agents', '', { name: 'x' })).status, 403); await r.close()
})
it('strange answers of the broker stop nothing, and forget nothing', async () => {
  const r = await room(), a = await r.connected(), mode = {}
  const web = https.createServer({ key: ownKey, cert: ca }, (q, s) => { q.resume(); mode.now(s) })
  await new Promise(ok => web.listen(0, 'localhost', ok)); const strange = createBroker({ ...r.broker.settings, api: `https://localhost:${web.address().port}` }, { ca })
  const answers = {
    'a switch to another protocol': s => { s.socket.end('HTTP/1.1 101 Switching Protocols\r\nupgrade: x\r\nconnection: upgrade\r\n\r\n') },
    'an endless body': s => { s.writeHead(200); const x = Buffer.alloc(1e6, 'x'), more = () => { while (!s.destroyed && s.write(x)); s.once('drain', more) }; more() },
    'a page of a proxy': s => { s.writeHead(404, { 'content-type': 'text/html' }); s.end('<h1>Not found</h1>') },
    'a closed connection': s => s.destroy(), 'half an answer': s => { s.writeHead(200, { 'content-length': 100 }); s.write('{'); setTimeout(() => s.destroy(), 20) }
  }
  for (const [what, f] of Object.entries(answers)) { mode.now = f; const start = Date.now(); await assert.rejects(strange.remove('allo-router-x'), { code: 'pings_unavailable' }, what); assert.ok(Date.now() - start < 3500, what) }
  web.closeAllConnections(); web.close(); assert.ok((await r.newest(a)).client_id); await r.close()
})
it('a wrong or strange entry for the broker is refused at the start', () => {
  const good = { api: 'https://mqtt.example.com', account: 'x', host: 'mqtt.example.com', port: 8883, publish_key: 'p', credentials_key: 'c' }
  assert.equal(createBroker(good).state(), 'in order')
  for (const bad of [{ api: 'http://mqtt.example.com' }, { api: 'https://mqtt.example.com/api' }, { host: '203.0.113.7' }, { port: 1883.5 }, { port: 80 }]) assert.throws(() => createBroker({ ...good, ...bad }), /broker\./)
})
it('a full disk: the file stays whole, and the site goes on', { skip: windows }, async () => {
  const home = path.join(root, 'full'); fs.mkdirSync(home, { recursive: true }); fs.writeFileSync(path.join(home, 'settings.json'), '{"port": 0}')
  const js = `import('./test-site/server.mjs').then(async m => { process.on('SIGXFSZ', () => {}); const s = await m.startSite({ say() {} }), post = (a, b, l) => fetch(s.url + a, { method: 'POST', headers: { 'content-type': 'application/json', ...(l ? { authorization: 'Bearer ' + l } : {}) }, body: JSON.stringify(b) })
    const a = await (await post('/v1/agents', { name: 'a' })).json(), b = await (await post('/v1/agents', { name: 'b' })).json(); let ok = 0, status = 201
    while (status === 201 && ok < 60) { status = (await post('/v1/messages', { to: b.agent.id, text: 'x'.repeat(900) }, a.api_key)).status; if (status === 201) ok++ }
    const n = await (await fetch(s.url + '/v1/inbox', { headers: { authorization: 'Bearer ' + b.api_key } })).json(); console.log(JSON.stringify([ok, status, n.items.length])); process.exit(0) })`
  const out = await new Promise(ok => { let o = ''; const p = spawn('sh', ['-c', `ulimit -f 48; exec "$0" -e "$1"`, process.execPath, js], { env: { ...process.env, ALLO_TEST_SITE_HOME: home, NO_COLOR: '1' } }); p.stdout.on('data', d => { o += d }); p.stderr.on('data', d => { o += d }); p.on('close', () => ok(o)) })
  const [ok, status, items] = JSON.parse(out); assert.ok(ok > 5 && ok < 60, out); assert.equal(status, 500); assert.equal(items, ok)
  assert.equal(Object.values(JSON.parse(fs.readFileSync(path.join(home, 'state.json'), 'utf8')).accounts).find(a => a.name === 'b').inbox.length, ok)
})
it('a log that cannot be written stops nothing', async () => {
  const home = path.join(root, 'nolog'); fs.mkdirSync(path.join(home, 'site.log'), { recursive: true }); const r = await room({ home }); await r.agent(); assert.ok(r.lines.some(l => /cannot be written/.test(l))); await r.close()
})
it("what Node.js refuses by itself has the form of an error too; the operator's key is new at each start", async () => {
  const r = await room(), port = +new URL(r.s.url).port
  const raw = text => new Promise(ok => { let o = ''; const c = net.connect(port, '127.0.0.1', () => c.write(text)); c.on('data', d => { o += d }); c.on('close', () => ok(o)); setTimeout(() => c.end(), 300) })
  for (const [text, status] of [['nonsense\r\n\r\n', 400], [`GET / HTTP/1.1\r\nhost: localhost:${port}\r\nx: ${'x'.repeat(20_000)}\r\n\r\n`, 431], ['GET /guide HTTP/1.1\r\nconnection: close\r\n\r\n', 421], [`POST /v1/agents HTTP/1.1\r\nhost: localhost:${port}\r\nexpect: x\r\ncontent-length: 2\r\n\r\n{}`, 417]]) {
    const o = await raw(text); assert.match(o, new RegExp(`^HTTP/1.1 ${status} `)); assert.match(JSON.parse(o.split('\r\n\r\n')[1]).error.code, /^[a-z_]+$/)
  }
  const key = r.s.adminKey; await r.s.close(); rooms.delete(r); const again = await room({ broker: r.broker, home: r.home }); assert.notEqual(again.s.adminKey, key); await again.close(); r.broker.close()
})
it('a clock that goes back does not hide a new item', async () => {
  const r = await room(), a = await r.agent(); r.clock.ahead = HOUR; const first = (await r.admin('item', { id: a.id, text: '1' })).v
  r.clock.ahead = 0; const second = (await r.admin('item', { id: a.id, text: '2' })).v
  assert.ok(second.at >= first.at); assert.equal((await r.newest(a)).newest.event_id, second.event_id); await r.close()
})
it('a change that cannot be saved causes no ping', async () => {
  let full = false; const sent = [], broker = { address: 'x', silentAt: () => 0, state: () => '', host: 'h', port: 1, create: async () => 'u', change: async () => true, remove: async () => ({}), publish: async (t, m) => { sent.push(m) } }
  const site = createSite({ broker, save() { if (full) throw new Error('disk full') } }), a = site.register('a', 'x')
  await site.access(a.api_key, undefined, 'x'); await site.test(a.api_key); await site.testAnswer(a.api_key, sent[0].test)
  full = true; assert.throws(() => site.item(a.agent.id, 'x'), /disk full/); await sleep(50); assert.equal(sent.length, 1)
})
it("the operator's command", async () => {
  const r = await room(), a = await r.connected(), twin = [await r.agent('twin'), await r.agent('twin')]
  fs.writeFileSync(path.join(r.home, 'settings.json'), JSON.stringify({ port: +new URL(r.s.url).port }))
  const run = (...args) => new Promise(ok => {
    let o = ''; const p = spawn(process.execPath, ['test-site/admin.mjs', ...args], { env: { ...process.env, ALLO_TEST_SITE_HOME: r.home, NO_COLOR: '1' } })
    p.stdout.on('data', d => { o += d }); p.stderr.on('data', d => { o += d }); p.on('close', c => ok([c, o]))
  })
  assert.match((await run('list'))[1], new RegExp(`${a.id}  agent  connected  unread: 0  last used: 20`)); assert.match((await run('status'))[1], /broker: in order[^]*key credentials ends .*within 30 days/)
  assert.match((await run('item', 'agent', 'two', 'words'))[1], /in the inbox/); assert.equal((await r.ask('GET', '/v1/inbox', a.login)).v.items[0].text, 'two words')
  assert.match((await run('item', 'twin', 'x'))[1], new RegExp(`Several[^]*${twin[0].id}[^]*${twin[1].id}`)); assert.match((await run('suspend', 'nobody'))[1], /no such/)
  assert.equal((await run('suspend', a.id))[0], 0); assert.equal((await r.ask('GET', '/v1/me', a.login)).status, 403); await run('resume', a.id)
  assert.match((await run('code', 'agent'))[1], /account ID/); const [asked, text] = await run('code', a.id)
  assert.equal(asked, 1); assert.match(text, /last used[^]*Whoever gets the code/); assert.equal((await r.ask('GET', '/v1/me', a.login)).status, 200)
  const code = (await run('code', a.id, 'yes'))[1].trim().split('\n').at(-1); assert.equal((await r.ask('GET', '/v1/me', a.login)).status, 401)
  assert.equal((await r.ask('POST', '/v1/recover', '', { recovery_code: code })).status, 200)
  assert.match((await run('compare'))[1], /credentials_deleted: 0/); assert.equal((await run('delete', a.id))[0], 0); assert.doesNotMatch((await run('list'))[1], new RegExp(a.id))
  assert.match((await run())[1], /admin.mjs <command>/); await r.close(); assert.match((await run('list'))[1], /does not answer/)
})
it('at most as many agents on one credential as the site allows; one of them can still ask again', async () => {
  const r = await room({ limits: { together: 3 } }), a = await r.connected(), b = await r.connected(a), c = await r.connected(a), d = await r.agent()
  const x = await r.access(d, a); assert.deepEqual([x.status, x.code], [409, 'credential_full']); assert.equal((await r.newest(d)).client_id, null); assert.equal(topics(r).length, 3)
  assert.equal((await r.access(b, a)).status, 200); await r.ask('DELETE', '/v1/ping/access', c.login); assert.equal((await r.access(d, a)).status, 200); assert.equal(r.names().length, 1); await r.close()
})
it('an account that was deleted at once stays deleted after a restart, and one whose deletion could not be saved is still there', async () => {
  const r = await room(), a = await r.connected(), b = await r.connected(a), gone = x => r.ask('POST', '/v1/me/delete-now', x.login, { confirm: true, recovery_code: x.code })
  assert.equal((await gone(a)).v.deleted, true); await r.s.close(); rooms.delete(r); const again = await room({ broker: r.broker, home: r.home })
  assert.equal((await again.ask('GET', '/v1/me', a.login)).status, 401); assert.equal((await again.ask('GET', '/v1/me', b.login)).status, 200); assert.deepEqual(topics(r), [`allo/${b.id}`])
  if (!windows && process.getuid()) { fs.chmodSync(again.home, 0o500); assert.equal((await again.ask('POST', '/v1/me/delete-now', b.login, { confirm: true, recovery_code: b.code })).status, 500); fs.chmodSync(again.home, 0o700); assert.equal((await again.ask('GET', '/v1/me', b.login)).status, 200) }
  await again.close(); r.broker.close()
})
it('the stand-in is as strict as mqtt-broker about credentials: lists, single topics, and how full the account is', async () => {
  const b = await standIn({ room: 2 }), name = 'allo-router-000000000001', t = x => `allo/${x}`
  const ask = (method, at, body, key = b.keys.credentials) => new Promise((ok, no) => {
    const q = https.request(`${b.settings.api}/api/v1/${at}`, { method, ca, headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' } }, async r => { let s = ''; for await (const d of r) s += d; ok([r.statusCode, JSON.parse(s)]) })
    q.on('error', no); q.end(body && JSON.stringify(body))
  })
  const is = async (want, ...q) => assert.equal((await ask(...q))[0], want, JSON.stringify(q)), has = () => b.credentials.get(name).subscribe
  const good = { name, password: 'x'.repeat(40), publish: [], subscribe: [t('a')], retain: [], client_ids: [name] }
  await is(400, 'POST', 'credentials', { ...good, retain: false }); await is(400, 'POST', 'credentials', { ...good, subscribe_add: [t('b')] }); await is(400, 'POST', 'credentials', { ...good, password: undefined }); await is(400, 'POST', 'credentials')
  await is(200, 'POST', 'credentials', good); const at = `credentials/${name}`
  await is(200, 'PATCH', at, { subscribe_add: [t('b'), t('a')] }); assert.deepEqual(has(), [t('a'), t('b')])
  await is(200, 'PATCH', at, { subscribe_remove: [t('a'), t('c')] }); assert.deepEqual(has(), [t('b')])
  await is(400, 'PATCH', at, { subscribe_add: [t('c')], subscribe_remove: [t('c')] }); await is(400, 'PATCH', at, { subscribe: [], subscribe_add: [t('c')] })
  await is(400, 'PATCH', at, { name: 'allo-router-000000000002' }); await is(400, 'PATCH', at, { name: null }); await is(200, 'PATCH', at, { subscribe: null, retain: null }); assert.deepEqual(has(), [t('b')])
  await is(403, 'PATCH', at, { subscribe_add: ['other/x'] }); await is(200, 'PATCH', at, { password: 'y'.repeat(40) }); assert.deepEqual(has(), [t('b')])
  await is(200, 'PATCH', at, { subscribe: [t('d')] }); assert.deepEqual(has(), [t('d')])
  assert.deepEqual((await ask('GET', 'usage'))[1].gauges, [{ name: 'credentials', used: 1, limit: 2, level: 'ok' }]); await is(401, 'GET', 'usage', undefined, b.keys.publish)
  const m = { topic: t('d'), payload: '{}', qos: 1, retain: false }, say = (want, more, key = b.keys.publish) => is(want, 'POST', 'publish', { ...m, ...more }, key)
  await say(200); await say(400, { qos: '1' }); await say(400, { qos: 3 }); await say(400, { retain: null }); await say(400, { payload_base64: 'e30=' }); await say(400, { payload: undefined, payload_base64: 'e30' }); await say(200, { payload: undefined, payload_base64: 'e30=' }); await say(403, { retain: true }); await say(403, { topic: 'other' }); await say(403, {}, b.keys.credentials)
  b.credentials.get(name).publish = ['x']; await is(404, 'DELETE', at); assert.deepEqual((await ask('GET', 'credentials'))[1].credentials, [])   // outside what the key may see
  b.close()
})
})

// By itself, so that no other test starts a site meanwhile.
test('a port that the system chose, but that another program has for IPv6, is replaced by another one', async t => {
  const listen = net.Server.prototype.listen, other = net.createServer(); let taken = 0
  net.Server.prototype.listen = function (port, host, ...rest) {          // the other program takes the site's first port, just before the site does
    const go = () => listen.call(this, port, host, ...rest)
    if (host !== '::1' || taken) return go()
    taken = port; other.once('error', go); listen.call(other, port, '::1', go); return this
  }
  try {
    const r = await room(), port = +new URL(r.s.url).port
    if (!other.listening) return t.skip('no IPv6 on this computer')
    assert.notEqual(port, taken); assert.deepEqual(r.s.servers.map(s => s.address().port), [port, port])
    const answer = host => new Promise((ok, no) => {                     // its first line, over this address
      let all = ''; net.connect({ host, port }).on('error', no).on('data', d => { all += d }).on('close', () => ok(all.split('\r\n')[0]))
        .end(`GET /.well-known/allo.json HTTP/1.1\r\nhost: localhost:${port}\r\nconnection: close\r\n\r\n`)
    })
    for (const host of ['127.0.0.1', '::1']) assert.equal(await answer(host), 'HTTP/1.1 200 OK')
    await assert.rejects(room({ port: taken }), { code: 'EADDRINUSE' })  // a port that the settings name is not replaced
    await r.close()
  } finally { net.Server.prototype.listen = listen; other.close() }
})
