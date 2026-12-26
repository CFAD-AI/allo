// Questions that came up while sites were built. The site and the
// broker do exactly what the test says, in time that jumps. Numbers are sections of SITE-STANDARD.md.
import test from 'node:test'
import assert from 'node:assert/strict'
import * as web from '../plugin/router/web.mjs'
import * as words from '../plugin/words.mjs'
import { run, secret } from '../plugin/commands.mjs'
import { D, Small, H, M, S, cid, refuse, url } from './small-world.mjs'

const no = refuse(401, 'login_not_valid'), full = refuse(409, 'credential_full')
const connected = async (...titles) => { const w = new Small(titles); for (const t of titles) assert.ok((await w.connect(t)).connected); await w.clock.run(H + M); return w }
// A site that offers to delete at once. w.gone: the logins of deleted accounts, which it refuses everywhere.
async function offering(...titles) {
  const w = await connected(...titles); w.gone = new Set(); w.lost = [{ name: 'to-dos', count: 12 }, { name: 'lists', count: 2 }]
  for (const k of ['newest', 'access', 'test', 'answer', 'disconnect']) { const ok = w.site[k]; w.site[k] = (l, b) => w.gone.has(l) ? no : ok(l, b) }
  w.site.description = () => [200, { allo: 1, ...D, delete: '/gone' }]
  w.site.other = w.erase = (l, b) => w.gone.has(l) ? no : b.confirm === true ? b.recovery_code !== Object.values(w.vault.sites[url].agents).find(v => v.key === l)?.code ? refuse(409, 'code_not_valid') : (w.gone.add(l), [200, { deleted: true }]) : [200, { deleted: false, lost: w.lost }]
  return w
}
// yes: with the number that the user was shown last
const erase = async (w, t, yes = false, ms = 31 * S) => { let x; w.sites.erase({ key: t, site: url, number: yes ? w.number ?? '0000' : undefined }).then(y => { x = y }, e => { x = { refused: e.code } }); await w.clock.run(ms); if (x?.number) w.number = x.number; return x }
const use = (w, t) => w.sites.sites.get(url).used(w.sites.sites.get(url).links.get(w.agent(t).id))   // a session begins to use it: "anything new?"
const sent = w => w.asked.filter(q => q.what === 'other').map(q => q.body)

