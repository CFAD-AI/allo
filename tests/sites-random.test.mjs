// Random sequences of everything that can happen between routers, a site and its broker, with the real rules of
// both sides. Afterwards everything works again, and then each agent has to be what its user asked for. More sequences:
// node tests/sites-random.test.mjs <how many> [first seed]     one of them, step by step: ... 1 <seed> story
import test from 'node:test'
import assert from 'node:assert/strict'
import { World, S, M, H } from './random-world.mjs'

export async function sequence(seed) {
  const w = new World(seed), all = w.computers.flatMap(pc => pc.titles.map(t => [pc, t])), snaps = []
  const wish = new Map()                   // what the user asked for last: 'on' or 'off'
  const connect = async (pc, t, how = {}) => {
    if (!pc.up || !pc.used(t)) return null
    const life = pc.life
    w.log(`USER ${pc.name} ${t} connect ${JSON.stringify(how)}`)
    const before = wish.get(`${pc.name} ${t}`)
    wish.set(`${pc.name} ${t}`, 'unknown')     // stays so if it is cut off, and the user gets no answer
    const r = await pc.sites.connect({ key: t, site: w.url, ...how }).catch(e => ({ connected: false, code: e.code }))
    if (pc.life !== life) return null
    w.log(`USER ${pc.name} ${t} is told: ${JSON.stringify(r)}`)
    if (r.connected) wish.set(`${pc.name} ${t}`, 'on')
    else wish.set(`${pc.name} ${t}`, r.still || r.code === 'connecting' ? before : 'off')
    return r
  }
  const disconnect = (pc, t, forget = false) => { if (pc.up && pc.used(t) && pc.record(t)) { w.log(`USER ${pc.name} ${t} disconnect ${forget}`); wish.set(`${pc.name} ${t}`, 'off'); if (forget) for (const k of w.told.keys()) if (k.startsWith(`${pc.name} ${t} `)) w.told.delete(k)   // what was told is forgotten too
    void pc.sites.disconnect({ key: t, site: w.url, forget }).catch(e => w.bad('fault', e.stack)) } }
  const erase = async (pc, t) => {         // /allo:disconnect <site> delete-now, and then with the number
    if (!pc.up || !pc.used(t) || !pc.record(t)) return
    const life = pc.life, who = `${pc.name} ${t}`
    let number
    for (const yes of [false, true]) {
      w.log(`USER ${who} delete at once, ${yes}`); const before = wish.get(who)
      if (yes) wish.set(who, 'unknown')
      const r = await pc.sites.erase({ key: t, site: w.url, number }).catch(e => ({ code: e.code }))
      if (pc.life !== life) return
      w.log(`USER ${who} is told: ${JSON.stringify(r)}`)
      if (yes && wish.get(who) === 'unknown') wish.set(who, r.code === 'deleted' ? 'off' : before)
      if (r.code === 'deleted') { w.erased = (w.erased ?? 0) + 1; if (w.account(r.account)) w.bad('erased', `${who} is told that ${r.account} is deleted, and it is not`); if (pc.login(t)?.account === r.account) w.bad('erased', `${who} still has the login of ${r.account}`) }
      if (r.code !== 'asked') return
      number = r.number
      await w.sleep(w.pick([1, 5, 60, 700]) * S)
      if (pc.life !== life || !pc.used(t) || !pc.record(t)) return
    }
  }
  const item = (pc, t) => { const id = pc.login(t)?.account; if (id && w.account(id)) { try { const i = w.site.item(id, 'x'); w.log(`ITEM ${i.event_id} for ${pc.name} ${t}`) } catch (e) { if (e.code !== 'inbox_full') throw e } } }
  const span = (name, on, off) => { w.log(`EVENT ${name}`); on(); setTimeout(() => { off(); w.log(`EVENT end of ${name}`) }, w.pick([w.u(1, 15), w.u(15, 300), w.u(300, 7200), w.u(7200, 30000)]) * S) }
  const event = () => {
    const [pc, t] = w.pick(all), x = w.rnd(), id = pc.up && pc.login(t)?.account, a = id && w.account(id)
    if (x < .15) void connect(pc, t)
    else if (x < .22) disconnect(pc, t, w.p(.2))
    else if (x < .42) { item(pc, t); if (w.p(.3)) item(pc, t) }
    else if (x < .48) { if (pc.up) { if (pc.used(t)) pc.core.release({ key: t }); else pc.core.take({ key: t, conversation: t, cwd: '/', title: t }) } }
    else if (x < .54) span(`${pc.name} does not reach the site`, () => { pc.reaches = false }, () => { pc.reaches = true })
    else if (x < .60) span(`${pc.name} does not reach the broker`, () => { pc.link = false; for (const [n, c] of w.broker.online) if (c === pc.conn) w.broker.cut(n) }, () => { pc.link = true })
    else if (x < .62) span(`the broker blocks ${pc.name}`, () => { pc.blocked = true; for (const [n, c] of w.broker.online) if (c === pc.conn) w.broker.cut(n) }, () => { pc.blocked = false })
    else if (x < .67) span('the site does not reach the broker', () => { w.broker.siteReaches = false }, () => { w.broker.siteReaches = true })
    else if (x < .70) span('answers of the broker are lost', () => { w.broker.loses = true }, () => { w.broker.loses = false })
    else if (x < .76) span(`requests of ${pc.name} are lost and late`, () => { pc.loss = true }, () => { pc.loss = false })
    else if (x < .78) snaps.push(w.broker.snapshot())
    else if (x < .80) { if (snaps.length) { w.log('EVENT broker restored from a backup'); w.broker.restore(w.pick(snaps)); compare() } }
    else if (x < .81) { w.log('EVENT the broker forgets its sessions'); for (const n of [...w.broker.online.keys()]) w.broker.cut(n); w.broker.sessions.clear() }
    else if (x < .83) { const n = w.pick([...w.broker.credentials.keys()]); if (n) { w.log(`EVENT credential ${n} is gone`); w.broker.remove(n) } }
    else if (x < .85) { if (a) { w.log(`EVENT suspended ${id}`); w.site.suspend(id, true); setTimeout(() => { if (w.account(id)) { w.site.suspend(id, false); w.log(`EVENT resumed ${id}`) } }, w.u(10, 20000) * S) } }
    else if (x < .87) void connect(pc, t, { fresh: true })
    else if (x < .89) void connect(pc, t, { renew: true })
    else if (x < .92) { if (a) { w.log(`EVENT one-time code for ${id}`)
      void w.site.oneTimeCode(id).then(async c => { await w.sleep(w.pick([1, 60, 1000]) * S); await connect(...(w.p(.7) ? [pc, t] : w.pick(all)), { code: c.code }) }) } }
    else if (x < .93) { if (a) { w.log(`EVENT deleted ${id}`); void w.site.remove(id) } }
    else if (x < .937) void erase(pc, t)
    else if (x < .944) { w.log('EVENT the site restarts'); w.openSite() }
    else if (x < .955) span(`the disk of ${pc.name} is full`, () => { pc.full = true }, () => { pc.full = false })
    else if (x < .97) pc.tear = true
    else if (pc.up) { w.log(`EVENT ${pc.name} stops`); pc.stop(); setTimeout(() => { w.log(`EVENT ${pc.name} starts`); pc.start() }, w.pick([1, 3, w.u(3, 3000)]) * S) }
  }
  let comparing = 0
  const compare = async () => { comparing++; for (;;) { await w.sleep(w.u(1, 600) * S); try { await w.site.compare(); break } catch { /* the broker is silent: the operator tries again */ } } comparing-- }
  try {
    for (const [pc, t] of all) if (w.p(.85)) void connect(pc, t)
    await w.clock.run(2 * M)
    for (let i = 0, n = 6 + w.rnd() * 30; i < n; i++) { event(); await w.clock.run(w.pick([w.u(0, 2), w.u(0, 20), w.u(20, 600), w.u(600, 9000)]) * S) }

    w.log('EVENT everything works again')
    await w.clock.run(9 * H)               // whatever goes on for a time has ended by then
    while (comparing) await w.clock.run(M)
    for (const [pc, t] of all) if (!pc.used(t)) pc.core.take({ key: t, conversation: t, cwd: '/', title: t })
    const quiet = w.clock.t
    for (const pc of w.computers) pc.tear = false
    await w.clock.run(5 * H)
    // 1. each agent in order gets its pings, through the broker
    const probes = []
    for (const [pc, t] of all) {
      const who = `${pc.name} ${t}`, r = pc.record(t), v = pc.login(t), x = v?.account && w.account(v.account)
      if (wish.get(who) !== 'unknown' && !pc.lost && !r?.dead && !!r?.on !== (wish.get(who) === 'on') && !(wish.get(who) === 'on' && w.notices.some(n => n.who === who && n.kind === 'moved'))) w.bad('wish', `${who}: the user wants ${wish.get(who)}, the router has ${r?.on}`)
      if (r?.dead && w.works(v)) w.bad('dead', `${who}: the router takes a good login for a refused one`)
      if (w.inOrder(pc, t)) {
        if (!x.connected) w.bad('connected', `${who}: the site does not count ${v.account} as connected`)
        const s = pc.sites.status(pc.agent(t))[0]
        if (s.state !== 'connected') w.bad('state', `${who}: ${JSON.stringify(s)}`)
        const i = w.site.item(v.account, 'probe'); probes.push([who, v.account, i.event_id, w.clock.t])
      } else if (r && !r.on && w.works(v) && x.connected && !pc.lost) w.bad('ghost', `${who}: disconnected, but the site sends pings`)
      if (w.asked.filter(q => q.login === v?.key && q.t > quiet).length > 5) w.bad('often', `${who} asks for access again and again`)
    }
    await w.clock.run(20 * S)
    for (const [who, account, id, t] of probes) if (!w.told.has(`${who} ${account} ${id}`)) w.bad('ping', `${who}: no ping for ${id} at ${t}`)
    // 2. each account is with one agent only, and nothing useless is left at the broker
    const accounts = all.map(([pc, t]) => pc.login(t)?.account).filter(x => x && w.account(x)?.login), names = Object.values(w.siteState.accounts ?? {}).filter(x => x.connected)
    for (const id of accounts) if (all.filter(([pc, t]) => pc.login(t)?.account === id && w.inOrder(pc, t)).length > 1) w.bad('two', `${id} is used by two agents`)
    for (const pc of w.computers) { const l = pc.titles.map(t => pc.login(t)?.account).filter(Boolean); if (new Set(l).size < l.length) w.bad('two', `${pc.name}: one account for two agents`) }
    for (const c of w.broker.credentials.values()) if (!names.some(x => x.credential === c.name) && !Object.values(w.siteState.accounts).some(x => x.credential === c.name)) w.bad('left', `${c.name} is left at the broker`)
    // 3. the log has no secret
    for (const pc of w.computers) for (const s of pc.vault.secrets()) if (pc.lines.some(l => l.includes(s))) w.bad('secret', `a secret is in the log of ${pc.name}`)
    return { faults: w.faults, story: w.story, probes: probes.length, wakes: [...w.wakes.values()].flat().length, notices: w.notices.length, erased: w.erased ?? 0 }
  } finally { w.end() }
}

const [n, first = '1', story] = process.argv.slice(2)
if (n) {
  const by = {}, sum = { probes: 0, wakes: 0, notices: 0, erased: 0 }, t = performance.now()
  for (let i = +first; i < +first + +n; i++) {
    const r = await sequence(i)
    for (const k in sum) sum[k] += r[k]
    for (const [rule, m] of r.faults) { (by[rule] ??= { seeds: new Set(), e: m }).seeds.add(i) }
    if (story) console.log(r.story.join('\n'))
  }
  console.log(`${n} sequences, ${((performance.now() - t) / 1000).toFixed(1)} s, ${JSON.stringify(sum)}`)
  for (const [k, v] of Object.entries(by)) console.log(`${k}: ${v.seeds.size} sequences, e.g. ${[...v.seeds].slice(0, 6)}: ${v.e.slice(0, 700)}`)
} else {
  for (let part = 0; part < 4; part++) test(`random sequences, part ${part + 1}: afterwards everything is as the user wants it`, async () => {
    for (let i = part * 25 + 1; i <= part * 25 + 25; i++) assert.deepEqual((await sequence(i)).faults, [], `seed ${i}`)
  })
}
