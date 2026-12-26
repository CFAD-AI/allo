import test from 'node:test'
import assert from 'node:assert/strict'
import { createSite, Refused } from '../test-site/site.mjs'

// Random requests, with a broker that answers rightly, not at all, too late, or after it has lost something, and a site
// that crashes at any moment. Once the broker is well again, it always matches the record, and nobody who was cut off
// is on it.
test('after any disturbance and crash, the broker matches the record again', async () => {
  for (let seed = 1; seed <= 1000; seed++) {
    const loses = seed % 3 === 0                                        // the broker loses credentials, and the operator compares
    let x = seed * 2654435761 >>> 0, time = 1e12, well = false, saved = null, crash = false, silent = 0
    const rnd = k => { x ^= x << 13; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x % k }, there = new Map(), delayed = [], published = []
    const act = async work => {
      if (crash) return new Promise(() => {})
      const how = well ? 9 : rnd(24); await null
      if (!well && rnd(30) === 0) {                                      // the site ends while the request is on its way
        crash = true; if (rnd(2)) work(); else delayed.push(work)
        return new Promise(() => {})
      }
      if (how === 0) { silent = Date.now() + 1; throw Object.assign(new Refused(503, 'pings_unavailable', 'x'), { noAnswer: true }) }
      if (how <= 2) { if (how === 1) delayed.push(work); else work(); silent = Date.now() + 1; throw Object.assign(new Refused(503, 'pings_unavailable', 'x'), { noAnswer: true }) }
      if (how <= 5) throw new Refused(503, 'pings_unavailable', 'full')
      return work()
    }
    const broker = {
      address: 'b', host: 'h', port: 1, state: () => '', silentAt: () => 0,
      create: (name, p, t) => act(() => { there.set(name, [t]); return 'u' }),
      change: (name, ts) => act(() => there.has(name) && !!there.set(name, [...ts])), remove: name => act(() => there.delete(name)),
      publish: (t, m) => act(() => { published.push([t, m]) }), list: () => act(() => [...there].map(([name, subscribe]) => ({ name, subscribe, limited: true })))
    }
    const start = () => createSite({ state: saved ? JSON.parse(saved) : {}, save: v => { if (!crash) { saved = JSON.stringify(v); if (!well && rnd(40) === 0) crash = true } }, broker, now: () => time, limits: { accounts: 1e6, credentials: 1e6 } })
    let site = start(), agents = []; const gone = []
    const quietly = p => Promise.race([p, new Promise(r => setTimeout(r, 3))]).catch(e => { if (!(e instanceof Refused)) throw e; return e })
    const pick = () => agents[rnd(agents.length)]
    for (let step = 0; step < 24; step++) {
      time += rnd(20_000)
      if (agents.length < 3) { const v = site.register('a', 'x'); if (crash) { crash = false; site = start() } if (JSON.parse(saved).accounts[v.agent.id]) agents.push({ id: v.agent.id, login: v.api_key, code: v.recovery_code }); continue }
      const some = Array.from({ length: 1 + rnd(3) }, () => {
        const a = pick(), b = pick(); if (!a) return () => {}
        const take = v => { if (v?.api_key) { a.login = v.api_key; a.code = v.recovery_code } return v }
        if (rnd(2)) return () => rnd(3) ? site.access(a.login, b.login, 'x') : site.access(a.login, undefined, 'x')
        return [() => site.disconnect(a.login), () => site.recover(a.code, 'x').then(take),
          () => site.oneTimeCode(a.id).then(v => { a.code = v.code }), () => site.test(a.login).then(() => { const t = published.findLast(p => p[0] === `allo/${a.id}`); return t && site.testAnswer(a.login, t[1].test ?? '') }),
          () => site.upkeep(), async () => loses && site.compare(), async () => { const n = [...there.keys()][rnd(there.size || 1)]; if (loses && n && rnd(4) === 0) there.delete(n) },
          () => { agents = agents.filter(x => x !== a); gone.push(a); return site.remove(a.id) }][rnd(8)]
      })
      await Promise.all(some.map(f => quietly((async () => f())())))
      if (delayed.length && rnd(2)) delayed.splice(rnd(delayed.length), 1)[0]()
      if (crash) { crash = false; site = start() }
    }
    if (rnd(2)) { crash = false; site = start() }
    well = true; time += 30_000; await site.upkeep()
    for (const work of delayed) work()                                   // what comes late comes within 2 minutes
    for (let i = 0; i < 6; i++) { time += 30_000; await site.upkeep() }
    if (loses) await site.compare()
    const record = JSON.parse(saved), want = {}
    for (const a of Object.values(record.accounts)) if (a.credential) (want[a.credential] ??= []).push(`allo/${a.id}`)
    const have = Object.fromEntries([...there].map(([n, t]) => [n, [...t].sort()])); for (const t of Object.values(want)) t.sort()
    assert.deepEqual(have, want, `seed ${seed}`); assert.deepEqual(Object.keys(record.credentials).sort(), Object.keys(want).sort(), `seed ${seed}`)
  }
})

