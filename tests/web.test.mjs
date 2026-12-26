// What may be sent where, and which answers count. Numbers are sections of SITE-STANDARD.md.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import dns from 'node:dns'
import https from 'node:https'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import tls from 'node:tls'
import { execFile } from 'node:child_process'
import * as web from '../plugin/router/web.mjs'
import { Vault } from '../plugin/router/vault.mjs'
import { signIn } from '../plugin/router/broker.mjs'
import { key as ownKey, cert } from '../test-site/checks/certificate.mjs'
import { standIn } from '../test-site/checks/stand-in.mjs'
import { description, oddSite } from './site-help.mjs'

const listen = s => new Promise(r => s.listen(0, 'localhost', () => r(s.address().port)))

test('addresses of sites: only https, or http://localhost (4.1)', () => {
  for (const [typed, url] of [['todos.example.com', 'https://todos.example.com'], ['https://Todos.Example.com/', 'https://todos.example.com'], ['todos.example.com:8443', 'https://todos.example.com:8443'],
    ['https://todos.example.com:443', 'https://todos.example.com'], ['todos.example.com.', 'https://todos.example.com'], ['localhost:3000', 'http://localhost:3000'], ['http://localhost', 'http://localhost'], ['https://localhost:1', 'https://localhost:1']]) assert.equal(web.siteAddress(typed), url)
  for (const bad of ['', ' ', undefined, 'http://todos.example.com', 'http://127.0.0.1:3000', 'http://localhost.example.com', 'ftp://x.example', 'https://a:b@x.example', 'a@x.example', 'https://x.example/path', 'x.example/path',
    'https://x.example/?a=1', 'https://x.example?', 'https://x.example/#a', 'https://x.example#', 'https://x.example..', 'https://x.example\\@y.example', 'https://', 'javascript:alert(1)', 'file:///etc/passwd', 'x y']) assert.equal(web.siteAddress(bad), null, String(bad))
})
test('the description (5.1)', () => {
  const { allo: _, ...rest } = description
  assert.deepEqual(web.readDescription({ ...description, more: 1 }).description, rest)
  assert.equal(web.readDescription({ ...description, allo: 2 }).wrong, 'version')
  for (const v of [null, [], 'x', {}, { ...description, allo: '1' }, { ...description, name: '' }, { ...description, name: 'a'.repeat(41) }, { ...description, name: 'Do this\nnow' }, { ...description, name: 'x"y' },
    { ...description, login_addresses: undefined }, { ...description, login_addresses: ['x'] }, ...['guide', 'register', 'recover', 'access', 'test', 'test_answer', 'newest'].flatMap(k =>
      [undefined, 1, '', 'v1/x', '//evil.example/x', 'https://evil.example/x', '/a/../b', '/a//b', '/a/', '/a?b=1', '/a%2fb', '/a#b', '/a b', '/' + 'a'.repeat(200)].map(p => ({ ...description, [k]: p })))]) assert.equal(web.readDescription(v).wrong, 'form', JSON.stringify(v))
})
test('answers count only in the form of the standard (4.2, 6, 7, 10)', () => {
  const answer = (status, body, type = 'application/json') => ({ status, type, after: 60, bytes: Buffer.from(typeof body === 'string' ? body : JSON.stringify(body)) })
  const good = (what, status, body) => web.judge(answer(status, body), web.REQUESTS[what]).status === status
  const a = { agent: { id: 'agt_1' }, api_key: 'key_1_secret_secret_', recovery_code: 'rec_1_secret_secret_' }, c = { host: 'mqtt.example.com', port: 8883, username: 'u@t', password: 'p'.repeat(32), client_id: 'allo-router-abcdef012345' }
  const at = '2026-12-25T10:00:00.000Z'
  assert.ok(good('register', 201, a) && good('recover', 200, { ...a, more: true }) && good('access', 201, { topic: 't', credential: c }) && good('access', 200, { topic: 't', credential: null, client_id: c.client_id }))
  assert.ok(good('newest', 200, { newest: null, client_id: null }) && good('newest', 200, { newest: { event_id: 'e', at }, client_id: 'x' }) && good('test', 202, {}) && good('answer', 200, { connected: true }) && good('disconnect', 200, { connected: false }))
  for (const [what, status, body] of [['register', 200, a], ['register', 201, { ...a, agent: { id: 'a b' } }], ['register', 201, { ...a, api_key: 'a b'.repeat(9) }], ['register', 201, { ...a, api_key: 'only_nineteen_chars' }], ['register', 201, { ...a, api_key: 'xxxxxxxxxx\r\nyyyyyyyyyy' }], ['register', 201, { ...a, recovery_code: undefined }], ['register', 201, []], ['register', 201, 'no'],
    ...[{ host: '10.0.0.1' }, { host: '::1' }, { host: 'a_b' }, { host: 'x/y' }, { port: 80 }, { port: '8883' }, { port: 70000 }, { username: '' }, { password: 'short' }, { password: 'p'.repeat(257) }, { client_id: 'allo-router-1' }, { client_id: 'x'.repeat(24) }].map(x => ['access', 201, { topic: 't', credential: { ...c, ...x } }]),
    ['access', 201, { topic: 't', credential: null }], ['access', 200, { topic: 't', credential: c, client_id: c.client_id }], ['access', 200, { topic: 't', credential: null }], ['access', 201, { credential: c }],
    ['newest', 200, {}], ['newest', 200, { newest: null }], ['newest', 200, { newest: { event_id: 'e', at: 'now' }, client_id: null }], ['answer', 200, { connected: false }], ['disconnect', 200, {}]]) assert.ok(!good(what, status, body), `${what} ${JSON.stringify(body)}`)
  assert.equal(web.judge(answer(201, a, 'text/html'), web.REQUESTS.register).status, 0)
  assert.equal(web.judge({ ...answer(201, a), bytes: Buffer.concat([Buffer.from(JSON.stringify({ ...a, x: '' }).slice(0, -2)), Buffer.from([0xff, 0x22, 0x7d])]) }, web.REQUESTS.register).status, 0)   // not UTF-8
  assert.deepEqual(web.judge(answer(409, { error: { code: 'no_access', message: 'm' } }), web.REQUESTS.test), { status: 409, code: 'no_access', message: 'm', after: 60 })
  assert.deepEqual(web.judge(answer(502, '<html>'), web.REQUESTS.test), { status: 502, code: null, message: '', after: 60 })
  assert.equal(web.judge(answer(302, a), web.REQUESTS.register).status, 302)
})
test('an agent may not go where logins are given out, however it writes the address (5.4)', () => {
  const d = { ...description, login_addresses: ['/v1/me/key', '/settings'] }
  for (const p of ['/v1/agents', '/V1/Agents', '/v1/agents/', '/v1/agents//', '/v1/agents?x=1', '/v1/recover', '/v1/access', '/v1/test', '/v1/test/answer', '/v1/newest', '/v1/me/key', '/v1/me/key/new', '/settings/x', '/SETTINGS']) assert.ok(web.refusedAddress(d, p), p)
  for (const p of ['v1/x', '', '//evil.example/', '/a//b', '/./v1/agents', '/x/../v1/agents', '/v1/%61gents', '/v1/agents%2f', '/v1\\agents', '/v1/agents;x', '/a b', '/a#b', '/a?b#c', '/a?b c', '/a\r\nHost: x', '/é', 5, null, '/' + 'a'.repeat(2000), 'https://evil.example/']) assert.equal(web.refusedAddress(d, p), 'form', String(p))
  for (const p of ['/', '/guide', '/v1/inbox', '/v1/me', '/v1/agentsx', '/v1/items/1.json?q=a%20b&x=/v1/agents', '/v1/items/']) assert.equal(web.refusedAddress(d, p), null, p)
  assert.equal(web.refusedAddress({ ...d, login_addresses: ['/'] }, '/v1/x'), 'login')
})
test('a login is found in a text, also if JSON writes it in another way (5.4)', () => {
  const s = ['key_"a/b\\é'], j = JSON.stringify({ x: [{ y: `my ${s[0]}!` }] })
  assert.ok(web.holds(s, s[0]) && web.holds(s, j) && web.holds(s, j.replace('/', '\\/').replace('k', '\\u006b')) && web.holds(s, JSON.stringify({ [s[0]]: 1 })))
  assert.ok(!web.holds(s, 'key_') && !web.holds([], j))
})
test('network addresses that are not public (12.2)', () => {
  for (const a of ['127.0.0.1', '10.1.2.3', '192.168.1.1', '172.16.0.1', '172.31.255.255', '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1', '255.255.255.255', '::', '::1', '::ffff:10.0.0.1', '64:ff9b::10.0.0.1', '::ffff:a00:1', '64:ff9b::7f00:1', '::10.0.0.1', '::7f00:1', '2002:7f00:1::', '2002:a00:1:2::3', 'fc00::1', 'fd12::1', 'fe80::1', 'fe80::1%eth0', 'ff02::1']) assert.ok(web.isPrivate(a), a)
  for (const a of ['8.8.8.8', '172.32.0.1', '100.128.0.1', '2606:4700::1111', '::ffff:8.8.8.8', '64:ff9b::808:808', '2002:808:808::1']) assert.ok(!web.isPrivate(a), a)
})
test('a name leads only to allowed addresses, and mixed answers are sorted out (12.2)', async () => {
  const find = list => (n, o, f) => f(null, list.map(address => ({ address, family: net.isIPv6(address) ? 6 : 4 })))
  const look = (which, list, o = { all: true }) => new Promise(r => web.lookup(which, find(list))('x', o, (e, a) => r(e ? e.code : o.all ? a.map(x => x.address) : a)))
  assert.deepEqual(await look('public', ['10.0.0.1', '8.8.8.8']), ['8.8.8.8']); assert.equal(await look('public', ['10.0.0.1', '::1']), 'NOT_ALLOWED')
  assert.equal(await look('loop', ['8.8.8.8']), 'NOT_ALLOWED'); assert.equal(await look('loop', ['127.0.0.1'], {}), '127.0.0.1')
  assert.equal(await web.isPrivateSite('https://a.example', find(['10.0.0.1', '8.8.8.8'])), false); assert.equal(await web.isPrivateSite('https://a.example', find(['10.0.0.1'])), true)
  assert.equal(await web.isPrivateSite('https://a.example', find([])), false); assert.equal(await web.isPrivateSite('https://[::1]:3'), true); assert.equal(await web.isPrivateSite('https://8.8.8.8'), false)
})
test('a site counts as inside a private network only if it answers from there itself (12.2)', async () => {
  const find = a => (n, o, f) => f(null, [{ address: a, family: 4 }]), asked = [], ask = r => async q => { asked.push(q); return r }
  assert.equal(await web.isInside('https://a.example', find('8.8.8.8'), ask({ status: 200, inside: true })), false); assert.equal(asked.length, 0)
  assert.equal(await web.isInside('https://a.example', find('10.0.0.1'), ask({ status: 200, inside: true })), true); assert.ok(!asked[0].login)
  assert.equal(await web.isInside('https://a.example', find('10.0.0.1'), ask({ status: 0, why: 'certificate' })), false)
  assert.equal(await web.isInside('https://a.example', find('10.0.0.1'), ask({ status: 200, inside: false })), false)
})
test('localhost leads only to this computer, and a public site only to a public broker (4.1, 12.2)', async () => {
  const find = dns.lookup, where = {}, broker = net.createServer(c => { got++; c.destroy() }); let got = 0; await new Promise(r => broker.listen(0, '127.0.0.1', r)); const { port } = broker.address()   // "localhost" is ::1 on Windows
  dns.lookup = (n, o, f) => where[n] ? f(null, [{ address: where[n], family: 4 }]) : find(n, o, f)
  try {
    where.localhost = '192.0.2.1'; assert.equal((await web.send({ site: 'http://localhost:1', path: '/', time: 500 })).code, 'NOT_ALLOWED'); delete where.localhost
    Object.assign(where, { 'site.example': '8.8.8.8', 'inside.example': '10.0.0.1', 'broker.example': '127.0.0.1' }); const c = { host: 'broker.example', port, username: 'u', password: 'p', client_id: 'c' }
    assert.equal((await signIn('https://site.example', c, () => {})).why, 'NOT_ALLOWED'); assert.equal(got, 0)
    assert.equal((await signIn('https://inside.example', c, () => {}, 500, s => web.isInside(s, undefined, async () => ({ status: 0, why: 'unreachable' })))).why, 'NOT_ALLOWED'); assert.equal(got, 0)   // the name alone is not enough
    await signIn('https://inside.example', c, () => {}, 500, async () => true); assert.equal(got, 1)
  } finally { dns.lookup = find; broker.close() }
})
test('the broker connection: a refused topic, and a message that could not be saved comes again (12.1, 12.2)', async () => {
  const b = await standIn(); b.credentials.set('allo-router-1', { name: 'allo-router-1', password: 'p', subscribe: ['t/1'], publish: [], retain: [], client_ids: ['allo-router-1'] })
  try {
    const c = { host: 'localhost', port: b.settings.port, username: 'allo-router-1@test-site', password: 'p', client_id: 'allo-router-1' }, got = []; let full = true
    const one = (await signIn('http://localhost:1', c, m => { if (full) throw new Error('disk full'); got.push(m.text) })).conn
    assert.deepEqual([await one.subscribe('t/2'), await one.subscribe('t/1'), await one.unsubscribe('t/2')], ['refused', 'ok', 'ok'])
    b.say({ topic: 't/1', payload: 'x', qos: 1 }); await one.closed; full = false
    const two = (await signIn('http://localhost:1', c, m => got.push(m.text))).conn; await new Promise(r => setTimeout(r, 50)); assert.deepEqual(got, ['x']); two.close()   // without subscribing anew
    assert.deepEqual(await signIn('http://localhost:1', { ...c, password: 'q' }, () => {}), { code: 4 })
  } finally { b.close() }
})
test('a message is confirmed only after the wait that a flood gets (9.1)', async () => {
  let acked; const raw = net.createServer(c => { c.on('error', () => {}).once('data', () => { c.write(Buffer.concat([Buffer.from([0x20, 2, 0, 0, 0x32, 8, 0, 3]), Buffer.from('t/1'), Buffer.from([0, 1, 0x78])])); const t = Date.now(); c.on('data', d => { if (d[0] === 0x40) acked = Date.now() - t }) }) }), port = await listen(raw)
  try { const { conn } = await signIn('http://localhost:1', { host: 'localhost', port, username: 'u', password: 'p', client_id: 'c' }, () => 200); await new Promise(r => setTimeout(r, 100)); assert.equal(acked, undefined); await new Promise(r => setTimeout(r, 200)); assert.ok(acked >= 195); conn.close() } finally { raw.close() }
})
test('a subscription is not given up while waiting messages still come, but without any it is (12.2)', { timeout: 60_000 }, async () => {
  const packet = Buffer.concat([Buffer.from([0x32, 8, 0, 3]), Buffer.from('t/1'), Buffer.from([0, 1, 0x78])]); let quiet = false, timer
  const raw = net.createServer(c => { c.on('error', () => {}).once('data', () => { c.write(Buffer.from([0x20, 2, 0, 0])); timer = setInterval(() => { if (!quiet) c.write(packet) }, 100) }).on('data', d => { if (d[0] === 0x82 && !quiet) setTimeout(() => c.write(Buffer.from([0x90, 3, d[2], d[3], 1])), 700) }) }), port = await listen(raw)
  try {
    const { conn } = await signIn('http://localhost:1', { host: 'localhost', port, username: 'u', password: 'p', client_id: 'c' }, () => 0, 400); assert.equal(await conn.subscribe('t/1'), 'ok')
    quiet = true; const t = Date.now(); assert.equal(await conn.subscribe('t/2'), 'closed'); assert.ok(Date.now() - t < 1500)
  } finally { clearInterval(timer); raw.close() }
})
test('a broker that sends what no broker should is cut off, and a connection that has ended keeps nobody waiting (9.1, 12.2)', async () => {
  let give; const got = [], raw = net.createServer(c => { c.on('error', () => {}).once('data', () => { c.write(Buffer.from([0x20, 2, 0, 0])); give?.(c) }) }), port = await listen(raw)
  const c = { host: 'localhost', port, username: 'u', password: 'p', client_id: 'c' }, on = () => signIn('http://localhost:1', c, m => { got.push(m) })
  try {
    give = c => setTimeout(() => c.write(Buffer.concat([Buffer.from([0x34, 8, 0, 3]), Buffer.from('t/1'), Buffer.from([0, 1, 0x78])])), 20)   // QoS 2
    let { conn } = await on(); await conn.closed; assert.equal(got.length, 0)
    give = c => setTimeout(() => c.write(Buffer.concat([Buffer.from([0x32, 0xff, 0xff, 0x7f]), Buffer.alloc(300_000)])), 20)                  // one that never ends
    conn = (await on()).conn; await conn.closed
    let end; give = c => { end = c }; conn = (await on()).conn; const p = conn.subscribe('t/1'); await new Promise(r => setTimeout(r, 30)); const t = Date.now(); end.destroy()
    assert.equal(await p, 'closed'); assert.equal(await conn.subscribe('t/2'), 'closed'); assert.equal(await conn.unsubscribe('t/2'), 'closed'); assert.ok(Date.now() - t < 1000)
  } finally { raw.close() }
})
test('requests: no redirect is followed, answers have limits, and the wait is read (4.1, 4.3, 4.4)', async () => {
  const other = await oddSite({}), s = await oddSite({ 'GET /to': [302, '', { location: `${other.url}/x` }], 'GET /big': [200, 'x'.repeat(20_000)], 'GET /limit': [200, 'x'.repeat(web.SMALL)], 'GET /wait': [429, {}, { 'retry-after': '7' }], 'GET /date': [429, {}, { 'retry-after': 'Fri, 25 Dec 2026 10:00:00 GMT' }],
    'GET /zip': [200, 'x', { 'content-encoding': 'gzip' }], 'GET /never': () => null, 'GET /type': [200, 'x', { 'content-type': 'text/html; x="</y>"' }] })
  try {
    const get = (p, more) => web.send({ site: s.url, path: p, login: 'key_1', ...more })
    assert.equal((await get('/to')).status, 302); assert.equal(other.requests.length, 0)
    const big = await get('/big'); assert.ok(big.large && !big.bytes); assert.equal((await get('/limit')).bytes.length, web.SMALL)
    assert.equal((await get('/wait')).after, 7); assert.equal((await get('/date')).after, 60)
    assert.equal((await get('/zip')).status, 0); assert.equal((await get('/type')).type, 'text/html')
    const t = Date.now(); assert.deepEqual(await get('/never', { time: 200 }), { status: 0, why: 'time' }); assert.ok(Date.now() - t < 1500)
    assert.ok(s.requests.every(q => q.headers.authorization === 'Bearer key_1' && !q.url.includes('key_1') && !q.headers.cookie))
    assert.deepEqual(await web.send({ site: 'http://localhost:1', path: '/' }), { status: 0, why: 'unreachable', code: 'ECONNREFUSED', unsent: true })
  } finally { s.close(); other.close() }
})
test('a server without a valid certificate receives nothing, whatever the environment says (4.1, 12.2)', async () => {
  const got = [], server = https.createServer({ key: ownKey, cert }, (q, r) => { got.push(q.url); r.end() }), port = await listen(server)
  const raw = tls.createServer({ key: ownKey, cert }, c => { c.on('data', d => got.push(d)).on('error', () => {}) }), mqtt = await listen(raw)
  const before = process.env.NODE_TLS_REJECT_UNAUTHORIZED, warn = process.emitWarning
  process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0'; process.emitWarning = () => {}
  try {
    { const x = await web.send({ site: `https://localhost:${port}`, path: '/x', login: 'key_1' }); assert.deepEqual([x.why, x.unsent], ['certificate', true]) }
    const r = await signIn(`https://localhost:${port}`, { host: 'localhost', port: mqtt, username: 'u', password: 'p', client_id: 'c' }, () => {}, undefined, async () => true)
    assert.match(r.why, /CERT|SELF_SIGNED/); assert.deepEqual(got, [])
  } finally { process.emitWarning = warn; if (before === undefined) delete process.env.NODE_TLS_REJECT_UNAUTHORIZED; else process.env.NODE_TLS_REJECT_UNAUTHORIZED = before; server.closeAllConnections(); server.close(); raw.close() }
})
test('with a valid certificate the broker connection is encrypted (12.2)', async t => {
  // in a program of its own, because trust in a certificate can only be given at its start
  const code = `import tls from 'node:tls'; import fs from 'node:fs'; import { signIn } from ${JSON.stringify(new URL('../plugin/router/broker.mjs', import.meta.url).href)}
    const s = tls.createServer({ key: fs.readFileSync(process.argv[1]), cert: fs.readFileSync(process.argv[2]) }, c => { c.on('error', () => {}).once('data', d => { console.log(d.includes('secret-word') + ' ' + c.getProtocol()); c.end(Buffer.from([0x20, 2, 0, 4])) }) })
    s.listen(0, 'localhost', async () => { console.log(JSON.stringify(await signIn('https://localhost:1', { host: 'localhost', port: s.address().port, username: 'u', password: 'secret-word', client_id: 'c' }, () => {}, undefined, async () => true))); process.exit() })`
  const own = fs.mkdtempSync(path.join(os.tmpdir(), 'ap-cert-')), file = n => path.join(own, n); t.after(() => fs.rmSync(own, { recursive: true, force: true }))
  fs.writeFileSync(file('key'), ownKey, { mode: 0o600 }); fs.writeFileSync(file('cert'), cert)
  const out = await new Promise((ok, no) => execFile(process.execPath, ['--input-type=module', '-e', code, file('key'), file('cert')], { env: { ...process.env, NODE_EXTRA_CA_CERTS: file('cert') }, timeout: 20_000 }, (e, o, err) => e ? no(new Error(err)) : ok(o)))
  assert.match(out, /^true TLSv1\.[23]\n\{"code":4\}/)
})

