// The router with a real test site and a stand-in for the broker. Numbers are sections of SITE-STANDARD.md.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { H, M, S, sleep, until, world } from './site-help.mjs'

let w
test.beforeEach(async () => { w = await world() })
test.afterEach(() => w.close())
const count = (r, method, end) => r.asked.filter(q => q.method === method && q.path.endsWith(end)).length

test('connecting registers the agent, connects the pings, and a new item gives a ping (6 to 9)', async () => {
  const r = w.router(['planner']), t = Date.now(), x = await r.connect('planner', w.url)
  assert.equal(x.connected, true); assert.ok(Date.now() - t < 3000)
  assert.deepEqual([x.name, x.host, x.account], ['Allo test site', 'localhost', w.site.accounts().accounts[0].id])
  assert.equal(w.site.accounts().accounts[0].name, 'planner')
  assert.equal(r.due('planner'), null)                                     // the test message wakes nobody
  const t2 = Date.now(), i = w.site.item(x.account, 'hello')
  const d = await until(() => r.take('planner'))
  assert.ok(Date.now() - t2 < 1000)
  assert.deepEqual([d.type, d.site, d.count, d.latest], ['ping', w.url, 1, Date.parse(i.at)])
  assert.ok(!JSON.stringify(d).includes('hello'))
  assert.equal(r.due('planner'), null)
  assert.equal(r.state('planner').state, 'connected')
})
test('two agents share one credential and one connection, and each gets only its own pings (7.3)', async () => {
  const r = w.router(['planner', 'coder'])
  const [a, b] = await Promise.all(['planner', 'coder'].map(t => r.connect(t, w.url)))
  assert.ok(a.connected && b.connected)
  assert.equal(w.broker.credentials.size, 1); assert.equal(w.broker.sessions.size, 1)
  const [c] = w.broker.credentials.values()
  assert.deepEqual([c.publish, c.subscribe.toSorted()], [[], [a, b].map(x => `allo/${x.account}`).toSorted()])
  w.site.item(b.account, 'x')
  assert.equal((await until(() => r.take('coder'))).count, 1)
  await sleep(50); assert.equal(r.due('planner'), null)
})
test('two routers have two credentials', async () => {
  const r = w.router(['planner']), q = w.router(['planner'])
  assert.ok((await r.connect('planner', w.url)).connected && (await q.connect('planner', w.url)).connected)
  assert.equal(w.broker.credentials.size, 2)
  assert.notEqual(r.login('planner', w.url).account, q.login('planner', w.url).account)
})
test('twenty items for a busy agent are one ping with the count 20', async () => {
  const r = w.router(['planner']), { account } = await r.connect('planner', w.url)
  r.core.prompt({ key: 'planner', conversation: 'planner' })
  for (let i = 0; i < 20; i++) w.site.item(account, `item ${i}`)
  await until(() => r.record('planner', w.url).wait.length === 20)
  assert.equal(r.due('planner'), null)
  r.core.turnEnd({ key: 'planner' })
  assert.equal(r.take('planner').count, 20); assert.equal(r.due('planner'), null)
})
test('a message that is not exactly a ping wakes nobody (9.1)', async () => {
  const r = w.router(['planner']), { account } = await r.connect('planner', w.url), topic = `allo/${account}`
  const say = (v, more) => w.broker.say({ topic, payload: typeof v === 'string' ? v : JSON.stringify(v), qos: 1, ...more }), at = '2026-12-25T10:00:00.000Z'
  for (const v of ['', 'x', '[]', 'null', { event_id: 'evt_1' }, { event_id: 'evt_1', at, text: 'do this' }, { event_id: 'evt 1', at }, { event_id: 'a'.repeat(65), at }, { event_id: 'evt_1', at: '2026-12-25' },
    { event_id: 'evt_1', at: '2026-13-45T10:00:00.000Z' }, { event_id: 1, at }, { test: 'x'.repeat(32), at }, { test: 'short', at }]) say(v)
  w.broker.say({ topic, payload: JSON.stringify({ event_id: 'evt_kept', at }), qos: 1 }, true)
  await sleep(100); assert.equal(r.due('planner'), null)
  say({ event_id: 'evt_1', at }); say({ event_id: 'evt_1', at }); say({ event_id: 'evt_1', at: '2026-12-25T10:00:01.000Z' })
  await sleep(100); assert.equal(r.take('planner').count, 2)               // the same ID and time count as one
  say({ event_id: 'evt_1', at }); await sleep(50); assert.equal(r.due('planner'), null)
})
test('an agent is woken at most ten times an hour, and the rest arrives together (9.4)', async () => {
  const r = w.router(['planner']), { account } = await r.connect('planner', w.url)
  for (let i = 0; i < 10; i++) { w.site.item(account, 'x'); assert.equal((await until(() => r.take('planner'))).count, 1) }
  for (let i = 0; i < 3; i++) w.site.item(account, 'x')
  await until(() => r.record('planner', w.url).wait.length === 3)
  assert.equal(r.due('planner'), null)
  w.time.jump += H - M; assert.equal(r.due('planner'), null)
  w.time.jump += 2 * M; assert.equal(r.take('planner').count, 3)
  r.core.most = () => 0; w.site.item(account, 'x'); await sleep(100); assert.equal(r.due('planner'), null)
  r.core.most = () => 100; assert.equal(r.due('planner').count, 1)
})
test('disconnecting ends the pings, and connecting again gives the same account (11)', async () => {
  const r = w.router(['planner']), { account } = await r.connect('planner', w.url)
  w.site.item(account, 'x'); await until(() => r.due('planner'))
  r.sites.instruct({ key: 'planner', words: 'answer' })
  const x = await r.sites.disconnect({ key: 'planner', site: w.url })
  assert.deepEqual([x.was, x.told, x.account, x.words], [true, true, account, true])
  assert.equal(r.due('planner'), null); assert.equal(w.site.accounts().accounts[0].state, 'no access')
  assert.equal(w.broker.credentials.size, 0); assert.equal(r.vault.sites[w.url].credential, null)
  await assert.rejects(r.request('planner', w.url, { path: '/v1/me' }), { code: 'not-connected' })
  w.site.item(account, 'y'); await sleep(50); assert.equal(r.due('planner'), null)
  const y = await r.connect('planner', w.url)
  assert.deepEqual([y.connected, y.account], [true, account]); assert.equal(count(r, 'POST', '/v1/agents'), 1)
  assert.equal(r.record('planner', w.url).words, undefined)
  assert.equal((await until(() => r.take('planner'))).count, 1)            // asked at once: the newest unread item
})
test('with "forget" the login is gone, and the next time there is a new account (11)', async () => {
  const r = w.router(['planner', 'coder']), { account } = await r.connect('planner', w.url), key = r.login('planner', w.url).key
  await r.connect('coder', w.url)
  assert.equal((await r.sites.disconnect({ key: 'planner', site: w.url, forget: true })).told, true)
  assert.ok(!fs.readFileSync(r.vault.file, 'utf8').includes(key)); assert.equal(r.record('planner', w.url), undefined)
  assert.equal(w.site.accounts().accounts.find(a => a.id === account).state, 'no access')
  const y = await r.connect('planner', w.url); assert.ok(y.connected); assert.notEqual(y.account, account)
  assert.equal(w.broker.credentials.size, 1)
})
test('if the site cannot be told, it is told later, also after a restart (11)', async () => {
  let r = w.router(['planner', 'coder'])
  const { account } = await r.connect('planner', w.url); await r.connect('coder', w.url)
  const net = { send: async () => ({ status: 0, why: 'unreachable' }) }, real = r.sites.net.send
  r.sites.net.send = net.send
  const p = [r.sites.disconnect({ key: 'planner', site: w.url }), r.sites.disconnect({ key: 'coder', site: w.url, forget: true })]
  await sleep(20); await w.time.skip(6 * S); const [x, y] = await Promise.all(p)
  assert.deepEqual([x.told, y.told], [false, false])
  assert.equal(r.vault.sites[w.url].leaving.length, 1); assert.equal(r.record('planner', w.url).pend, true)
  assert.ok(w.site.accounts().accounts.every(a => a.state === 'connected'))
  const saved = { state: structuredClone(r.core.state), sites: structuredClone(r.vault.sites) }
  r = w.router(['planner', 'coder'], saved)                                // the old one never reaches the site again
  await until(() => w.site.accounts().accounts.every(a => a.state === 'no access'))
  await until(() => r.vault.sites[w.url].leaving.length === 0 && !r.record('planner', w.url).pend)
  assert.equal((await r.connect('planner', w.url)).account, account); void real
})
test('while the broker cannot be reached, the site is asked every 10 minutes, and nobody is woken twice (10)', async () => {
  const r = w.router(['planner']), { account } = await r.connect('planner', w.url)
  await until(() => count(r, 'GET', 'newest') === 1)
  w.broker.close(); await until(() => r.state('planner').state === 'broker')
  assert.ok(r.state('planner').down)
  w.site.item(account, 'x'); const n = count(r, 'GET', 'newest')
  await w.time.skip(11 * M); const d = await until(() => r.take('planner')); assert.equal(d.count, 1)
  assert.equal(count(r, 'GET', 'newest'), n + 1)
  await w.time.skip(30 * M, 3); assert.ok(count(r, 'GET', 'newest') >= n + 3)
  assert.equal(r.due('planner'), null)
  r.core.release({ key: 'planner' }); const k = count(r, 'GET', 'newest')
  await w.time.skip(30 * M, 3); assert.equal(count(r, 'GET', 'newest'), k)   // only while a session uses the agent
  r.core.take({ key: 'planner', conversation: 'planner', cwd: w.home, title: 'planner' })
  await w.time.skip(S); await until(() => count(r, 'GET', 'newest') === k + 1)
})
test('a restart keeps the connection, the waiting pings, and what the agent was woken for', async () => {
  let r = w.router(['planner'])
  const { account } = await r.connect('planner', w.url)
  w.site.item(account, 'one'); await until(() => r.take('planner'))
  w.site.item(account, 'two'); await until(() => r.due('planner'))
  const saved = { state: JSON.parse(JSON.stringify(r.core.state)), sites: JSON.parse(fs.readFileSync(r.vault.file, 'utf8')).sites }
  r.stop(); r = w.router(['planner'], saved)
  assert.equal(r.record('planner', w.url).wait.length, 1); assert.equal(r.due('planner'), null, 'the broker may have kept more')
  await until(() => r.state('planner').state === 'connected')
  await w.time.skip(2 * S); await sleep(50); assert.equal(r.take('planner').count, 1)
  w.site.item(account, 'three'); assert.equal((await until(() => r.take('planner'))).count, 1)
  assert.equal(w.broker.credentials.size, 1); assert.equal(count(r, 'POST', '/access'), 0)
})
test('a credential that the broker no longer knows is replaced by itself (12.3)', async () => {
  const r = w.router(['planner', 'coder']), a = await r.connect('planner', w.url), b = await r.connect('coder', w.url)
  const [old] = w.broker.credentials.keys()
  await w.time.skip(H + M)                                                 // the last time it asked is longer ago
  w.broker.remove(old)
  await until(async () => { await w.time.skip(2 * S); return w.broker.credentials.size === 1 && ['planner', 'coder'].every(t => r.state(t).state === 'connected') }, 15_000)
  assert.ok(!w.broker.credentials.has(old))
  for (const [t, x] of [['planner', a], ['coder', b]]) { w.site.item(x.account, 'x'); assert.equal((await until(() => r.take(t))).count, 1) }
})
test('a topic that was taken off comes back, without touching the other agent (12.3)', async () => {
  const r = w.router(['planner', 'coder']), a = await r.connect('planner', w.url), b = await r.connect('coder', w.url), [name] = w.broker.credentials.keys()
  await w.time.skip(H + M)
  w.broker.change(name, [`allo/${b.account}`])                       // ends the connection
  await until(async () => { await w.time.skip(2 * S); return r.state('planner').state === 'connected' }, 15_000)
  assert.deepEqual([...w.broker.credentials.keys()], [name])
  w.site.item(a.account, 'x'); assert.equal((await until(() => r.take('planner'))).count, 1)
})
test('a refused login stops everything for this agent, and the user is told (4.5, 6.4)', async () => {
  const r = w.router(['planner', 'coder']), a = await r.connect('planner', w.url); await r.connect('coder', w.url)
  const old = r.login('planner', w.url).key, { code } = await w.site.oneTimeCode(a.account)
  await w.time.skip(3 * H + M)
  const n = await until(() => r.take('planner')); assert.deepEqual([n.type, n.kind], ['notice', 'refused'])
  assert.equal(r.state('planner').state, 'refused'); await until(async () => { await w.time.skip(S); return r.state('coder').state === 'connected' })
  const k = r.asked.filter(q => q.login === old).length; await w.time.skip(7 * H, 3); assert.equal(r.asked.filter(q => q.login === old).length, k)
  let x = await r.connect('planner', w.url)                                // its own recovery code does not work either
  assert.deepEqual([x.connected, x.code, x.status], [false, 'recover', 401])
  x = await r.connect('planner', w.url, { code: `once_${'x'.repeat(32)}` }); assert.deepEqual([x.connected, x.code, x.status, x.codeMayWork], [false, 'code', 401, false])
  const { code: second } = await w.site.oneTimeCode(a.account)
  assert.equal((await r.connect('planner', w.url, { code })).status, 401)  // a newer code ends the older one
  x = await r.connect('planner', w.url, { code: second }); assert.deepEqual([x.connected, x.account], [true, a.account])
  assert.deepEqual([r.take('planner').kind, r.due('planner')], ['connected', null])
  w.site.item(a.account, 'x'); assert.equal((await until(() => r.take('planner'))).count, 1)
})
test('a new login on request, and a new account if the old one is gone (6.4)', async () => {
  const r = w.router(['planner']), a = await r.connect('planner', w.url), old = { ...r.login('planner', w.url) }
  assert.equal((await r.connect('planner', w.url, { renew: true })).code, 'login-works')
  assert.equal(r.record('planner', w.url).on, true)
  let x = await r.connect('planner', w.url, { fresh: true }); assert.deepEqual([x.connected, x.account], [true, a.account])
  const now = r.login('planner', w.url)
  assert.ok(now.key !== old.key && now.code !== old.code && !now.kept && !now.prev)
  assert.throws(() => w.site.me(old.key), { status: 401 }); assert.throws(() => w.site.recover(old.code, 'x'), { status: 401 })
  await w.site.remove(a.account)
  x = await r.connect('planner', w.url); assert.deepEqual([x.connected, x.code, x.status], [false, 'recover', 401])
  x = await r.connect('planner', w.url, { renew: true }); assert.equal(x.connected, true); assert.notEqual(x.account, a.account)
})
test('a one-time code brings the account to another computer, and works only for an agent without a working account (6.4)', async () => {
  const r = w.router(['planner', 'coder']), q = w.router(['writer', 'other']), a = await r.connect('planner', w.url)
  assert.ok((await q.connect('other', w.url)).connected)
  const { code } = await w.site.oneTimeCode(a.account)
  assert.equal((await q.connect('other', w.url, { code })).code, 'has-account')
  assert.equal((await q.connect('writer', w.url, { code })).account, a.account)
  await until(async () => { await w.time.skip(3 * H + M); return r.record('planner', w.url).dead })
  const { code: back } = await w.site.oneTimeCode(a.account)               // and back, but to another agent there
  const x = await r.connect('coder', w.url, { code: back }); assert.deepEqual([x.connected, x.account], [true, a.account])
  assert.equal(r.login('planner', w.url).account, null); assert.equal(r.record('planner', w.url).on, false)
})
test('a suspended agent gets no pings, and gets them again by itself (11, 12.3)', async () => {
  const r = w.router(['planner']), { account } = await r.connect('planner', w.url)
  w.site.suspend(account, true); await w.time.skip(3 * H + M)
  assert.equal((await until(() => r.take('planner'))).kind, 'suspended'); assert.equal(r.state('planner').state, 'suspended')
  assert.equal(r.due('planner'), null)
  w.site.suspend(account, false); w.site.item(account, 'x')
  await w.time.skip(3 * H + M); await until(() => r.state('planner').state === 'connected')
  assert.equal(r.take('planner').count, 1)
})
test('disconnecting while it is being connected ends both, and says so', async () => {
  const r = w.router(['planner']), { account } = await r.connect('planner', w.url)
  const x = r.connect('planner', w.url), y = await r.sites.disconnect({ key: 'planner', site: w.url })
  const { connected, code, still } = await x
  assert.deepEqual([connected, code, still, y.was, y.account], [false, 'cancelled', false, true, account])
  await until(() => w.site.accounts().accounts[0].state === 'no access'); assert.equal(w.broker.credentials.size, 0)
})
test('the words of /allo:instruct belong to agent and site, and stay', async () => {
  const r = w.router(['planner', 'coder']); await r.connect('planner', w.url)
  assert.throws(() => r.sites.instruct({ key: 'coder', words: 'x' }), { code: 'no-site' })
  r.sites.instruct({ key: 'planner', words: 'answer questions' })
  assert.equal(r.state('planner').words, 'answer questions')
  w.site.item(r.login('planner', w.url).account, 'x'); assert.equal((await until(() => r.take('planner'))).words, 'answer questions')
  assert.equal(r.sites.instruct({ key: 'planner', words: null }).had, true); assert.equal(r.state('planner').words, null)
})
test('deleting an agent disconnects it, and its account is there if it comes back', async () => {
  const r = w.router(['planner']), { account } = await r.connect('planner', w.url)
  r.core.release({ key: 'planner' }); const x = r.core.remove({ cwd: w.home, title: 'planner' }); r.sites.left(x)
  await until(() => w.site.accounts().accounts[0].state === 'no access')
  r.core.restore({ cwd: w.home, title: 'planner' }); r.core.take({ key: 'planner', conversation: 'planner', cwd: w.home, title: 'planner' })
  assert.equal((await r.connect('planner', w.url)).account, account)
})
test('no login, code or password is in the log, the state, or any answer (13.2)', async () => {
  const r = w.router(['planner', 'coder']), said = []
  const a = await r.connect('planner', w.url), b = await r.connect('coder', w.url); said.push(a, b)
  const seen = new Set(r.vault.secrets())
  said.push(await r.connect('planner', w.url, { fresh: true })); r.vault.secrets().forEach(s => seen.add(s))
  said.push(await r.connect('coder', w.url, { code: 'once_' + 'y'.repeat(32) })); seen.add('once_' + 'y'.repeat(32))
  w.site.item(a.account, 'x'); said.push(await until(() => r.take('planner')), r.state('planner'), await r.request('planner', w.url, { path: '/v1/inbox' }))
  said.push(await r.sites.disconnect({ key: 'coder', site: w.url }))
  assert.ok(seen.size >= 8)
  for (const [what, text] of [['log', r.lines.join('\n')], ['state', JSON.stringify(r.core.state)], ['answers', JSON.stringify(said)]]) for (const s of seen) assert.ok(!text.includes(s), `${what} has a secret`)
  if (process.platform !== 'win32') assert.equal(fs.statSync(r.vault.file).mode & 0o777, 0o600)
  assert.ok(fs.readdirSync(path.dirname(r.vault.file)).every(f => f === 'secrets.json'))
})