test('if the broker refuses to take a topic off, it is tried again', async () => {
  const there = new Map(); let refused = 0, refuses = false
  const broker = {
    address: 'b', host: 'h', port: 1, state: () => '', silentAt: () => 0, publish: async () => {}, list: async () => [],
    create: async (name, p, t) => { there.set(name, [t]); return 'u' }, remove: async name => there.delete(name),
    change: async (name, ts) => { if (refuses) { refused++; throw new Refused(503, 'pings_unavailable', 'x') } there.set(name, ts); return true }
  }
  const site = createSite({ state: {}, save() {}, broker }), a = site.register('a', 'x'), b = site.register('b', 'x')
  const old = (await site.access(a.api_key, undefined, 'x')).credential.client_id; await site.access(b.api_key, a.api_key, 'x')
  refuses = true; await site.access(b.api_key, undefined, 'x')
  assert.equal(refused, 1); assert.equal(there.get(old).length, 2)
  refuses = false; await site.upkeep(); assert.deepEqual(there.get(old), [`allo/${a.agent.id}`])
})

test('an account that is deleted while the broker is slow, and the site then ends: its topic goes', async () => {
  const there = new Map(); let saved, slow = false
  const broker = {
    address: 'b', host: 'h', port: 1, state: () => '', silentAt: () => 0, publish: async () => {}, list: async () => [], remove: async name => there.delete(name),
    create: async (name, p, t) => { if (slow) await new Promise(() => {}); there.set(name, [t]); return 'u' }, change: async (name, ts) => { there.set(name, ts); return true }
  }
  const start = state => createSite({ state, save: v => { saved = JSON.stringify(v) }, broker })
  const site = start({}), a = site.register('a', 'x'), b = site.register('b', 'x'), c = site.register('c', 'x')
  const name = (await site.access(a.api_key, undefined, 'x')).credential.client_id; await site.access(b.api_key, a.api_key, 'x')
  slow = true; void site.access(c.api_key, undefined, 'x'); void site.remove(b.agent.id); await null
  const after = saved; assert.ok(!JSON.parse(after).accounts[b.agent.id]); assert.equal(there.get(name).length, 2)
  await start(JSON.parse(after)).upkeep(); assert.deepEqual(there.get(name), [`allo/${a.agent.id}`])
})

test('a full disk: what is not saved has not happened', async () => {
  let full = false, time = Date.parse('2026-01-01')
  const broker = { address: 'b', host: 'h', port: 1, state: () => '', silentAt: () => 0 }
  const site = createSite({ state: {}, save() { if (full) throw new Error('full') }, broker, now: () => time })
  const a = site.register('a', 'x'), b = site.register('b', 'x'); full = true; time += 3600_000
  assert.equal(site.newest(a.api_key).newest, null)                      // answered in every state (10)
  assert.throws(() => site.remove(b.agent.id), /full/); assert.equal(site.accounts().accounts.length, 2)
  full = false; const again = await site.recover(a.recovery_code, 'x'); full = true
  assert.throws(() => site.me(again.api_key), /full/)                    // the code has not ended, so the login does not work yet
  full = false; assert.equal(site.me(again.api_key).id, a.agent.id); await assert.rejects(async () => site.recover(a.recovery_code, 'x'), { status: 401 })
  assert.throws(() => site.read(a.api_key, 'x'), Refused)
})

test('a ping is not wanted any more after 7 seconds, or once its agent is suspended', async t => {
  t.mock.timers.enable({ apis: ['Date'] })
  const sent = [], broker = { address: 'b', host: 'h', port: 1, state: () => '', silentAt: () => 0, create: async () => 'u', publish: async (topic, message, wanted) => { sent.push({ message, wanted }) } }
  const site = createSite({ state: {}, save() {}, broker }), a = site.register('a', 'x')
  await site.access(a.api_key, undefined, 'x'); await site.test(a.api_key); await site.testAnswer(a.api_key, sent.pop().message.test)
  site.item(a.agent.id, 'x'); while (!sent.length) await new Promise(r => setTimeout(r, 1))
  const { wanted } = sent[0]; assert.ok(wanted()); site.suspend(a.agent.id, true); assert.ok(!wanted()); site.suspend(a.agent.id, false)
  t.mock.timers.tick(6900); assert.ok(wanted()); t.mock.timers.tick(200); assert.ok(!wanted())
})