// ---- the file with the logins (13.2)
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ap-vault-'))
test.after(() => fs.rmSync(dir, { recursive: true, force: true }))
const sites = { 'https://x.example': { credential: { password: 'PASSWORD-1' }, agents: { a: { account: 'agt', key: 'KEY-1', code: 'CODE-1', kept: { code: 'CODE-2' }, prev: { code: 'CODE-3' } } }, leaving: [{ key: 'KEY-2' }] } }
test('a login of another site counts in the texts of a site only if it looks like one, so that no site can hold back ordinary words (5.4)', () => {
  const v = new Vault('none', { system: null }), at = 'https://a.example', set = key => { v.sites = { [at]: { credential: null, agents: {}, leaving: [] }, 'https://b.example': { credential: null, agents: { x: { key } }, leaving: [] } }; return v.secrets(at).length }
  for (const key of ['key_abcdefghijklmnop1234', 'eyJhbGciOiJI.eyJzdWIi9.SflKxwRJSMeKKF2QT4', 'Zm9vYmFy+Zm9v/YmFyMTIz==']) assert.equal(set(key), 1, key)
  for (const key of ['"status":"open","title":', 'the-list-of-all-the-tasks', 'https://a.example/todos/1234', 'application/json;charset=utf-8', 'https://good.example/Guide/v1', '/v1/Projects/1234567890']) { assert.equal(set(key), 0, key); assert.equal(v.secrets('https://b.example').length, 1); assert.equal(v.secrets().length, 1) }
})
test('the saved logins: closed to others, all known as secrets, and written whole', async () => {
  const f = path.join(dir, 'plain.json'), v = await new Vault(f, { system: null }).open(); assert.deepEqual(v.sites, {})
  v.sites = sites; v.save()
  assert.deepEqual(v.secrets().toSorted(), ['CODE-1', 'CODE-2', 'CODE-3', 'KEY-1', 'KEY-2', 'PASSWORD-1'])
  if (process.platform !== 'win32') assert.equal(fs.statSync(f).mode & 0o777, 0o600)
  assert.deepEqual((await new Vault(f, { system: null }).open()).sites, sites); assert.deepEqual(fs.readdirSync(dir), ['plain.json'])
})
test('with the key of the system the file shows nothing, and a changed or foreign file is refused and kept', async () => {
  const f = path.join(dir, 'sealed.json'), asked = [], system = async (what, b) => { asked.push(what); if (what === 'Unprotect' && b[0] !== 1) throw new Error('no'); return what === 'Protect' ? Buffer.concat([Buffer.from([1]), b]) : b.subarray(1) }
  const v = await new Vault(f, { system }).open(); v.sites = sites; v.save(); v.save()
  const t = fs.readFileSync(f, 'utf8'); for (const s of [...v.secrets(), 'x.example']) assert.ok(!t.includes(s) && !t.includes(Buffer.from(s).toString('base64').slice(0, -3)))
  assert.deepEqual((await new Vault(f, { system }).open()).sites, sites); assert.deepEqual(asked, ['Protect', 'Unprotect'])   // once per start
  const j = JSON.parse(t), flip = s => (s[0] === 'A' ? 'B' : 'A') + s.slice(1)
  for (const bad of [{ ...j, data: flip(j.data) }, { ...j, tag: flip(j.tag) }, { ...j, key: Buffer.from('\x02other').toString('base64') }, { ...j, version: 2 }, 'broken']) {
    const b = typeof bad === 'string' ? bad : JSON.stringify(bad); fs.writeFileSync(f, b)
    await assert.rejects(new Vault(f, { system }).open()); assert.equal(fs.readFileSync(f, 'utf8'), b)
  }
})
