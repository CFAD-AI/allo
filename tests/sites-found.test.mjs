// What the four reviews of step 4 found, each as a test that failed before its correction. The site and the broker do
// exactly what the test says, in time that jumps. Numbers are sections of SITE-STANDARD.md.
import test from 'node:test'
import assert from 'node:assert/strict'
import { D, Small, H, M, S, cid, refuse, settle, url } from './small-world.mjs'
import { siteStatus } from '../plugin/words.mjs'

const no = refuse(401, 'login_not_valid'), wait = s => [429, { error: { code: 'slow_down' } }, s]
const connected = async (...titles) => { const w = new Small(titles); for (const t of titles) assert.ok((await w.connect(t)).connected); await w.clock.run(H + M); return w }
const site = w => w.sites.sites.get(url)

test('forgetting an agent while the topics are subscribed again does not end the broker connection for good (12.2)', async () => {
  const w = await connected('a', 'b', 'c'); let n = 0
  const ok = w.broker.subscribe; w.broker.subscribe = t => { if (!n++) w.sites.disconnect({ key: 'b', site: url, forget: true }); return t === 'allo/null' ? 'refused' : ok(t) }
  w.cut(); await w.clock.run(M); w.broker.subscribe = ok; w.cut(); await w.clock.run(M)
  assert.deepEqual([w.state('a'), w.state('c')], ['connected', 'connected']); assert.ok(!w.log.some(l => /error/.test(l)), w.log.find(l => /error/.test(l)))
})
test('an error in the work with the broker does not end it for good', async () => {
  const w = await connected('a'); let n = 0; const ok = w.broker.signIn; w.broker.signIn = c => { if (!n++) throw new Error('unexpected'); return ok(c) }
  w.cut(); await w.clock.run(3 * M); assert.equal(w.state('a'), 'connected'); assert.ok(w.log.some(l => /unexpected/.test(l)))
})
test('a late refusal of the old login does not touch the new one (4.5)', async () => {
  const w = await connected('a'), old = w.login('a').key, ok = w.site.newest; let go
  w.site.newest = l => l === old ? new Promise(r => { go = () => r(no) }) : ok(l)
  await w.clock.run(3 * H); assert.ok(go); const x = await w.connect('a', { fresh: true }); assert.ok(x.connected); go(); await w.clock.run(M)
  assert.equal(w.state('a'), 'connected'); assert.equal(w.core.due('a'), null)
})
test('a site that asks to wait is asked again after that time, by one question only, and the user is told in the end (4.5)', async () => {
  const w = await connected('a'); w.broker.signIn = () => ({ why: 'time' }); w.cut(); w.site.newest = () => wait(3600); await w.clock.run(H + M)
  let t = w.clock.t; await w.clock.run(12 * H); assert.ok(w.count('newest', t) <= 13, `${w.count('newest', t)} questions in 12 hours`); assert.equal(w.core.due('a').kind, 'fault')
  w.site.newest = () => wait(1); t = w.clock.t; await w.clock.run(12 * H); assert.ok(w.count('newest', t) <= 13 * 60, `${w.count('newest', t)} questions in 12 hours`)
})
test('a long wait of one agent does not hold up the others when the credential was refused (4.5, 12.3)', async () => {
  const w = await connected('a', 'b'); for (const k of ['a', 'b']) w.core.release({ key: k })
  const ok = w.site.access, first = w.login('a').key; w.site.access = (l, b) => l === first ? wait(86_400) : ok(l, b)
  w.broker.signIn = c => c.client_id === cid(1) ? { code: 4 } : {}; w.cut(); await w.clock.run(3 * H); assert.equal(w.state('b'), 'connected')
  const n = w.asked.filter(q => q.login === first && q.what === 'access').length; assert.ok(n <= 2, `${n} requests of the one that has to wait`)
})
test('two agents that are connected together get one credential, also if the site asks both to wait (7.3)', async () => {
  const w = new Small(['a', 'b']), ok = w.site.access; let n = 0; w.site.access = (l, b) => n++ < 2 ? wait(2) : ok(l, b); const got = []
  for (const t of ['a', 'b']) w.sites.connect({ key: t, site: url }).then(x => got.push(x.connected)); await w.clock.run(29 * S)
  assert.deepEqual(got, [true, true]); assert.equal(w.creds, 1)
})
test('a site that moves to an unknown version of the standard: no connecting, and the user is told (14)', async () => {
  const w = await connected('a'), n = w.accounts; w.site.description = () => [200, { allo: 2 }]; await w.clock.run(4 * H)
  assert.equal(w.core.due('a').kind, 'version'); const b = new Small([], w); b.core.create({ key: 'b', conversation: 'b', cwd: '/', title: 'b' })
  const x = await b.connect('b', {}, 20 * S); assert.deepEqual([x.connected, x.code, x.why], [false, 'site', 'version']); assert.equal(b.accounts, 0); assert.equal(w.accounts, n)
})
test('after an unknown version the older copy is not used again, whatever comes next, also over a restart (5.1, 14)', async () => {
  for (const later of [[500, {}], [404, {}], 'unreachable', [200, { allo: 1 }], wait(60)]) for (const again of [false, true]) {
    let w = await connected('a'); w.site.description = () => [200, { allo: 2 }]; await w.clock.run(3 * H); w.site.description = () => later; if (again) w = w.restart()
    let said; const t = w.clock.t; await w.clock.run(4 * H); w.sites.request({ key: 'a', site: url, path: '/x' }).catch(e => { said = e.code }); await w.clock.run(M); assert.equal(said, 'no-description')
    w.core.create({ key: 'b', conversation: 'b', cwd: '/', title: 'b' }); assert.equal((await w.connect('b', {}, 30 * S))?.connected, false); w.sites.disconnect({ key: 'a', site: url }); await w.clock.run(2 * H)
    assert.deepEqual([...new Set(w.asked.filter(q => q.t >= t).map(q => q.what))], ['description']); assert.equal(w.accounts, again ? 0 : 1)
    w.site.description = () => [200, { allo: 1, ...D }]; await w.clock.run(H + M); assert.equal(w.count('disconnect', t), 1)
  }
})
test('an unknown version is told once, also after another fault, and as soon as an agent\'s own request finds it (14)', async () => {
  let w = await connected('a'); w.site.newest = () => [404, {}]; await w.clock.run(3 * H); let d = w.core.due('a'); assert.equal(d.kind, 'fault'); w.core.delivered('a', d)
  w.site.description = () => [200, { allo: 2 }]; await w.clock.run(4 * H); d = w.core.due('a'); assert.equal(d?.kind, 'version'); w.core.delivered('a', d)
  w.site.description = () => [500, {}]; await w.clock.run(9 * H); w.site.description = () => [200, { allo: 2 }]; await w.clock.run(9 * H); assert.equal(w.core.due('a'), null)
  w = await connected('a'); w.site.description = () => [200, { allo: 2 }]; w.sites.request({ key: 'a', site: url, path: '/x' }).catch(e => { d = e.info }); await w.clock.run(S)
  assert.equal(d.why, 'version'); assert.equal(w.core.due('a')?.kind, 'version')
})
test('good answers to "anything new?" do not hide that restoring fails, nor let it be told again and again (4.5)', async () => {
  for (const status of [400, 500]) {
    const w = await connected('a'), ok = w.site.newest; let told = 0; w.site.access = () => [status, {}]; w.site.newest = l => (w.clock.t / M) % 60 < 12 ? [500, {}] : ok(l); w.broker.signIn = () => ({ code: 4 }); w.cut()
    for (let k = 0; k < 144; k++) { await w.clock.run(10 * M); const d = w.core.due('a'); if (d) { assert.equal(d.kind, 'fault'); told++; w.core.delivered('a', d) } }
    assert.equal(told, 1, `${status}: told ${told} times`)
  }
})
test('a fault is told once until it is over, also if restoring succeeds in between, and again if it follows an unknown version (4.5)', async () => {
  let w = await connected('a'), told = 0; const count = async (hours, f = () => {}) => { told = 0; for (let k = 0; k < hours * 6; k++) { f(k); await w.clock.run(10 * M); const d = w.core.due('a'); if (d) { told++; w.core.delivered('a', d) } } return told }
  w.site.newest = () => [404, {}]; let n = 0; const ok = w.broker.subscribe; w.broker.subscribe = t => n ? (n--, 'refused') : ok(t); assert.equal(await count(24, k => { if (k % 12 === 6) { n = 1; w.cut() } }), 1); assert.ok(w.count('access') > 3)
  w = await connected('a'); w.site.description = () => [200, { allo: 2 }]; assert.equal(await count(6), 1); w.site.description = () => [200, { allo: 1, ...D }]; w.site.newest = () => [500, {}]; assert.equal(await count(48), 1)
})
test('the faults of "anything new?" and of restoring are kept apart: each ends with its own good answer (4.5)', async () => {
  const count = async (w, hours, f = () => {}) => { let told = 0; for (let k = 0; k < hours * 6; k++) { f(k); await w.clock.run(10 * M); const d = w.core.due('a'); if (d) { told++; w.core.delivered('a', d) } } return told }
  const refuseOnce = w => { let n = 0; const ok = w.broker.subscribe; w.broker.subscribe = t => n ? (n--, 'refused') : ok(t); return () => { n = 1; w.cut() } }
  let w = await connected('a'), again = refuseOnce(w); const good = w.site.newest; w.site.newest = () => [500, {}]; await w.clock.run(2 * H); assert.ok(w.sites.status(w.agent('a'))[0].fault)
  w.core.release({ key: 'a' }); w.site.newest = good; again(); await w.clock.run(3 * H); assert.equal(w.sites.status(w.agent('a'))[0].fault, null)          // no session uses it
  w = await connected('a'); w.site.newest = () => [404, {}]; assert.equal(await count(w, 4), 1); w.site.description = () => [200, { allo: 2 }]; assert.equal(await count(w, 6), 1)
  w.site.description = () => [200, { allo: 1, ...D }]; w.sites.request({ key: 'a', site: url, path: '/x' }).catch(() => {}); assert.equal(await count(w, 12), 0)
  w = await connected('a'); again = refuseOnce(w); w.site.newest = () => [404, {}]; let bad = 0; const ok = w.site.access; w.site.access = (l, b) => bad ? (bad--, [400, {}]) : ok(l, b)
  assert.equal(await count(w, 48, k => { if (k % 24 === 6) { bad = 1; again() } }), 1); assert.ok(w.count('access') > 8)
})
test('once a site is back at a known version, an agent\'s own request ends the fault (14)', async () => {
  const w = await connected('a'), go = async () => { let x; w.sites.request({ key: 'a', site: url, path: '/x' }).then(() => { x = 'sent' }, e => { x = e.code }); await w.clock.run(10 * S); return x }
  w.site.description = () => [200, { allo: 2 }]; w.site.other = () => [200, {}]; assert.equal(await go(), 'no-description'); assert.ok(w.sites.status(w.agent('a'))[0].fault)
  w.site.description = () => [500, {}]; await w.clock.run(2 * M); assert.equal(await go(), 'no-description'); w.site.description = () => [200, { allo: 1, ...D }]; await w.clock.run(2 * M); assert.equal(await go(), 'sent'); assert.equal(w.sites.status(w.agent('a'))[0].fault, null)
})
test('after a 401 or 403 to an agent\'s own request the site is asked once, at most every 10 minutes for each agent (10)', async () => {
  for (const status of [401, 403]) {
    const w = await connected('a', 'b'); w.site.other = () => [status, {}]; const t = w.clock.t, go = async k => { w.sites.request({ key: k, site: url, path: '/x' }).catch(() => {}); await w.clock.run(M) }
    for (let k = 0; k < 9; k++) await go('a'); assert.equal(w.count('newest', t), 1); await go('b'); assert.equal(w.count('newest', t), 2); await w.clock.run(M); await go('a'); assert.equal(w.count('newest', t), 3)
  }
})
test('while a new credential cannot reach its broker, the site is asked every 10 minutes (10)', async () => {
  const w = await connected('a'); w.site.newest = () => [200, { newest: null, client_id: null }]; w.site.access = l => [201, w.credential(l)]; await w.clock.run(2 * H - 5 * M); assert.equal(w.creds, 1)
  w.broker.signIn = c => c.client_id === cid(1) ? {} : { why: 'time' }; await w.clock.run(6 * M); assert.equal(w.creds, 2); const t = w.clock.t; await w.clock.run(H + M); assert.ok(w.count('newest', t) >= 6, `${w.count('newest', t)}`)
})
test('if restoring fails at the site, the user is told: a refusal at once, a fault after an hour (4.5)', async () => {
  for (const [answer, soon] of [[refuse(400, 'bad'), true], [[500, {}], false]]) {
    const w = await connected('a'); w.site.access = () => answer; w.broker.signIn = () => ({ code: 4 }); w.cut(); await w.clock.run(M)
    assert.equal(w.core.due('a')?.kind, soon ? 'fault' : undefined); await w.clock.run(3 * H); assert.equal(w.core.due('a').kind, 'fault'); assert.ok(w.sites.status(w.agent('a'))[0].fault)
  }
})
test('a login that crosses the limit of a log line is taken out first, and odd ones too (13.2)', async () => {
  const w = await connected('a'), key = w.login('a').key; w.site.newest = () => [400, { error: { code: 'x', message: 'm'.repeat(200 - key.length + 5) + key } }]; await w.clock.run(3 * H)
  assert.ok(w.log.some(l => /m{100}/.test(l)) && !w.log.some(l => l.includes(key.slice(0, 12))))
  w.login('a').key = '$&(.*)[x]\\d+$1secret'; w.log.length = 0; w.sites.log(`before ${w.login('a').key} after`); assert.deepEqual(w.log, ['before (secret) after'])
})
test('a code that was used and is refused now: the new recovery code follows, and nobody is told that the old one may work (6.4)', async () => {
  const w = await connected('a'), first = w.login('a').code, ok = w.site.access; let n = 0; w.site.recover = (l, b) => b.recovery_code === first && n++ ? no : [200, w.account(1, `_v${n}${b.recovery_code === first ? '' : '_own'}`)]
  w.site.access = (l, b) => l === w.account(1, '_v1').api_key ? no : ok(l, b); const x = await w.connect('a', { fresh: true }, 10 * S)
  assert.ok(x.connected, JSON.stringify(x)); assert.match(w.login('a').key, /_own$/); assert.equal(w.count('recover'), 3)
  const v = new Small(['a']), code = `once_1_${'x'.repeat(20)}`; let k = 0; v.site.recover = () => k++ ? no : [200, v.account(1)]; v.site.access = () => no; const y = await v.connect('a', { code }, 10 * S)
  assert.equal(y.connected, false); assert.equal(y.codeMayWork, false); assert.equal(v.login('a').prev, null)
})
test('a restart in the middle of restoring does not repeat it within the hour (12.3)', async () => {
  let w = await connected('a'); w.site.newest = () => [200, { newest: null, client_id: null }]; w.site.access = () => new Promise(() => {}); await w.clock.run(2 * H); const n = w.count('access'); assert.equal(n, 2)
  let more = 0; for (let i = 0; i < 4; i++) { w = w.restart(); await w.clock.run(20 * S); more += w.count('access') } assert.equal(more, 0); await w.clock.run(H); assert.equal(w.count('access'), 1)
})
test('within the hour of a try that failed, also after a restart, the status names the command that restores the connection at once (12.3)', async () => {
  let w = await connected('a'); const says = () => siteStatus(w.sites.status(w.agent('a'))[0])
  w.site.newest = () => [200, { newest: null, client_id: null }]; w.site.access = () => [500, {}]; await w.clock.run(2 * H)
  w = w.restart(); Object.assign(w.site, w.usual); await w.clock.run(20 * S); assert.equal(w.count('access'), 0)   // the site is in order again
  assert.match(says(), /can take an hour\. To try at once, type \/allo:connect site\.example\.com\. Until then/)
  assert.ok((await w.connect('a', {}, 20 * S)).connected); assert.match(says(), /: connected\. /)
})
test('a new login ends the connection at the site: if the rest fails, it is restored soon, and the user is told the truth (6.2, 8)', async () => {
  const w = await connected('a'), ok = w.site.access; w.site.access = () => [503, { error: { code: 'pings_unavailable' } }]
  const x = await w.connect('a', { fresh: true }, 20 * S); assert.deepEqual([x.connected, x.still, x.trying], [false, true, true]); assert.notEqual(w.state('a'), 'connected')
  w.site.access = ok; await w.clock.run(H + M); assert.equal(w.state('a'), 'connected'); assert.ok(w.r('a').passed > w.clock.t - H - M)
  w.site.access = () => [500, {}]; const y = await w.connect('a', {}, 20 * S); assert.deepEqual([y.still, y.trying], [true, true])   // after a fault nobody knows
  await w.clock.run(H); w.site.access = () => [400, {}]; const v = await connected('a'); v.site.access = () => [400, {}]; const z = await v.connect('a', {}, 20 * S); assert.deepEqual([z.still, z.trying], [true, undefined]); assert.equal(v.state('a'), 'connected')   // nothing was lost here
})
test('the description: a short wait is kept, a fault is repeated after 1 and 5 seconds, a long wait is told (4.5)', async () => {
  for (const [first, times] of [[wait(2), 1], [[500, {}], 2]]) { const w = new Small(['a']), ok = w.site.description; let n = 0; w.site.description = () => n++ < times ? first : ok(); assert.ok((await w.connect('a', {}, 15 * S)).connected); assert.equal(n, times + 1) }
  const w = new Small(['a']); w.site.description = () => wait(600); const x = await w.connect('a'); assert.deepEqual([x.code, x.status, x.after], ['site', 429, 600])
})
test('there is time for the last question, even if everything before it was slow (8)', async () => {
  const w = new Small(['a']), ok = w.site.register; w.site.register = async (...x) => { await w.clock.sleep(9 * S); return ok(...x) }; w.site.test = async () => { await w.clock.sleep(4 * S); return [202, {}] }
  const x = await w.connect('a', {}, 31 * S); assert.ok(x.connected, JSON.stringify(x))
})
test('a full disk: nothing is lost, no ping counts as received before it is saved, and all goes on afterwards', async () => {
  const w = await connected('a'); let full = true, saved = null; const save = () => { if (full) throw new Error('ENOSPC'); saved = JSON.stringify(w.core.state) }; w.core.save = save; w.vault.save = () => { if (full) throw new Error('ENOSPC') }
  const m = { topic: `allo/${w.login('a').account}`, text: JSON.stringify({ event_id: 'e1', at: w.at() }), retain: false }, k = () => w.conns.at(-1)
  assert.throws(() => k().message(m), /ENOSPC/); assert.throws(() => k().message(m), /ENOSPC/)       // also the second time
  w.cut(); await w.clock.run(H); assert.equal(w.state('a'), 'connected'); assert.equal((await w.connect('a', { fresh: true })).code, 'failed')
  full = false; assert.equal(k().message(m), 0); assert.ok(saved.includes('"e1"')); await w.clock.run(M); assert.ok(!w.sites.file.behind && !w.sites.logins.behind)
  assert.ok((await w.connect('a')).connected); assert.equal(w.log.filter(l => /cannot save/.test(l)).length, 2)
})
test('a start with a full disk does not keep the sites from working later', async () => {
  let w = await connected('a'); w = w.restart(x => { x.core.save = () => { throw new Error('ENOSPC') } }); await w.clock.run(M); assert.equal(w.state('a'), 'connected')
})
test('an agent that was deleted while its sites could not be told is disconnected at the next start (11)', async () => {
  let w = await connected('a', 'b'); w.core.release({ key: 'a' }); w.core.remove({ key: 'b', cwd: '/', title: 'a' }); w = w.restart(); await w.clock.run(M)
  assert.equal(w.count('disconnect'), 1); assert.deepEqual([w.r('a').on, w.r('a').pend], [false, false]); assert.equal(w.state('b'), 'connected')
})
test('ended between its two files: a refused credential is still replaced, and a forgotten login is no refused one (6.4, 12.3)', async () => {
  let w = await connected('a'); w.core.release({ key: 'a' }); w.vault.sites[url].credential.refused = true; w.core.state.sites[url].turn = null; w = w.restart(); await w.clock.run(M); assert.equal(w.creds, 2); assert.equal(w.state('a'), 'connected')
  w.vault.sites[url].agents = {}; w.r('a').dead = true; w = w.restart(); await w.clock.run(M); assert.deepEqual([w.r('a').on, w.r('a').dead, w.core.due('a')], [false, false, null])
})
test('a clock that was days ahead does not delay the repair after a restart (12.3)', async () => {
  let w = await connected('a'); const c = w.vault.sites[url].credential; Object.assign(c, { refused: true, five: w.clock.t + 48 * H }); w.core.state.sites[url].turn = { at: w.clock.t + 48 * H, next: 0, agents: [w.agent('a').id] }
  w.core.release({ key: 'a' }); w = w.restart(); await w.clock.run(2 * H + M); assert.equal(w.creds, 2); assert.equal(w.state('a'), 'connected')
  let v = await connected('a'); v.vault.sites[url].credential.five = v.clock.t + 48 * H; v.broker.signIn = x => x.client_id === cid(1) ? { code: 5 } : {}; v = v.restart(); await v.clock.run(24 * H); assert.equal(v.creds, 1); await v.clock.run(2 * H); assert.equal(v.creds, 2); assert.equal(v.state('a'), 'connected')
})
test('forgetting an agent during its own request leaves no timer behind', async () => {
  const w = await connected('a', 'b'); w.site.other = async () => { await w.clock.sleep(S); return [403, {}] }; const p = w.sites.request({ key: 'a', site: url, path: '/x' }); await w.clock.run(100); w.sites.disconnect({ key: 'a', site: url, forget: true })
  await w.clock.run(9 * H); assert.equal((await p).status, 403); assert.ok(!w.log.some(l => /error/.test(l)), w.log.find(l => /error/.test(l)))
})
test('a flood of messages is slowed down (9.1)', async () => {
  const w = await connected('a'), waits = []; for (let i = 0; i < 100; i++) waits.push(w.conns.at(-1).message({ topic: 'x', text: 'x', retain: false }))
  assert.ok(waits.slice(0, 60).every(x => x === 0) && waits.slice(60).every(x => x >= 100)); await w.clock.run(M); assert.equal(w.conns.at(-1).message({ topic: 'x', text: 'x', retain: false }), 0)
})
test('one site cannot take all the times that an agent may be woken: the sites take turns', async () => {
  const w = await connected('a'), other = 'https://other.example.com'; w.agent('a').sites[other] = { on: true, account: 'x', wait: [], woken: [], last: null, unknown: [], passed: 0, tried: 0 }
  const got = []; for (let i = 0; i < 30; i++) { w.r('a').wait.push({ id: `e${i}`, at: i }); if (!w.agent('a').sites[other].wait.length) w.agent('a').sites[other].wait.push({ id: `o${i}`, at: w.clock.t }); const d = w.core.due('a'); if (d) { got.push(d.site); w.core.delivered('a', d) } await w.clock.run(M) }
  assert.equal(got.length, 10); assert.equal(got.filter(x => x === other).length, 5)
  assert.equal(w.core.status({ key: 'a', cwd: '/' }).agent.later, w.agent('a').wakes[0] + H)                     // /allo:status says until when they wait
})
test('no site can block the work at others by its choice of login (5.4)', async () => {
  const w = await connected('a'); w.vault.sites['https://bad.example'] = { credential: null, agents: { x: { account: 'y', key: 'application/problem+json', code: 'aaaaaaaaaaaaaaaaaaaaaaaaa' } }, leaving: [] }
  w.site.other = () => [200, { text: 'application/problem+json aaaaaaaaaaaaaaaaaaaaaaaaa' }]; const ask = async (path, more) => { const p = w.sites.request({ key: 'a', site: url, path, ...more }); p.catch(() => {}); await w.clock.run(S); return p }
  assert.ok((await ask('/x')).text); w.site.other = () => [200, { text: w.login('a').key }]; assert.equal((await ask('/x')).not, 'withheld')
  w.vault.sites['https://bad.example'].agents.x.key = 'key_4f8k2mq7x9ab4f8k2mq7'; w.site.other = () => [200, { text: 'key_4f8k2mq7x9ab4f8k2mq7' }]; assert.equal((await ask('/x')).not, 'withheld')   // a login of another site
  await assert.rejects(ask(`/x?key=${encodeURIComponent(w.login('a').key)}`), { code: 'secret' }); await assert.rejects(ask(`/x?key=${w.login('a').key.replace('k', '%6b')}`), { code: 'secret' })
})
test('the notice that the saved logins cannot be opened goes to every connected agent once, and ends by itself', async () => {
  const w = await connected('a', 'b'); w.core.create({ key: 'c', conversation: 'c', cwd: '/', title: 'c' }); w.core.trouble('locked'); w.core.trouble('locked')
  assert.deepEqual(['a', 'b', 'c'].map(t => (w.agent(t).notices ?? []).length), [1, 1, 0]); assert.equal(w.core.due('a').kind, 'locked'); w.core.trouble('locked', false); assert.equal(w.core.due('a'), null); await settle()
})
test('an agent that was tried a moment ago is not tried again for a refused credential before the hour is over (12.3)', async () => {
  const w = await connected('a'); w.core.release({ key: 'a' }); w.r('a').tried = w.clock.t - 10 * M; const n = w.count('access'); w.broker.signIn = c => c.client_id === cid(1) ? { code: 4 } : {}; w.cut()
  await w.clock.run(45 * M); assert.equal(w.count('access'), n); await w.clock.run(10 * M); assert.equal(w.count('access'), n + 1); assert.equal(w.state('a'), 'connected')
})
test('an account that a one-time code moves to another agent: the first one is told, and has none any more (6.4)', async () => {
  const w = await connected('a'), other = new Small(['a', 'b'], w); await other.clock.run(M); other.site.recover = () => [200, other.account(1, '_moved')]; other.core.state.agents[other.agent('a').id].sites[url].words = 'x'
  const x = await other.connect('b', { code: 'x'.repeat(30) }, 10 * S); assert.ok(x.connected); assert.equal(x.account, 'agt_1'); assert.equal(other.login('a').account, null)
  assert.deepEqual([other.r('a').on, other.r('a').words, other.core.due('a').kind], [false, undefined, 'moved'])
})
test('disconnecting removes what the agent was to be told about that site', async () => {
  const w = await connected('a'); w.site.newest = () => [404, {}]; await w.clock.run(3 * H); assert.equal(w.core.due('a').kind, 'fault'); w.sites.disconnect({ key: 'a', site: url }); await w.clock.run(M); assert.equal(w.core.due('a'), null)
})
test('a description that cannot be read is not asked for again with every request of an agent', async () => {
  const w = await connected('a'); w.site.other = () => [200, {}]; w.site.description = () => [404, {}]; await w.clock.run(H); const n = w.count('description')
  for (let i = 0; i < 9; i++) { w.sites.request({ key: 'a', site: url, path: '/x' }).catch(() => {}); await w.clock.run(5 * S) } assert.ok(w.count('description') <= n + 1); assert.equal(w.count('other'), 0)
})
test('a fault that is over is no longer in the status, and restoring that fails is told as well (4.5)', async () => {
  const w = await connected('a'), ok = w.site.access; w.site.newest = l => [200, { newest: null, client_id: w.lost ? null : w.current.get(l) }]; w.lost = true; w.site.access = () => [500, {}]; await w.clock.run(4 * H)
  assert.equal(w.core.due('a').kind, 'fault'); assert.ok(w.sites.status(w.agent('a'))[0].fault); w.site.access = (...x) => { w.lost = false; return ok(...x) }; await w.clock.run(2 * H); assert.deepEqual([w.state('a'), w.sites.status(w.agent('a'))[0].fault], ['connected', null])
})
test('an agent that has to wait asks for nothing else meanwhile, also if a session begins to use it (4.5)', async () => {
  const w = await connected('a'); const n = w.count('access'); w.site.newest = () => wait(5 * 3600); w.broker.signIn = () => ({ code: 4 }); w.cut(); await w.clock.run(5 * S); const t = w.clock.t
  for (let i = 0; i < 20; i++) { w.core.release({ key: 'a' }); await w.clock.run(M); w.core.take({ key: 'a', conversation: 'a', cwd: '/', title: 'a' }); await w.clock.run(5 * M) }
  assert.equal(w.count('access'), n); assert.equal(w.count('newest', t), 0)
})
test('the wish to disconnect is saved before anything else, so that an end of the program cannot undo it', async () => {
  for (const how of [{}, { forget: true }, { connecting: true }]) {
    const w = await connected('a'); if (how.connecting) { w.site.test = () => new Promise(() => {}); w.sites.connect({ key: 'a', site: url }); await w.clock.run(S) }
    let state = JSON.parse(JSON.stringify(w.core.state)); const seen = []; w.core.save = () => { state = JSON.parse(JSON.stringify(w.core.state)) }; w.vault.save = () => { const r = state.agents[w.agent('a').id].sites[url]; seen.push(!r || (!r.on && r.pend)) }
    w.sites.disconnect({ key: 'a', site: url, forget: how.forget }); await settle(); assert.ok(seen.length && seen.every(Boolean), JSON.stringify([how, seen]))
  }
})
test('if the test fails after the site has given access, the connection is restored at once (7.4, 8)', async () => {
  const w = await connected('a'), ok = w.site.test; w.site.test = () => [503, { error: { code: 'pings_unavailable' } }]; const x = await w.connect('a', {}, 10 * S); assert.deepEqual([x.connected, x.still, x.trying], [false, true, true])
  const n = w.count('test'); w.site.test = ok; await w.clock.run(H + M); assert.ok(w.count('test') > n); assert.equal(w.state('a'), 'connected')
})
test('the same item twice from the broker counts once, and a refusal says where the agent is connected', async () => {
  const w = await connected('a'), other = 'https://other.example.com'; w.ping('a', 'e1'); w.say(`allo/${w.login('a').account}`, { event_id: 'e1', at: w.at() }); assert.equal(w.core.due('a').count, 1)
  w.agent('a').sites[other] = { on: false, wait: [] }; await assert.rejects(w.sites.request({ key: 'a', site: other, path: '/x' }), e => e.code === 'not-connected' && e.info.sites[0] === url)
})
test('ended between its two files while it got a new login: it is not taken for a refused one (6.4)', async () => {
  let w = await connected('a'); Object.assign(w.r('a'), { dead: true, on: false, connecting: { began: false } }); w.login('a').prev = { code: 'x' }; w = w.restart(); await w.clock.run(M); assert.deepEqual([w.r('a').dead, w.count('disconnect')], [false, 1])
})
test('a site whose saved data is damaged does not keep the others from working', async () => {
  let w = await connected('a'); const bad = 'https://a.example', { vault: v, core: { state } } = w; v.sites = { [bad]: { credential: { client_id: 'x' }, agents: {}, leaving: [] }, ...v.sites }; state.sites = { [bad]: { held: null }, ...state.sites }; w.agent('a').sites[bad] = { on: true, wait: [] }
  w = w.restart(); await w.clock.run(M); assert.equal(w.sites.status(w.agent('a')).find(x => x.site === url).state, 'connected'); assert.ok(w.log.some(l => /a\.example cannot be used/.test(l)))
})
test('false pings, also repeated ones, cannot hide an item that the site has (10)', async () => {
  const w = await connected('a'), topic = `allo/${w.login('a').account}`, m = { event_id: 'false', at: '2030-01-01T00:00:00.000Z' }; w.say(topic, m); w.say(topic, m); w.core.delivered('a', w.core.due('a'))
  w.site.newest = l => [200, { newest: { event_id: 'real', at: w.at() }, client_id: w.current.get(l) }]; await w.clock.run(3 * H); assert.equal(w.core.due('a').items[0].id, 'real')
})
// ---- what the two re-checks found
test('a description that asks to wait, again and again, does not hold up anything (4.5, 5.1)', async () => {
  const w = await connected('a', 'b'); w.site.other = () => [200, {}]; w.site.description = () => wait(60); let said
  w.sites.request({ key: 'a', site: url, path: '/x' }).catch(e => { said = e.code }); await w.clock.run(S); assert.equal(said, 'no-description')
  const n = w.count('newest'), x = await w.connect('a', {}, 40 * S); assert.ok(x.connected); w.sites.disconnect({ key: 'b', site: url }); await w.clock.run(6 * H); assert.equal(w.count('disconnect'), 1); assert.ok(w.count('newest') > n)
})
test('short waits, asked for again and again, end after a minute in all: the next agent has its turn, and the user is told (4.5, 12.3)', async () => {
  for (const s of [1, 30, 60]) {
    const w = await connected('a', 'b'), [la] = [w.login('a').key], ok = w.site.access; w.core.release({ key: 'a' }); w.core.release({ key: 'b' }); await w.clock.run(H)
    w.site.access = (l, b) => l === la ? wait(s) : ok(l, b); w.broker.signIn = c => c.client_id === cid(1) ? { code: 4 } : {}; const t = w.clock.t; w.cut(); await w.clock.run(2 * H + 10 * M)
    assert.equal(w.state('b'), 'connected', `${s}`); await w.clock.run(3 * H); assert.ok(w.asked.filter(q => q.what === 'access' && q.login === la && q.t >= t).length <= 7 * 61); assert.equal(w.agent('a').notices?.[0]?.kind, 'fault')
  }
  const w = await connected('a'), n = w.count('recover'); w.site.recover = () => wait(1); const x = await w.connect('a', { fresh: true }, 40 * S); assert.deepEqual([x.connected, x.still], [false, true]); assert.ok(w.count('recover') - n <= 31)
})
test('the answer to "access" is lost: the connection counts as ended, and is restored (7.4)', async () => {
  for (const lost of ['time', 'closed']) {
    const w = await connected('a'), ok = w.site.access; w.site.access = l => { w.current.delete(l); return lost }; const x = await w.connect('a', {}, 31 * S)
    assert.deepEqual([x.connected, x.still, x.trying], [false, true, true], lost); assert.notEqual(w.state('a'), 'connected'); w.site.access = ok; await w.clock.run(H); assert.equal(w.state('a'), 'connected'); assert.ok(w.r('a').passed > w.clock.t - H)
  }
})
test('the answer to a new login is lost: the user is not told that all is as before, and learns soon if the login has ended (6.2)', async () => {
  const w = await connected('a'); w.site.recover = () => 'time'; w.site.newest = () => no; const x = await w.connect('a', { fresh: true }, 31 * S)
  assert.deepEqual([x.connected, x.still, x.trying], [false, true, true]); await w.clock.run(H); assert.equal(w.core.due('a').kind, 'refused')
})
test('a new login that cannot be saved: the connection counts as ended, and is restored', async () => {
  const w = await connected('a'), save = w.vault.save; let n = 0
  w.vault.save = () => { if (w.vault.sites[url].agents[w.agent('a').id].key.endsWith('_new') && !n++) throw new Error('disk full'); save() }
  const x = await w.connect('a', { fresh: true }, 31 * S); assert.ok(n); assert.deepEqual([x.connected, x.still, x.trying], [false, true, true]); await w.clock.run(H + M); assert.equal(w.state('a'), 'connected')
})
test('after a refused login nothing more is asked with it (4.5)', async () => {
  const w = await connected('a'), ok = w.site.newest; await w.clock.run(H); w.site.newest = l => [200, { newest: null, client_id: null }]; w.site.access = () => no; await w.clock.run(3 * H)
  assert.equal(w.r('a').dead, true); const i = w.asked.findIndex(q => q.what === 'access' && q.t > w.clock.t - 4 * H); assert.ok(i > 0); assert.deepEqual(w.asked.slice(i + 1).map(q => q.what), []); w.site.newest = ok
})
test('ended while a refused login was got back: the site is told that nobody is connected (6.4, 11)', async () => {
  let w = await connected('a'); Object.assign(w.r('a'), { on: false, dead: false, connecting: { began: true } }); w = w.restart(); await w.clock.run(M); assert.deepEqual([w.count('disconnect'), w.state('a')], [1, 'off'])
})
test('why the broker cannot be used is said as it is, and nothing untrue about the account', async () => {
  const { notConnected } = await import('../plugin/words.mjs'), say = r => notConnected({ site: url, title: 'a', account: 'agt_1', ...r })
  for (const [broker, words] of [['code 4', /refused the sign-in/], ['refused', /does not let this agent receive/], ['NOT_ALLOWED', /private network/], ['CERT_HAS_EXPIRED', /certificate .* not valid/], ['ECONNREFUSED', /cannot be reached/], [null, /cannot be reached/]]) assert.match(say({ code: 'broker', broker }), words)
  const w = new Small(['a']); w.broker.subscribe = () => 'refused'; assert.equal((await w.connect('a', {}, 40 * S)).broker, 'refused')
  for (const r of [{ code: 'code', status: 401, dead: true }, { code: 'register', status: 403, dead: true }]) assert.doesNotMatch(say(r), /will be used again/)
  assert.match(say({ code: 'site', status: 500 }), /agt_1\) stays, and will be used again/)
  assert.match(say({ code: 'code', status: 403 }), /enter the code again/); assert.match(say({ code: 'recover', status: 403, dead: true }), /When it has ended that, type/); for (const r of [{ code: 'code', status: 403 }, { code: 'recover', status: 403, dead: true }]) assert.doesNotMatch(say(r), /pings pause/)
})
// ---- what the last review found
test('nothing is sent for an attempt that has ended, also if a request is repeated because an address has changed (4.5, 5.1)', async () => {
  const w = await connected('a'), ok = w.site.access; let n = 0; w.site.access = () => { n++; w.site.description = () => new Promise(r => w.clock.later(40 * S, () => r([200, { allo: 1, ...D }]))); return [404, {}] }
  const x = await w.connect('a', {}, 31 * S); assert.deepEqual([x.connected, x.still, x.trying], [false, true, undefined]); await w.clock.run(M); assert.equal(n, 1); w.site.access = ok; assert.equal(w.state('a'), 'connected')
})
test('a broker that is slow is not said to refuse, and a certificate is blamed only if it is the reason', async () => {
  const { notConnected } = await import('../plugin/words.mjs'), { badCertificate } = await import('../plugin/router/web.mjs'), say = broker => notConnected({ site: url, title: 'a', account: 'agt_1', code: 'broker', broker })
  const w = new Small(['a']); w.broker.subscribe = () => 'closed'; const x = await w.connect('a', {}, 40 * S); assert.equal(x.broker, 'slow'); assert.match(say(x.broker), /did not answer in time/)
  for (const c of ['UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'DEPTH_ZERO_SELF_SIGNED_CERT', 'CERT_HAS_EXPIRED', 'ERR_TLS_CERT_ALTNAME_INVALID', 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY']) { assert.ok(badCertificate(c), c); assert.match(say(c), /certificate .* not valid/) }
  for (const c of ['ERR_SSL_WRONG_VERSION_NUMBER', 'ERR_SSL_TLSV1_ALERT_PROTOCOL_VERSION']) { assert.ok(!badCertificate(c), c); assert.match(say(c), /does not offer an encrypted connection/) }
})
test('an agent that has not seen the command is told that it is connected', async () => {
  const w = new Small(['a']); assert.ok((await w.connect('a', { unseen: true })).connected); assert.equal(w.core.due('a').kind, 'connected')
})

