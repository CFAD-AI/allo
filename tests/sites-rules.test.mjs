// Single rules of sites.mjs, with a site and a broker that do exactly what the test says, in time that jumps. Each test
// is here because without it a deliberate fault in the code went unnoticed. Numbers are sections of SITE-STANDARD.md.
import test from 'node:test'
import assert from 'node:assert/strict'
import { Small, H, M, S, cid, D, url } from './small-world.mjs'

test('a connection that cannot be made again is tried after 1, 2, 4 … seconds, and at least every minute (12.2)', async () => {
  const w = new Small(['a']); assert.ok((await w.connect('a')).connected); await w.clock.run(2 * M)
  w.broker.signIn = () => ({ why: 'time' }); w.signs = []; w.cut(); await w.clock.run(H)
  const gaps = w.signs.map((x, i) => Math.round((x.t - (w.signs[i - 1]?.t ?? x.t)) / S)); assert.deepEqual(gaps.slice(1, 8), [1, 2, 4, 8, 16, 32, 60]); assert.ok(gaps.slice(8).every(g => g === 60))
})
test('code 5 counts as refused only after 25 hours, code 4 at once (12.2)', async () => {
  const w = new Small(['a']); await w.connect('a'); await w.clock.run(H + M); const n = w.count('access')
  w.broker.signIn = () => ({ code: 5 }); w.cut(); await w.clock.run(24 * H + 50 * M); assert.equal(w.count('access'), n); assert.equal(w.state('a'), 'broker')
  w.broker.signIn = c => c.client_id === cid(1) ? { code: 5 } : {}; await w.clock.run(20 * M); assert.equal(w.count('access'), n + 1); assert.equal(w.state('a'), 'connected')
  const v = new Small(['a']); await v.connect('a'); await v.clock.run(H + M); v.broker.signIn = c => c.client_id === cid(1) ? { code: 4 } : {}; v.cut(); await v.clock.run(10 * S); assert.equal(v.state('a'), 'connected'); assert.equal(v.creds, 2)
})
test('a credential that stays refused is asked for once an hour, by one agent after another, also over a restart (12.3)', async () => {
  let w = new Small(['a', 'b', 'c']); for (const t of ['a', 'b', 'c']) { await w.connect(t); w.core.release({ key: t }) }; await w.clock.run(H + M)
  const from = w.clock.t; w.site.access = () => [503, { error: { code: 'pings_unavailable' } }]; w.broker.signIn = () => ({ code: 4 }); w.cut()
  await w.clock.run(3 * H); let l = w.asked.filter(q => q.what === 'access' && q.t >= from); assert.ok(l.length >= 3 && l.length <= 4, `${l.length}`); assert.equal(new Set(l.slice(0, 3).map(q => q.login)).size, 3); assert.ok(l.every((q, i) => !i || q.t - l[i - 1].t >= H))
  w = w.restart(); const t = w.clock.t; await w.clock.run(3 * H); l = w.asked.filter(q => q.what === 'access' && q.t >= t); assert.ok(l.length >= 2 && l.length <= 4, `${l.length} after the restart`)
})
test('a refused subscription is repaired, for this agent only (12.3)', async () => {
  const w = new Small(['a', 'b']); await w.connect('a'); await w.connect('b'); await w.clock.run(H + M)
  const topic = `allo/${w.login('a').account}`, n = w.count('access'); let bad = true; w.broker.subscribe = t => t === topic && bad ? 'refused' : 'ok'
  w.site.access = (l, b) => { bad = false; return [200, { topic: w.topic(l), credential: null, client_id: w.current.get(b.known_agent_key) }] }
  w.site.newest = l => [200, { newest: null, client_id: w.current.get(l) }]; w.core.release({ key: 'a' })
  w.cut(); await w.clock.run(M); assert.equal(w.count('access'), n + 1); assert.equal(w.asked.findLast(q => q.what === 'access').login, w.login('a').key); assert.equal(w.r('b').tried, 0)
})
test('while an account is suspended its topic is not subscribed, and no ping of it counts (11)', async () => {
  const w = new Small(['a', 'b']); await w.connect('a'); await w.connect('b'); const topic = `allo/${w.login('a').account}`, key = w.login('a').key, ok = w.site.newest
  w.site.newest = l => l === key ? [403, { error: { code: 'suspended' } }] : ok(l); await w.clock.run(3 * H + M)
  assert.equal(w.state('a'), 'suspended'); assert.deepEqual(w.subs.at(-1), ['-', topic]); w.subs = []; w.cut(); await w.clock.run(M); assert.ok(w.subs.length && !w.subs.some(x => x[0] === '+' && x[1] === topic))
})
test('a message counts only for an agent that is connected with this credential (9.1)', async () => {
  const w = new Small(['a']); await w.connect('a'); const k = w.conns.at(-1), topic = `allo/${w.login('a').account}`, m = id => k.message({ topic, text: JSON.stringify({ event_id: id, at: w.at() }), retain: false })
  m('e1'); assert.equal(w.r('a').wait.length, 1); w.r('a').on = false; m('e2'); assert.equal(w.r('a').wait.length, 1); w.r('a').on = true; w.vault.sites[url].credential.agents = []; m('e3'); assert.equal(w.r('a').wait.length, 1)
})
test('an item that is older than the last one read is not new, and the same item from both ways counts once (10)', async () => {
  const w = new Small(['a']); await w.connect('a'); w.ping('a', 'e1'); const at = w.at(); let item = { event_id: 'e1', at }
  w.site.newest = l => [200, { newest: item, client_id: w.current.get(l) }]; await w.clock.run(3 * H + M); assert.equal(w.r('a').wait.length, 1); w.ping('a', 'e1b')
  const d = w.core.due('a'); assert.equal(d.count, 2); w.core.delivered('a', d); await w.clock.run(3 * H + M); assert.equal(w.core.due('a'), null)
  item = { event_id: 'e0', at: new Date(Date.parse(at) - 1000).toISOString() }; await w.clock.run(3 * H + M); assert.equal(w.core.due('a'), null)
  item = { event_id: 'e2', at: w.at() }; await w.clock.run(3 * H + M); assert.equal(w.core.due('a').count, 1)
})
test('a refusal of an older login does not end the new one (6.4)', async () => {
  const w = new Small(['a']); await w.connect('a'); const ok = w.site.newest, old = w.login('a').key; let go
  w.site.newest = l => l === old ? new Promise(r => { go = () => r([401, { error: { code: 'login_not_valid' } }]) }) : ok(l)
  await w.clock.run(3 * H + M); assert.ok(go); w.vault.sites[url].agents[w.agent('a').id].account = 'agt_other'; go(); await w.clock.run(S); assert.ok(!w.r('a').dead)
})
test('a site without an answer is told after an hour, a wrong answer at once, each once', async () => {
  const w = new Small(['a']); await w.connect('a'); w.broker.signIn = () => ({ why: 'time' }); w.cut(); w.site.newest = () => 'unreachable'
  await w.clock.run(40 * M); assert.equal(w.core.due('a'), null); assert.ok(w.sites.status(w.agent('a'))[0].fault); await w.clock.run(50 * M); const d = w.core.due('a'); assert.equal(d.kind, 'fault'); w.core.delivered('a', d); await w.clock.run(5 * H); assert.equal(w.core.due('a'), null)
  const v = new Small(['a']); await v.connect('a'); v.site.newest = () => [404, {}]; await v.clock.run(3 * H + M); assert.equal(v.core.due('a').kind, 'fault')
})
test('requests that change nothing twice are repeated after 1 and 5 seconds, registering never (4.4)', async () => {
  const w = new Small(['a']); let n = 0; const ok = w.site.access; w.site.access = (l, b) => n++ < 2 ? [500, {}] : ok(l, b); assert.ok((await w.connect('a', {}, 10 * S)).connected)
  const t = w.asked.filter(q => q.what === 'access').map(q => q.t); assert.deepEqual([t.length, Math.round((t[1] - t[0]) / S), Math.round((t[2] - t[1]) / S)], [3, 1, 5])
  const v = new Small(['a']); v.site.register = () => 'unreachable'; assert.equal((await v.connect('a', {}, 20 * S)).connected, false); assert.equal(v.count('register'), 1)
})
test('answers about access that do not fit are not used: 200 without having asked for it, or another credential (7.3)', async () => {
  const w = new Small(['a']); w.site.access = l => [200, { topic: w.topic(l), credential: null, client_id: cid(9) }]; let x = await w.connect('a', {}, 15 * S); assert.deepEqual([x.connected, x.code, x.why], [false, 'access', 'answer'])
  const v = new Small(['a', 'b']); await v.connect('a'); const ok = v.site.access; let k = 0; v.site.access = (l, b) => b.known_agent_key && !k++ ? [200, { topic: v.topic(l), credential: null, client_id: cid(77) }] : ok(l, b)
  x = await v.connect('b'); assert.ok(x.connected); assert.equal(v.creds, 2); assert.equal(v.vault.sites[url].credential.client_id, cid(2)); await v.clock.run(M); assert.equal(v.state('a'), 'connected')
})
test('if the site has lost the access before the test, it is asked for once more (8)', async () => {
  const w = new Small(['a']); let n = 0; const ok = w.site.test; w.site.test = l => n++ ? ok(l) : [409, { error: { code: 'no_access' } }]; assert.ok((await w.connect('a', {}, 15 * S)).connected); assert.equal(w.count('access'), 2)
})
test('a new login is saved before it is used, and an account that another agent has here is refused (6.1, 6.4)', async () => {
  const w = new Small(['a', 'b']); const ok = w.site.access; w.site.access = (l, b) => { assert.ok(w.saved.at(-1).includes(`"${l}"`), 'used before it was saved'); return ok(l, b) }; assert.ok((await w.connect('a')).connected); assert.ok((await w.connect('a', { fresh: true })).connected)
  w.accounts = 0; const x = await w.connect('b'); assert.deepEqual([x.connected, x.code, x.why], [false, 'register', 'answer']); assert.equal(w.login('a').account, 'agt_1')
})
test('if the program ended between its two files, what belongs to the old account does not stay (6.4)', async () => {
  const w = new Small(['a']); await w.connect('a'); w.ping('a', 'e1'); assert.equal(w.r('a').wait.length, 1)
  w.vault.sites[url].agents[w.agent('a').id] = { account: 'agt_5', key: 'key_5_secret', code: 'rec_5_secret' }; const v = w.restart(); assert.equal(v.r('a').account, 'agt_5'); assert.equal(v.r('a').wait.length, 0)
})
test('a site that always names a wrong credential is not asked without a pause (12.3)', async () => {
  const w = new Small(['a', 'b']); await w.connect('a'); const ok = w.site.access; w.site.access = (l, b) => b.known_agent_key ? [200, { topic: w.topic(l), credential: null, client_id: cid(77) }] : ok(l, b)
  await w.connect('b', {}, M); const t = w.clock.t; await w.clock.run(3 * H); assert.ok(w.count('access', t) <= 16, `${w.count('access', t)} requests in 3 hours`)
})
test('a connect that was cut off by the end of the program is taken back at the site (8)', async () => {
  let w = new Small(['a']); w.site.access = () => new Promise(() => {}); w.connect('a', {}, S); await w.clock.run(2 * S); assert.equal(w.accounts, 1); delete w.site.access; w = w.restart(); await w.clock.run(S)
  assert.equal(w.count('disconnect'), 1); assert.deepEqual([w.r('a').on, w.r('a').pend, w.login('a').account], [false, false, 'agt_1'])
})
test('after 404 the description is read again, and the request repeated once (5.1)', async () => {
  const w = new Small(['a']); await w.connect('a'); const ok = w.site.newest; let moved = false; w.site.description = () => { moved = true; return [200, { allo: 1, ...D }] }
  w.site.newest = l => moved ? ok(l) : [404, {}]; moved = false; w.sites.sites.get(url).s.description.at = w.clock.t + 3 * H - M; const t = w.clock.t; await w.clock.run(3 * H + M)
  assert.ok(moved); assert.equal(w.count('newest', t), 2); assert.equal(w.core.due('a'), null)
})
test('while connecting, a long wait that the site asks for is told at once (4.4, 8)', async () => {
  const w = new Small(['a']); w.site.register = () => [429, {}, 600]; const x = await w.connect('a', {}, 2 * S); assert.deepEqual([x.code, x.status, x.after], ['register', 429, 600])
})
test('with a new credential, the other agents follow at once (12.3, case 4)', async () => {
  const w = new Small(['a', 'b', 'c']); for (const t of ['a', 'b', 'c']) await w.connect(t); await w.clock.run(H + M); w.core.release({ key: 'b' }); w.core.release({ key: 'c' }); w.r('c').tried = w.clock.t   // also one that no session uses, and one that was tried a moment ago
  w.broker.signIn = c => c.client_id === cid(1) ? { code: 4 } : {}; w.cut(); await w.clock.run(M); assert.deepEqual(['a', 'b', 'c'].map(t => w.state(t)), ['connected', 'connected', 'connected']); assert.equal(w.creds, 2)
  await w.connect('a', { fresh: true }); assert.deepEqual(['a', 'b', 'c'].map(t => w.state(t)), ['connected', 'connected', 'connected'])
})
test('a connection that comes too late, for a credential given back meanwhile, is closed (11)', async () => {
  const w = new Small(['a']); let go; w.broker.signIn = () => new Promise(r => { go = () => r({}) }); w.connect('a', {}, S); await w.clock.run(2 * S); assert.ok(go)
  const p = w.sites.disconnect({ key: 'a', site: url }); go(); await w.clock.run(S); await p; assert.ok(w.conns.length && w.conns.every(k => !k.open)); assert.equal(w.vault.sites[url].credential, null)
})
test('a topic that could not be unsubscribed is unsubscribed at the next connection (11)', async () => {
  const w = new Small(['a', 'b']); await w.connect('a'); await w.connect('b'); const topic = `allo/${w.login('a').account}`; w.broker.signIn = () => ({ why: 'time' }); w.cut(); await w.clock.run(S)
  w.sites.disconnect({ key: 'a', site: url }); await w.clock.run(M); w.subs = []; w.broker.signIn = () => ({}); await w.clock.run(2 * M); assert.deepEqual(w.subs[0], ['-', topic]); assert.ok(!w.subs.some(x => x[0] === '+' && x[1] === topic)); assert.equal(w.state('b'), 'connected')
})
test('more than a thousand waiting items are counted, but not kept', async () => {
  const w = new Small(['a']); await w.connect('a'); for (let i = 0; i < 1200; i++) w.ping('a', `e${i}`); assert.equal(w.r('a').wait.length, 1000); assert.equal(w.core.due('a').count, 1200); assert.equal(w.sites.status(w.agent('a'))[0].waiting, 1200)
})
test('with a connection the site is asked every 3 hours only (10)', async () => {
  const w = new Small(['a']); await w.connect('a'); const t = w.clock.t + S; await w.clock.run(12 * H + M); assert.equal(w.count('newest', t), 4)
})
test('a client ID that this router had earlier is no sign of a stranger (12.3)', async () => {
  const w = new Small(['a']); await w.connect('a'); await w.clock.run(H + M); w.broker.signIn = c => c.client_id === cid(1) ? { code: 4 } : {}; w.site.newest = () => [200, { newest: null, client_id: cid(1) }]; w.cut(); await w.clock.run(9 * H); assert.equal(w.r('a').unknown.length, 0); assert.equal(w.core.due('a'), null)
})
test('a refused login: its topic is unsubscribed, and it vouches for no other agent (6.4, 7.3)', async () => {
  const w = new Small(['a', 'b', 'c']); await w.connect('a'); await w.connect('b'); const key = w.login('a').key, topic = `allo/${w.login('a').account}`, ok = w.site.newest; w.site.newest = l => l === key ? [401, { error: { code: 'login_not_valid' } }] : ok(l)
  await w.clock.run(3 * H + M); assert.equal(w.state('a'), 'refused'); assert.ok(w.subs.some(x => x[0] === '-' && x[1] === topic)); const t = w.clock.t; await w.connect('c'); assert.ok(w.asked.filter(q => q.t >= t && q.what === 'access').every(q => q.body.known_agent_key !== key))
})
test('while one agent waits for access, another can still get it (4.4, 7.6)', async () => {
  const w = new Small(['a', 'b']); let n = 0; const ok = w.site.access; w.site.access = (l, b) => n++ ? ok(l, b) : [429, {}, 15]; let a; w.sites.connect({ key: 'a', site: url }).then(x => { a = x }); await w.clock.run(S)
  assert.ok((await w.connect('b')).connected); assert.equal(a, undefined); await w.clock.run(20 * S); assert.ok(a.connected); assert.equal(w.creds, 1)
})
test('if the test message is lost, but the site names this connection, it counts as connected (8)', async () => {
  const w = new Small(['a']); await w.connect('a'); w.site.test = () => [202, {}]; assert.ok((await w.connect('a', {}, 25 * S)).connected)
  w.site.newest = () => [200, { newest: null, client_id: null }]; const x = await w.connect('a', {}, 29 * S); assert.deepEqual([x.connected, x.code], [false, 'test'])
})
test('if a late request has replaced the new login, the code that was used gives another one (6.4)', async () => {
  const w = new Small(['a']); await w.connect('a'); const ok = w.site.access; let n = 0; w.site.recover = (l, b) => { assert.equal(b.recovery_code, w.account(1).recovery_code); return [200, w.account(1, `_v${++n}`)] }
  w.site.access = (l, b) => l === w.account(1, '_v1').api_key ? [401, { error: { code: 'login_not_valid' } }] : ok(l, b); assert.ok((await w.connect('a', { fresh: true })).connected); assert.equal(w.login('a').key, w.account(1, '_v2').api_key)
})
test('a one-time code is saved before it is sent, and used again after a restart (6.4)', async () => {
  let w = new Small(['a']); w.site.recover = () => new Promise(() => {}); const code = 'once_1_' + 'x'.repeat(25); w.connect('a', { code }, S); await w.clock.run(S); assert.ok(w.saved.at(-1).includes(code)); w.site.recover = (l, b) => { assert.equal(b.recovery_code, code); return [200, w.account(7)] }
  w = w.restart(); await w.clock.run(S); const x = await w.connect('a'); assert.ok(x.connected); assert.equal(x.account, 'agt_7')
})
test('what a site writes into an error never brings a login into the log (13.2)', async () => {
  const w = new Small(['a']); await w.connect('a'); w.site.newest = l => [400, { error: { code: 'bad', message: `your login ${l} is odd` } }]; await w.clock.run(3 * H + M); assert.ok(w.log.some(l => l.includes('your login (secret) is odd'))); assert.ok(!w.log.join().includes(w.login('a').key))
})
test('a test that the site has accepted has 12 seconds of its own, also when a slow connection has used up the 30 (8)', async () => {
  // every request takes s: description, register, access and test are four of them before the test message is on its way
  const slowly = (w, s) => { for (const k of Object.keys(w.site)) { const f = w.site[k]; w.site[k] = async (...p) => { await w.clock.sleep(s); return f(...p) } } }
  const run = async w => { const t = w.clock.t; let x, at; w.sites.connect({ key: 'a', site: url }).then(y => { x = y; at = w.clock.t - t }); await w.clock.run(M)
    return { x, at, accepted: w.asked.find(q => q.what === 'test') ? w.asked.find(q => q.what === 'test').t - t + 7 * S + 20 : null } }
  let w = new Small(['a']); slowly(w, 7 * S)
  let r = await run(w); assert.equal(r.x.connected, true); assert.ok(r.accepted > 27 * S && r.at > 30 * S && r.at < r.accepted + 12 * S, `accepted after ${r.accepted} ms, connected after ${r.at} ms`)
  // no test message at all: 12 seconds after the site accepted the test it is over, and the user is told
  w = new Small(['a']); slowly(w, 7 * S); w.site.test = async () => { await w.clock.sleep(7 * S); return [202, {}] }
  r = await run(w); assert.deepEqual([r.x.connected, r.x.code, r.x.step], [false, 'time', 'test']); assert.ok(Math.abs(r.at - r.accepted - 12 * S) < 100, `accepted after ${r.accepted} ms, ended after ${r.at} ms`)
  // a test that the site has not accepted within the 30 seconds gets no more time
  w = new Small(['a']); slowly(w, 9 * S)
  r = await run(w); assert.deepEqual([r.x.connected, r.x.code], [false, 'time']); assert.ok(Math.abs(r.at - 30 * S) < 100, `ended after ${r.at} ms`)
  // and a fast site keeps its 30 seconds: there the test's own time changes nothing
  w = new Small(['a']); w.site.access = async () => { await w.clock.sleep(40 * S); return [500, {}] }
  r = await run(w); assert.deepEqual([r.x.connected, r.x.code, r.x.step], [false, 'time', 'access']); assert.ok(Math.abs(r.at - 30 * S) < 100, `ended after ${r.at} ms`)
})