test('a blocked network address costs no credential: code 5 for 24 hours changes nothing, and then all is as before (12.2)', async () => {
  let w = await connected('a', 'b'); const n = w.count('access'); w.broker.signIn = () => ({ code: 5 }); w.cut(); await w.clock.run(12 * H); w = w.restart(); await w.clock.run(12 * H)
  assert.equal(w.count('access') + n, n); w.broker.signIn = () => ({}); await w.clock.run(2 * M); assert.deepEqual([w.state('a'), w.state('b'), w.creds], ['connected', 'connected', 1])
  w.broker.signIn = () => ({ code: 5 }); w.cut(); await w.clock.run(24 * H); assert.equal(w.count('access'), 0)   // the 25 hours begin again
})
test('after a lost connection there is a random wait of up to a minute, but not at a start, and not while the user connects (12.2)', async () => {
  for (const chance of [0, .5, .999]) {
    const w = await connected('a'); w.chance = chance; w.signs = []; const t = w.clock.t; w.cut(); await w.clock.run(M + S); assert.equal(w.signs.length, 1); assert.ok(Math.abs(w.signs[0].t - t - chance * M) < 100)
  }
  let w = await connected('a'); w.chance = .999; w.signs = []; let t = w.clock.t; w.cut(); await w.clock.run(5 * S); assert.equal(w.signs.length, 0); w.core.create({ key: 'b', conversation: 'b', cwd: '/', title: 'b' })
  assert.ok((await w.connect('b', {}, 3 * S)).connected); assert.ok(w.signs[0].t - t < 6 * S)
  w = await connected('a'); w.chance = .999; w = w.restart(); w.chance = .999; await w.clock.run(S); assert.equal(w.state('a'), 'connected')
  // lost in the middle of connecting: the intervals of 1, 2, 4 seconds, and never without a pause
  w = new Small(['a']); w.chance = .999; let n = 0; w.broker.subscribe = () => { if (n++ < 2) w.cut(); return 'ok' }; w.signs = []; assert.ok((await w.connect('a', {}, 20 * S)).connected); assert.ok(w.signs.length === 3 && w.signs[2].t - w.signs[0].t >= 3 * S)
})
test('a broker that ends each connection at once is not asked without a pause, also while the user connects (12.2)', async () => {
  const w = new Small(['a']); w.broker.subscribe = () => { w.cut(); return 'closed' }; assert.equal((await w.connect('a', {}, 31 * S)).connected, false); assert.ok(w.signs.length <= 6, `${w.signs.length} sign-ins in 30 seconds`)
})
test('restoring a connection waits longer than the random wait (12.3)', async () => {
  const w = await connected('a', 'b'); w.chance = .999; const ok = w.site.access; let n = 0
  w.site.access = (l, b) => { n++; w.cut(); return ok(l, b) }              // the broker closes the connection when a topic changes
  w.site.newest = () => n ? [200, { newest: null, client_id: cid(1) }] : [200, { newest: null, client_id: null }]; await w.clock.run(3 * H + 5 * M)
  assert.ok(n); assert.equal(w.r('a').due, null); assert.equal(w.state('a'), 'connected'); assert.equal(w.r('a').fault, undefined)
})
test('all agents ask at the same moment, with and without the broker, and each at least every 3 hours (10)', async () => {
  const w = await connected('a', 'b', 'c'), moments = from => { const l = w.asked.filter(q => q.what === 'newest' && q.t >= from).map(q => q.t), m = []; for (const t of l) if (!m.length || t - m.at(-1).t > S) m.push({ t, n: 1 }); else m.at(-1).n++; return m }
  let t = w.clock.t; await w.clock.run(24 * H); let m = moments(t); assert.ok(m.length >= 8 && m.length <= 9, `${m.length} moments in 24 hours`); assert.ok(m.every(x => x.n === 3)); assert.ok(m.every((x, i) => !i || x.t - m[i - 1].t <= 3 * H + S))
  w.broker.signIn = () => ({ why: 'time' }); w.cut(); t = w.clock.t; await w.clock.run(5 * H); m = moments(t); assert.ok(m.length >= 29 && m.length <= 30, `${m.length} moments in 5 hours`); assert.ok(m.every(x => x.n === 3))
  w.broker.signIn = () => ({}); await w.clock.run(2 * M); t = w.clock.t; await w.clock.run(2 * H + 50 * M); assert.equal(moments(t).length, 0)   // none of the 10-minute questions is left
  // one that a session begins to use, or that the site has asked to wait, comes back to the others
  w.core.release({ key: 'b' }); await w.clock.run(30 * M); w.core.take({ key: 'b', conversation: 'b', cwd: '/', title: 'b' }); await w.clock.run(M); const ok = w.site.newest, c = w.login('c').key
  w.site.newest = l => l === c ? [429, { error: { code: 'slow_down' } }, 1200] : ok(l); await w.clock.run(3 * H + M); w.site.newest = ok; await w.clock.run(3 * H + M); t = w.clock.t; await w.clock.run(12 * H); m = moments(t); assert.ok(m.length === 4 && m.every(x => x.n === 3), JSON.stringify(m))
})
test('no more agents on this credential: the user is told what to do, and no second credential is made (7.3)', async () => {
  const w = await connected('a'); w.core.create({ key: 'b', conversation: 'b', cwd: '/', title: 'b' }); const ok = w.site.access; w.site.access = (l, b) => b.known_agent_key ? full : ok(l, b)
  const x = await w.connect('b'); assert.deepEqual([x.connected, x.said, w.creds], [false, 'credential_full', 1]); assert.match(words.notConnected(x), /allows no more agents on the connection of this computer\. Disconnect another agent/)
  assert.equal(w.state('a'), 'connected')
  // while its connection is restored by itself: told once, with what to do
  const v = await connected('a', 'b'), was = v.site.access; v.site.access = (l, b) => b.known_agent_key ? full : was(l, b); v.current.delete(v.login('b').key); await v.clock.run(4 * H)
  const d = v.core.due('b'); assert.equal(d.kind, 'full'); assert.match(words.notice(d), /allows no more agents[\s\S]*\/allo:disconnect site\.example\.com in its session/); v.core.delivered('b', d); await v.clock.run(9 * H); assert.equal(v.core.due('b'), null)
  assert.equal(words.siteStatus(v.sites.status(v.agent('b'))[0]).includes('allows no more agents'), true)
  assert.equal(v.creds, 1); v.site.access = was; await v.clock.run(H + M); assert.equal(v.state('b'), 'connected'); assert.equal(v.r('b').fault, undefined)
})
test('deleting at once: first what is lost, and only then, with the number that the user was shown, the account and its login are gone (11.3)', async () => {
  const w = await offering('a', 'b'), { account, key, code } = w.login('a'); w.sites.instruct({ key: 'a', words: 'answer' })
  let x = await erase(w, 'a', true); assert.equal(x.code, 'asked', 'a number that was never shown'); assert.match(words.erased(x), /^That number does not count/); assert.equal((await erase(w, 'a')).code, 'asked', 'asked twice'); assert.deepEqual(sent(w), [{}, {}]); assert.equal(w.state('a'), 'connected')
  assert.match(words.erased(x), /agt_1[\s\S]*Deleted with it: 12 to-dos, 2 lists\.[\s\S]*let it remove that first/); assert.match(x.number, /^[1-9]\d{3}$/)
  x = await erase(w, 'a'); assert.ok(words.erased(x).includes(`within 10 minutes: /allo:disconnect site.example.com delete-now ${x.number}\n`)); assert.doesNotMatch(words.erased(x), /does not count/)
  const other = w.number === '1234' ? '4321' : '1234', real = w.number; w.number = other; x = await erase(w, 'a', true); assert.deepEqual([x.code, x.wrong], ['asked', true]); w.number = real === x.number ? '0000' : real; assert.equal((await erase(w, 'a', true)).code, 'asked', 'an earlier number')
  x = await erase(w, 'a', true); assert.deepEqual([x.code, x.account, x.words], ['deleted', account, true]); assert.deepEqual(sent(w), [{}, {}, {}, {}, {}, { confirm: true, recovery_code: code }]); assert.match(words.erased(x), /agt_1\) is deleted, and its login on this computer too/)
  assert.equal(w.agent('a').sites[url], undefined); assert.ok(!JSON.stringify(w.vault.sites).includes(key)); assert.ok(!w.conns.at(-1).topics.has(`allo/${account}`)); await w.clock.run(2 * H); assert.equal(w.core.due('a'), null)
  assert.equal(w.count('disconnect'), 0); assert.equal(w.asked.filter(q => q.login === key && q.t > w.clock.t - H).length, 0); assert.equal(w.state('b'), 'connected')
  assert.ok((await w.connect('a')).connected); assert.notEqual(w.login('a').account, account)
  await erase(w, 'b'); await erase(w, 'b', true); await erase(w, 'a'); await erase(w, 'a', true); assert.equal(w.vault.sites[url].credential, null)
})
test('each number is a new one, and a wrong one ends the number that was shown, also if the site does not answer (11.3)', async () => {
  const w = await offering('a'), all = new Set(); for (let i = 0; i < 8; i++) all.add((await erase(w, 'a')).number); assert.ok(all.size > 4)
  const real = w.number; w.site.other = () => 'unreachable'; w.number = real === '1000' ? '1001' : '1000'; assert.equal((await erase(w, 'a', true)).code, 'not-deleted')
  w.site.other = w.erase; w.number = real; assert.equal((await erase(w, 'a', true)).code, 'asked'); assert.equal(w.gone.size, 0)
})
test('the number counts for ten minutes, for this login only, and not after a restart (11.3)', async () => {
  let w = await offering('a'); await erase(w, 'a'); await w.clock.run(10 * M); assert.equal((await erase(w, 'a', true)).code, 'asked')
  assert.ok((await w.connect('a', { fresh: true })).connected); assert.equal((await erase(w, 'a', true)).code, 'asked')
  const { number } = w; w = w.restart(); w.gone = new Set(); w.number = number; await w.clock.run(M); assert.equal((await erase(w, 'a', true)).code, 'asked'); assert.ok(sent(w).every(b => !b.confirm))
})
test('a lost answer: the request is repeated, and a refused login then means that the account is gone (11.3)', async () => {
  let w = await offering('a'), n = 0; await erase(w, 'a'); w.site.other = async (l, b) => { const r = w.erase(l, b); return n++ ? r : 'unreachable' }
  assert.equal((await erase(w, 'a', true)).code, 'deleted'); assert.equal(n, 2)
  // no answer at all: the user is told that it is not known, within 30 seconds, and the next command finds out
  w = await offering('a'); await erase(w, 'a'); w.site.other = (l, b) => { w.erase(l, b); return 'time' }; const t = w.clock.t
  let x; w.sites.erase({ key: 'a', site: url, number: w.number }).then(y => { x = y; x.t = w.clock.t }); await w.clock.run(M); assert.equal(x.code, 'unsure'); assert.ok(x.t - t <= 30 * S); assert.match(words.erased(x), /does not know whether the account \(agt_1\) is deleted/)
  w.site.other = w.erase; const { code } = w.login('a'); for (const again of [true, false]) { const y = await erase(w, 'a', again); assert.equal(y.code, 'likely'); assert.match(words.erased(y), /most likely deleted[\s\S]*connect site\.example\.com[\s\S]*forget$/); assert.equal(w.login('a').code, code); assert.equal(w.state('a'), 'refused') }
  assert.equal(w.core.due('a'), null)
  // the site was only unreachable, and the account is there after all: a login that is refused much later does not mean "deleted"
  for (const back of [[200, { deleted: false, lost: [] }], refuse(409, 'code_not_valid'), refuse(403, 'suspended')]) { w = await offering('a'); await erase(w, 'a'); w.site.other = () => 'unreachable'; assert.equal((await erase(w, 'a', true)).code, 'unsure'); w.site.other = () => back; await erase(w, 'a', back[0] !== 200); assert.equal(w.r('a').gone, undefined); await w.clock.run(72 * H); w.site.other = () => no; const z = await erase(w, 'a'); assert.equal(z.code, 'not-deleted', `after ${back[0]}`); assert.match(words.erased(z), /^The site refuses the saved login of "a", so Allo cannot delete/); assert.ok(w.login('a').code) }
  // "anything new?" shows it as well
  w = await offering('a'); await erase(w, 'a'); w.site.other = () => 'time'; assert.equal((await erase(w, 'a', true)).code, 'unsure'); assert.equal(w.r('a').gone, true); await w.clock.run(3 * H + M); assert.equal(w.r('a').gone, undefined)
  // a clear answer after a lost one, in the same attempt
  for (const [answer, says] of [[refuse(409, 'code_not_valid'), /error 409/], [refuse(403, 'suspended'), /has suspended it/]]) { w = await offering('a'); await erase(w, 'a'); let k = 0; w.site.other = () => k++ ? answer : 'unreachable'; const z = await erase(w, 'a', true); assert.equal(z.code, 'not-deleted'); assert.match(words.erased(z), says); assert.equal(k, 2) }
  // nothing was sent: the certificate is wrong
  w = await offering('a'); await erase(w, 'a'); w.site.other = () => 'certificate'; const z = await erase(w, 'a', true); assert.equal(z.code, 'not-deleted'); assert.equal(w.r('a').gone, undefined)
  for (const [later, code] of [[[500, {}], 'unsure'], [[200, { deleted: false, lost: [] }], 'not-deleted'], [[200, {}], 'unsure']]) { w = await offering('a'); await erase(w, 'a'); w.site.other = () => later; assert.equal((await erase(w, 'a', true)).code, code); assert.equal(w.state('a'), 'connected') }
})
test('the router ends while the account is deleted: afterwards it says what is likely, and never that it was not deleted (11.3)', async () => {
  let w = await offering('a'); await erase(w, 'a'); w.site.other = (l, b) => { w.erase(l, b); return new Promise(() => {}) }
  void w.sites.erase({ key: 'a', site: url, number: w.number }).catch(() => {}); await w.clock.run(S); assert.equal(w.gone.size, 1)
  const { site, gone, erase: ask } = w; w = w.restart(); Object.assign(w, { site, gone, erase: ask }); w.site.other = (l, b) => gone.has(l) ? no : ask(l, b); await w.clock.run(3 * H + M)
  const d = w.core.due('a'); assert.equal(d.kind, 'gone'); assert.match(words.notice(d), /had asked to delete the account at once[\s\S]*most likely deleted[\s\S]*forget deletes the login/); assert.equal((await erase(w, 'a')).code, 'likely')
})
test('the login is refused, or the account suspended, while the deletion gets no answer: the user is told (4.5)', async () => {
  for (const [answer, kind, status] of [[no, 'gone', 'refused'], [refuse(403, 'suspended'), 'suspended', 'suspended']]) {
    const w = await offering('a'); await erase(w, 'a'); w.site.other = () => 'time'; w.site.newest = () => answer
    let x; w.sites.erase({ key: 'a', site: url, number: w.number }).then(y => { x = y }); await w.clock.run(S); w.sites.sites.get(url).used(w.sites.sites.get(url).links.get(w.agent('a').id)); await w.clock.run(M)
    assert.equal(x.code, 'unsure'); assert.equal(w.state('a'), status); assert.equal(w.core.due('a')?.kind, kind)
  }
})
test('deleting never takes longer than 30 seconds, whatever the site does (11.3)', async () => {
  const w = await offering('a'); await erase(w, 'a'); let n = 0; w.site.other = async () => { if (!n++) return [429, {}, 14]; await w.clock.sleep(9 * S); w.site.description = () => 'time'; return [404, {}] }
  const t = w.clock.t; let x; w.sites.erase({ key: 'a', site: url, number: w.number }).then(y => { x = y; x.t = w.clock.t }); await w.clock.run(2 * M); assert.ok(x.t - t <= 30 * S, `${(x.t - t) / S} s`)
})
test('what the site refuses is not deleted, and the user is told why (11.3)', async () => {
  for (const [answer, says, state] of [[no, /refuses the saved login/, 'refused'], [refuse(403, 'suspended'), /has suspended it/, 'suspended'], [[429, {}, 600], /asks to wait 10 minutes/, 'connected'], [refuse(409, 'busy'), /refused the request \(error 409\)/, 'connected'], ['unreachable', /cannot be reached/, 'connected'], [[200, { deleted: false, lost: [{ name: 'a <b>', count: 1 }] }], /does not understand/, 'connected']]) {
    const w = await offering('a'); w.site.other = () => answer; const x = await erase(w, 'a'); assert.equal(x.code, 'not-deleted'); if (answer !== no) assert.match(words.erased(x), /was not deleted\./); assert.match(words.erased(x), says); assert.equal(w.state('a'), state); assert.equal(w.core.due('a'), null); assert.ok(w.login('a').key)
  }
  const w = await connected('a'); let x = await erase(w, 'a'); assert.equal(x.code, 'not-offered'); assert.match(words.erased(x), /does not offer this[\s\S]*forget$/); assert.equal(w.count('other'), 0)
  w.site.description = () => 'unreachable'; await w.clock.run(H); x = await erase(w, 'a'); assert.equal(x.code, 'site'); assert.match(words.erased(x), /was not deleted\. The site cannot be reached/)
  const v = new Small(['a']); assert.equal((await erase(v, 'a')).refused, 'unknown-site')
})
test('an offer that is new at the site is found at once, and an agent that is disconnected can be deleted too (5.1, 11.3)', async () => {
  const w = await connected('a'); w.sites.request({ key: 'a', site: url, path: '/x' }).catch(() => {}); await w.clock.run(M); const n = w.count('description'); w.sites.request({ key: 'a', site: url, path: '/x' }).catch(() => {}); await w.clock.run(M); assert.equal(w.count('description'), n)   // it has a copy of a minute ago
  w.site.description = () => [200, { allo: 1, ...D, delete: '/gone' }]; w.site.other = (l, b) => [200, b.confirm ? { deleted: true } : { deleted: false, lost: [] }]
  w.sites.disconnect({ key: 'a', site: url }); await w.clock.run(M); const x = await erase(w, 'a'); assert.equal(x.code, 'asked'); assert.match(words.erased(x), /names nothing else/); assert.equal((await erase(w, 'a', true)).code, 'deleted'); assert.equal(w.agent('a').sites[url], undefined)
  // and an offer that has ended: nothing is sent to an address that is no longer named
  const v = await offering('a'); await erase(v, 'a'); v.site.description = () => [200, { allo: 1, ...D }]; v.site.other = () => [404, {}]; const m = sent(v).length; assert.equal((await erase(v, 'a', true)).code, 'not-deleted'); assert.equal(sent(v).length, m + 1); assert.equal(v.state('a'), 'connected')
})
test('nothing else happens to an agent while it is deleted, and nobody is told that its login is refused (11.3)', async () => {
  const w = await offering('a'); await erase(w, 'a'); let go; w.site.other = (l, b) => { w.erase(l, b); return new Promise(r => { go = () => r([200, { deleted: true }]) }) }
  let x; w.sites.erase({ key: 'a', site: url, number: w.number }).then(y => { x = y }); await w.clock.run(S)
  await assert.rejects(w.sites.connect({ key: 'a', site: url }), { code: 'connecting' }); await assert.rejects(w.sites.erase({ key: 'a', site: url }), { code: 'connecting' })
  w.sites.sites.get(url).used(w.sites.sites.get(url).links.get(w.agent('a').id)); await w.clock.run(S); assert.equal(w.r('a').dead, true); assert.equal(w.core.due('a'), null); go(); await w.clock.run(S); assert.equal(x.code, 'deleted'); assert.equal(w.core.due('a'), null)
  const v = await offering('a'); await erase(v, 'a'); v.site.other = async (l, b) => { const r = v.erase(l, b); v.sites.disconnect({ key: 'a', site: url, forget: true }); return r }; assert.equal((await erase(v, 'a', true)).code, 'deleted')
  const q = await offering('a'); await erase(q, 'a'); q.site.other = async () => { q.sites.disconnect({ key: 'a', site: url, forget: true }); return refuse(409, 'busy') }; assert.equal((await erase(q, 'a', true)).code, 'changed')
  const z = await offering('a'); await erase(z, 'a'); z.site.other = async () => { z.sites.disconnect({ key: 'a', site: url, forget: true }); return 'time' }; assert.equal((await erase(z, 'a', true)).code, 'unsure')
  // the account goes to another agent of this computer, with a one-time code, while the first one asks
  const u = await offering('a'); u.core.create({ key: 'b', conversation: 'b', cwd: '/', title: 'b' }); const ask = u.site.other; u.site.other = async (l, b) => { const r = ask(l, b); await u.clock.sleep(5 * S); return r }; let y; u.sites.erase({ key: 'a', site: url }).then(z => { y = z }); await u.clock.run(S)
  u.sites.connect({ key: 'b', site: url, code: `once_1_${'c'.repeat(30)}` }); await u.clock.run(20 * S); assert.equal(u.login('b').account, 'agt_1'); assert.equal(y.code, 'changed'); assert.match(words.erased(y), /nothing was deleted/); assert.equal(u.state('b'), 'connected')
  // suspended while it is asked: the user is told by the answer, and not a second time
  const s = await offering('a'); await erase(s, 'a'); s.site.other = async () => { await s.clock.sleep(5 * S); return refuse(403, 'suspended') }; s.site.newest = () => refuse(403, 'suspended'); s.sites.erase({ key: 'a', site: url, yes: true }).then(z => { y = z }); await s.clock.run(S)
  s.sites.sites.get(url).used(s.sites.sites.get(url).links.get(s.agent('a').id)); await s.clock.run(20 * S); assert.equal(y.status, 403); assert.equal(s.state('a'), 'suspended'); assert.equal(s.core.due('a'), null)
})
test('the address for deleting: an own field, never open to an agent, and none that is not valid (5.1, 5.2)', () => {
  const d = { allo: 1, ...D }; assert.ok(!('delete' in web.readDescription(d).description)); assert.equal(web.readDescription({ ...d, delete: '/v1/gone' }).description.delete, '/v1/gone')
  for (const bad of ['v1', '', null, 7, '/a//b', 'https://x.example.com/', '/a?b']) assert.deepEqual(web.readDescription({ ...d, delete: bad }), { wrong: 'form' })
  const e = web.readDescription({ ...d, delete: '/v1/gone' }).description; for (const p of ['/v1/gone', '/v1/GONE', '/v1/gone/', '/v1/gone/x', '/v1/gone?confirm=true']) assert.equal(web.refusedAddress(e, p), 'login', p); assert.equal(web.refusedAddress(e, '/v1/gone2'), null)
  const { good } = web.REQUESTS.erase; for (const bad of [{}, { deleted: 'yes' }, { deleted: false }, { deleted: false, lost: {} }, { deleted: false, lost: Array(21).fill({ name: 'a', count: 1 }) }, { deleted: false, lost: [{ name: 'x'.repeat(41), count: 1 }] }, { deleted: false, lost: [{ name: 'a', count: -1 }] }, { deleted: false, lost: [{ name: 'a', count: 1.5 }] }, { deleted: false, lost: [{ name: 'a\nb', count: 1 }] }]) assert.ok(!good(bad), JSON.stringify(bad))
})
test('the user is told that the credential is full, also after another fault was told before (4.5)', async () => {
  const w = await connected('a', 'b'), ok = w.site.access; w.site.access = () => [500, {}]; w.current.delete(w.login('b').key); await w.clock.run(8 * H); const d = w.core.due('b'); assert.equal(d.kind, 'fault'); w.core.delivered('b', d)
  w.site.access = (l, b) => b.known_agent_key ? full : ok(l, b); await w.clock.run(4 * H); const e = w.core.due('b'); assert.equal(e?.kind, 'full'); w.core.delivered('b', e); await w.clock.run(9 * H); assert.equal(w.core.due('b'), null)
})
test('"deleted" is said only if the login was good before, and in the same attempt as the lost answer (11.3)', async () => {
  // somebody has replaced the login: the site has deleted nothing
  let w = await offering('a'); await erase(w, 'a'); w.site.newest = () => no; use(w, 'a'); await w.clock.run(S); assert.equal(w.state('a'), 'refused'); const { code } = w.login('a')
  let n = 0; w.site.other = () => n++ ? no : 'unreachable'; let x = await erase(w, 'a', true); assert.equal(x.code, 'not-deleted'); assert.match(words.erased(x), /^The site refuses the saved login/); assert.equal(w.login('a').code, code); assert.equal(w.r('a').gone, undefined)
  // a second attempt, also with a lost answer
  w = await offering('a'); await erase(w, 'a'); w.site.other = () => 'unreachable'; assert.equal((await erase(w, 'a', true)).code, 'unsure')
  w.site.other = w.erase; await erase(w, 'a'); w.r('a').gone = true; n = 0; w.site.other = () => n++ ? no : 'unreachable'; x = await erase(w, 'a', true); assert.equal(x.code, 'likely'); assert.ok(w.login('a').code)
})
test('after a lost answer, a description that cannot be read does not mean "not deleted" (11.3)', async () => {
  const w = await offering('a'); await erase(w, 'a'); w.site.other = (l, b) => { w.erase(l, b); return 'time' }; assert.equal((await erase(w, 'a', true)).code, 'unsure'); await w.clock.run(H)
  for (const k of Object.keys(w.site)) w.site[k] = () => 'time'
  w.sites.request({ key: 'a', site: url, path: '/x' }).catch(() => {}); await w.clock.run(S); assert.equal((await erase(w, 'a', false, 40 * S)).code, 'unsure'); assert.equal(w.r('a').gone, true)
  w.site.description = () => [200, { allo: 2 }]; await w.clock.run(2 * M); assert.equal((await erase(w, 'a')).code, 'unsure')
})
test('the number counts once, and not any more when the agent has got a prompt, which may hold it (11.3)', async () => {
  const w = await offering('a'); await erase(w, 'a'); let { number } = w; w.site.other = () => [500, {}]; assert.equal((await erase(w, 'a', true)).code, 'unsure'); w.site.other = w.erase; w.number = number; assert.equal((await erase(w, 'a', true)).code, 'asked'); assert.equal(w.gone.size, 0)
  ;({ number } = w); w.site.description = () => [200, { allo: 2 }]; w.sites.sites.get(url).s.description.at = 0; assert.equal((await erase(w, 'a', true)).code, 'site')
  w.site.description = () => [200, { allo: 1, ...D, delete: '/gone' }]; await w.clock.run(2 * M); w.number = number; assert.equal((await erase(w, 'a', true)).code, 'asked', 'used up, although nothing was sent')
  w.sites.read(w.agent('a').id); assert.equal((await erase(w, 'a', true)).code, 'asked'); assert.equal(w.gone.size, 0); assert.equal((await erase(w, 'a', true)).code, 'deleted')
  for (const p of ['delete-now', 'DELETE-NOW 1234', 'delete-now.', 'delete-now yes 1234', '1234', '"1234"', 'forget 1234', 'deletenow 1234']) assert.ok(secret(`/allo:disconnect a.example ${p}`), p)
  for (const p of ['', ' forget', ' 12345']) assert.ok(!secret(`/allo:disconnect a.example${p}`), p)
})
// the command, with the router of the test
const router = (w, t) => ({ ask: async (op, m) => { try { return { ok: true, ...op === 'status' ? { agent: w.sites.status(w.agent(t)), sites: [], behind: false } : await w.sites[op](m) } } catch (e) { return { ok: false, code: e.code, message: e.message, ...e.info } } } })
const type = async (w, args, r = router(w, 'a')) => { let x; run({ name: 'disconnect', args: [url.slice(8), ...args], rest: '' }, { key: 'a', cwd: '/' }, r).then(y => { x = y }, e => { x = { threw: e } }); await w.clock.run(40 * S); return x }
test('the command says what happened, also if the router ends right after it, and "forget" does not promise that the account is there', async () => {
  let w = await offering('a'); await erase(w, 'a'); let r = router(w, 'a'), ask = r.ask; r.ask = (op, m) => op === 'status' ? Promise.reject(new Error('The Allo router stopped.')) : ask(op, m)
  let x = await type(w, ['delete-now', w.number], r); assert.match(x.text, /is deleted, and its login on this computer too/); assert.equal(x.open, true)
  w = await offering('a'); x = await type(w, ['delete-now']); assert.match(x.text, /delete-now \d{4}\n/); assert.ok(!x.open)
  r = router(w, 'a'); r.ask = async () => { throw new Error('The Allo router stopped.') }; x = await type(w, ['delete-now', '1234'], r); assert.match(x.text ?? '', /does not know whether the account is deleted/)
  w.site.other = (l, b) => { w.erase(l, b); return 'time' }; await erase(w, 'a', true)
  w = await offering('a'); await erase(w, 'a'); w.site.other = (l, b) => { w.erase(l, b); return 'time' }; await erase(w, 'a', true); x = await type(w, ['forget']); assert.match(x.text, /saved login is deleted[\s\S]*The account \(agt_1\) may still exist at the site/)
  w = await offering('a'); x = await type(w, ['forget']); assert.match(x.text, /The account \(agt_1\) stays at the site/)
})
test('a suspension that follows a lost answer without an error code is told (4.5)', async () => {
  const w = await offering('a'); await erase(w, 'a'); let n = 0; w.site.other = () => n++ ? [403, {}] : 'unreachable'; w.site.newest = () => [403, {}]
  assert.equal((await erase(w, 'a', true)).code, 'unsure'); assert.equal(w.state('a'), 'suspended'); assert.equal(w.core.due('a')?.kind, 'suspended')
})
test('an answer to a question from before the deletion does not show that the account is still there (11.3)', async () => {
  const w = await offering('a'); await erase(w, 'a'); const ok = w.site.newest; w.site.newest = async l => { const r = ok(l); await w.clock.sleep(9 * S); return r }; use(w, 'a'); await w.clock.run(200); w.site.newest = ok
  w.site.other = (l, b) => { w.erase(l, b); return [500, {}] }; let x; w.sites.erase({ key: 'a', site: url, number: w.number }).then(y => { x = y }); await w.clock.run(8 * S); assert.equal(x.code, 'unsure'); await w.clock.run(3 * S); assert.equal(w.r('a').gone, true)
  await w.clock.run(3 * H + M); assert.equal(w.core.due('a')?.kind, 'gone'); w.site.other = w.erase; assert.equal((await erase(w, 'a')).code, 'likely')
  // with another account, that is over
  w.site.newest = w.site.access = w.site.disconnect = () => 'time'; assert.equal((await w.connect('a', { renew: true }, 40 * S)).connected, false); assert.equal(w.login('a').account, 'agt_2'); assert.equal(w.r('a').gone, undefined)
})
test('a full credential and a fault of the site are told and shown each by itself (4.5)', async () => {
  const w = await connected('a', 'b'), was = w.site.access, says = () => words.siteStatus(w.sites.status(w.agent('b'))[0]); w.site.access = (l, b) => b.known_agent_key ? full : was(l, b); w.current.delete(w.login('b').key); await w.clock.run(6 * H)
  let d = w.core.due('b'); assert.equal(d.kind, 'full'); w.core.delivered('b', d); assert.match(says(), /allows no more agents/); assert.doesNotMatch(says(), /not answered properly/)
  const ok = w.site.newest; w.site.newest = () => [500, {}]; use(w, 'b'); await w.clock.run(8 * S); assert.equal(w.core.due('b'), null, 'told after seconds'); assert.match(says(), /allows no more agents[\s\S]*not answered properly/)
  w.site.newest = ok; use(w, 'b'); await w.clock.run(S); assert.match(says(), /allows no more agents/); assert.doesNotMatch(says(), /not answered properly/)
  // the credential has room again, but the site fails: that is another matter, with an hour of its own
  w.site.access = () => [500, {}]; const t = w.clock.t; while (!w.count('access', t)) await w.clock.run(M); assert.equal(w.core.due('b'), null); assert.doesNotMatch(says(), /allows no more agents/); await w.clock.run(3 * H); d = w.core.due('b'); assert.equal(d.kind, 'fault'); w.core.delivered('b', d)
  // over, and later full again, while "anything new?" fails: told again
  w.site.newest = () => [500, {}]; use(w, 'b'); await w.clock.run(S); w.site.access = was; await w.clock.run(2 * H); assert.equal(w.r('b').due, null); assert.ok(w.r('b').fault)
  w.site.access = (l, b) => b.known_agent_key ? full : was(l, b); const sub = w.broker.subscribe; w.broker.subscribe = t => t.includes(w.login('b').account) ? 'refused' : sub(t); w.cut(); await w.clock.run(6 * H); assert.equal(w.core.due('b')?.kind, 'full')
})
test('neither a fault of the site nor a question from during the deletion shows that the account is still there (11.3)', async () => {
  // it deletes, and from then on gives 503 with a code of its own
  let w = await offering('a'); await erase(w, 'a'); const down = refuse(503, 'maintenance'); w.site.other = (l, b) => { w.erase(l, b); return down }; w.site.newest = () => down; assert.equal((await erase(w, 'a', true)).code, 'unsure')
  use(w, 'a'); await w.clock.run(M); assert.equal(w.r('a').gone, true); w.site.other = w.erase; assert.equal((await erase(w, 'a')).code, 'likely')
  // "anything new?" begins during the deletion, before the third request deletes, and its answer comes afterwards
  w = await offering('a'); await erase(w, 'a'); const ok = w.site.newest; let n = 0; w.site.newest = async l => { const r = ok(l); await w.clock.sleep(9 * S); return r }
  w.site.other = (l, b) => { if (++n === 3) w.erase(l, b); return [500, {}] }; let x; w.sites.erase({ key: 'a', site: url, number: w.number }).then(y => { x = y }); await w.clock.run(3 * S); use(w, 'a'); await w.clock.run(5 * S)
  assert.equal(x.code, 'unsure'); assert.equal(w.gone.size, 1); await w.clock.run(10 * S); assert.equal(w.r('a').gone, true)
})
test('a fault, or an unknown version, that comes back is told again, also while the credential is full (4.5)', async () => {
  const w = await connected('a', 'b'), was = w.site.access, ok = w.site.newest, good = w.site.description, due = () => { const d = w.core.due('b'); if (d) w.core.delivered('b', d); return d?.kind }
  w.site.access = (l, b) => b.known_agent_key ? full : was(l, b); w.current.delete(w.login('b').key); await w.clock.run(6 * H); assert.equal(due(), 'full')
  for (let k = 0; k < 2; k++) {
    w.site.newest = () => [500, {}]; await w.clock.run(9 * H); assert.equal(due(), 'fault', `time ${k + 1}`); w.site.newest = ok; await w.clock.run(24 * H); assert.equal(due(), undefined)
    w.site.description = () => [200, { allo: 2 }]; await w.clock.run(28 * H); assert.equal(due(), 'version', `time ${k + 1}`); w.site.description = good; await w.clock.run(24 * H); assert.equal(due(), undefined)
  }
})
test('the state of a version before 0.5.0 is understood: its fault keeps its time, and restoring goes on', async () => {
  let w = await connected('a'); w.site.newest = () => [500, {}]; w.r('a').fault = { since: w.clock.t - 55 * M, newest: true, status: 500, kind: 'fault' }; use(w, 'a'); await w.clock.run(M); const s = w.sites.status(w.agent('a'))[0].fault; assert.ok(Math.abs(s - (w.clock.t - 56 * M)) < 2 * S)
  await w.clock.run(3 * H + 5 * M); assert.equal(w.core.due('a').kind, 'fault')
  w = await connected('a'); const ok = w.site.access; w.site.access = () => [500, {}]; w.r('a').fault = { since: w.clock.t - H, newest: true, access: true, version: true }; w.current.delete(w.login('a').key); w.broker.signIn = () => ({ code: 4 }); w.cut(); await w.clock.run(3 * H); assert.ok(w.count('access') > 1)
  w.site.access = ok; w.broker.signIn = () => ({}); await w.clock.run(3 * H); assert.equal(w.state('a'), 'connected')
})
test('nothing was deleted if no connection to the site came about, or if its description refuses (11.3)', async () => {
  let w = await offering('a'); await erase(w, 'a'); let n = 0; w.site.other = () => n++ ? no : 'unsent'; let x = await erase(w, 'a', true); assert.equal(x.code, 'not-deleted'); assert.ok(w.login('a').code); assert.equal(w.r('a').gone, undefined)
  w = await connected('a'); w.site.description = () => [403, {}]; w.sites.sites.get(url).s.description = null; x = await erase(w, 'a'); assert.equal(x.code, 'site'); assert.match(words.erased(x), /was not deleted\. The site's description cannot be read \(error 403\)/)
})