// ---- version 0.5.3: what the broker has kept comes one by one, and wakes the agent once
// Everything that wakes 'a' within that time, looked for as often as the program does: at each change and at each request.
async function wakes(w, ms) {
  const got = [], from = w.clock.t, look = () => { const d = w.core.due('a'); if (d) { got.push({ type: d.type, kind: d.kind, count: d.count, ms: w.clock.t - from }); w.core.delivered('a', d) } }
  w.sites.changed = look; look(); for (let t = 0; t < ms; t += 50) { await w.clock.run(50); look() }
  return got
}
// Three pings that the broker has kept: one comes with its answer to the sign-in, the others a little later. The site names the last as its newest.
const kept = (w, { slow = 20 } = {}) => {
  const at = [1, 2, 3].map(n => new Date(w.clock.t - 10 * M + n * S).toISOString()), topic = `allo/${w.login('a').account}`; let n = 0
  w.site.newest = l => [200, { newest: { event_id: 'k3', at: at[2] }, client_id: w.current.get(l) }]
  w.broker.signIn = async (c, message) => {
    await w.clock.sleep(slow); if (n++) return {}
    message({ topic, text: JSON.stringify({ event_id: 'k1', at: at[0] }), retain: false })
    for (const [i, ms] of [[2, 300], [3, 900]]) w.clock.later(ms, () => message({ topic, text: JSON.stringify({ event_id: `k${i}`, at: at[i - 1] }), retain: false }))
    return {}
  }
}
test('what the broker has kept wakes the agent once: after a restart, after a lost connection, and if the connection is slow', async () => {
  for (const [slow, most] of [[20, 3 * S], [900, 4 * S], [4 * S, 7 * S]]) {
    let w = await connected('a'); kept(w, { slow }); w = w.restart(); let got = await wakes(w, 20 * S)
    assert.deepEqual(got.map(g => [g.type, g.count]), [['ping', 3]], `restart, ${slow} ms: ${JSON.stringify(got)}`); assert.ok(got[0].ms <= most, `${got[0].ms}`)
    w = await connected('a'); kept(w, { slow }); w.cut(); got = await wakes(w, 20 * S)
    assert.deepEqual(got.map(g => [g.type, g.count]), [['ping', 3]], `lost connection, ${slow} ms: ${JSON.stringify(got)}`)
  }
})
test('what waited before a restart comes together with what the broker has kept', async () => {
  let w = await connected('a'); w.ping('a', 'before'); kept(w); w = w.restart(); const got = await wakes(w, 20 * S)
  assert.deepEqual(got.map(g => g.count), [4], JSON.stringify(got))
})
test('a hundred kept pings on a slow connection wake the agent once', async () => {
  // As the real broker: at most 16 on the way at a time, 250 ms there and back, and the program says how long to wait before the next one.
  let w = await connected('a'); const topic = `allo/${w.login('a').account}`, at = new Date(w.clock.t).toISOString(); let sent = false
  w.broker.signIn = async (c, message) => {
    const send = async () => { for (let i = 0; i < 100; i++) { if (i % 16 === 0) await w.clock.sleep(250); const ms = message({ topic, text: JSON.stringify({ event_id: `h${i}`, at }), retain: false }); if (ms) await w.clock.sleep(ms) } }
    if (!sent) { sent = true; void send() } return {}
  }
  w = w.restart(); const got = await wakes(w, 60 * S); assert.deepEqual(got.map(g => g.count), [100], JSON.stringify(got))
})
test('the internet is not there yet after a start: what waited comes together with what the broker has kept', async () => {
  for (const tries of [1, 3]) {
    let w = await connected('a'), n = 0; w.ping('a', 'before'); kept(w); const ok = w.broker.signIn; w.broker.signIn = (...x) => n++ < tries ? { why: 'ENOTFOUND' } : ok(...x)
    w = w.restart(); const got = await wakes(w, 60 * S); assert.deepEqual(got.map(g => g.count), [4], `${tries}: ${JSON.stringify(got)}`)
  }
  let w = await connected('a'); w.ping('a', 'before'); w.broker.signIn = () => ({ why: 'ENOTFOUND' }); w = w.restart(); const got = await wakes(w, 5 * M)
  assert.deepEqual(got.map(g => g.count), [1]); assert.ok(got[0].ms <= 13 * S, `${got[0].ms}`)
})
test('a ping is held back only then: not while connected, not with a new credential, and not if the broker cannot be reached', async () => {
  const at = w => new Date(w.clock.t).toISOString(), news = w => { const x = at(w); w.site.newest = l => [200, { newest: { event_id: 'n', at: x }, client_id: w.current.get(l) }] }
  let w = await connected('a'); w.clock.later(1000, () => w.ping('a', 'e1')); w.clock.later(1500, () => w.ping('a', 'e2'))
  let got = await wakes(w, 5 * S); assert.deepEqual(got.map(g => [g.count, g.ms]), [[1, 1000], [1, 1500]])
  w = new Small(['a']); assert.ok((await w.connect('a', {}, S)).connected); w.ping('a', 'e1'); got = await wakes(w, 5 * S); assert.deepEqual(got.map(g => [g.count, g.ms]), [[1, 0]], 'the first connection')
  w = await connected('a'); news(w); w.broker.signIn = () => ({ why: 'ECONNREFUSED' }); w = w.restart(); got = await wakes(w, 11 * M)   // the site is asked every 10 minutes (10)
  assert.deepEqual(got.map(g => g.count), [1]); assert.ok(got[0].ms <= 10 * M + S, `the broker refuses: ${got[0].ms}`)
  w = await connected('a'); news(w); w.broker.signIn = async () => { await w.clock.sleep(15 * S); return { why: 'time' } }; w = w.restart(); got = await wakes(w, 40 * S)
  assert.deepEqual(got.map(g => g.count), [1]); assert.ok(got[0].ms <= 11 * S, `the broker does not answer: ${got[0].ms}`)
})
test('many pings after a restart: the agent is woken in time, also while more and more come', async () => {
  let w = await connected('a'); w = w.restart(); let n = 0; const more = () => { w.ping('a', `m${++n}`); if (n < 100) w.clock.later(100, more) }; w.clock.later(100, more)
  const got = await wakes(w, 12 * S); assert.ok(got.length && got[0].ms <= 3 * S, JSON.stringify(got[0])); assert.equal(got.reduce((s, g) => s + g.count, w.r('a').wait.length), 100)
})
test('a connection that breaks again and again does not hold pings back for long', async () => {
  let w = await connected('a'); w.ping('a', 'before'); const ok = w.broker.signIn; w = w.restart(x => { x.broker.signIn = () => { x.clock.later(1000, () => x.cut()); return ok() } })
  const got = await wakes(w, 60 * S); assert.ok(w.signs.length > 20, `${w.signs.length} connections`); assert.deepEqual(got.map(g => g.count), [1]); assert.ok(got[0].ms <= 13 * S, `${got[0].ms}`)
})
test('a notice is told at once, also while pings are held back', async () => {
  let w = await connected('a'); kept(w); w = w.restart(x => { x.agent('a').notices = [{ site: url, kind: 'fault' }] }); const got = await wakes(w, 20 * S)
  assert.deepEqual(got.map(g => [g.type, g.count]), [['notice', undefined], ['ping', 3]]); assert.equal(got[0].ms, 0)
})
