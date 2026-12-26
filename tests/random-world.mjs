// A small world for tests/sites-random.test.mjs: the router's real rules (sites.mjs, core.mjs) and the test site's
// real rules (site.mjs), with a network, a broker and a clock that exist only here. The clock jumps from one event to
// the next, so days pass in a moment, and everything that goes wrong can be repeated from its seed.
import { createHash } from 'node:crypto'
import { Core, emptyState } from '../plugin/router/core.mjs'
import { Kept } from '../plugin/router/files.mjs'
import { Sites } from '../plugin/router/sites.mjs'
import { Vault } from '../plugin/router/vault.mjs'
import { Time } from '../plugin/router/time.mjs'
import { createSite, Refused as SiteRefused, unavailable } from '../test-site/site.mjs'

export const S = 1000, M = 60 * S, H = 60 * M
const real = { setTimeout, clearTimeout, now: Date.now, perf: performance.now.bind(performance), random: Math.random, immediate: setImmediate }

// ---- the clock
export class Clock {
  t = Date.parse('2026-12-25T10:00:00Z'); list = []; n = 0
  install(rnd) {
    const start = this.t
    globalThis.setTimeout = (f, ms = 0) => { const x = { at: this.t + Math.max(0, +ms || 0), n: ++this.n, f }; this.list.push(x); return x }
    globalThis.clearTimeout = x => { const i = this.list.indexOf(x); if (i >= 0) this.list.splice(i, 1) }
    Date.now = () => this.t; performance.now = () => this.t - start; Math.random = rnd
  }
  restore() { Object.assign(globalThis, { setTimeout: real.setTimeout, clearTimeout: real.clearTimeout }); Date.now = real.now; performance.now = real.perf; Math.random = real.random }
  settle() { return new Promise(r => real.immediate(r)) }
  async run(ms) {
    const end = this.t + ms
    for (;;) {
      await this.settle()
      let x = null
      for (const y of this.list) if (y.at <= end && (!x || y.at < x.at || (y.at === x.at && y.n < x.n))) x = y
      if (!x) break
      this.list.splice(this.list.indexOf(x), 1)
      this.t = Math.max(this.t, x.at)
      x.f()
    }
    this.t = end
  }
}
export function random(seed) {             // mulberry32
  let a = seed >>> 0
  return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
}

// ---- the broker, for the site and for the routers
export class Broker {
  credentials = new Map(); sessions = new Map(); online = new Map(); silent = 0; siteReaches = true; loses = false
  constructor(w) { this.w = w }
  // what the test site asks for
  get forSite() {
    const b = this, step = async f => {
      const lost = b.loses && b.w.p(.3)
      if (!b.siteReaches || (lost && b.w.p(.5))) { await b.w.sleep(3 * S); b.silent = b.w.clock.t; throw Object.assign(unavailable('silent'), { noAnswer: true }) }
      await b.w.sleep(b.w.u(5, 60))
      const r = f()
      if (lost) { await b.w.sleep(3 * S); b.silent = b.w.clock.t; throw Object.assign(unavailable('silent'), { noAnswer: true }) }
      return r
    }
    return { host: 'mqtt.example.com', port: 8883, address: 'the broker', silentAt: () => b.silent, state: () => 'in order',
      publish: (topic, message, wanted = () => true) => { if (!wanted()) throw unavailable('late'); return step(() => b.publish(topic, JSON.stringify(message))) },
      create: (name, password, topic) => step(() => { b.credentials.set(name, { name, password, topics: [topic] }); return `${name}@test` }),
      change: (name, topics) => step(() => { const c = b.credentials.get(name); if (!c) return false; b.limit(c, topics); return true }),
      remove: name => step(() => { b.remove(name); return {} }),
      list: () => step(() => [...b.credentials.values()].map(c => ({ name: c.name, subscribe: [...c.topics], limited: true }))),
      keys: async () => [] }
  }
  limit(c, topics) { c.topics = [...topics]; const s = this.sessions.get(c.name); if (s && [...s.topics].some(t => !topics.includes(t))) { for (const t of [...s.topics]) if (!topics.includes(t)) s.topics.delete(t); this.cut(c.name) } }
  remove(name) { if (!this.credentials.delete(name)) return; this.cut(name); this.sessions.delete(name) }
  cut(name) { const c = this.online.get(name); this.online.delete(name); if (c) { c.open = false; setTimeout(() => c.end(), 5) } }
  publish(topic, text) { for (const [name, s] of this.sessions) if (s.topics.has(topic)) { s.waiting.push({ topic, text }); this.flush(name) } }
  flush(name) { const c = this.online.get(name), s = this.sessions.get(name); if (!c || !s) return
    for (const m of s.waiting.splice(0)) setTimeout(() => { if (c.open) { try { c.message({ ...m, retain: false }) } catch { s.waiting.push(m) } } else s.waiting.push(m) }, this.w.u(5, 60)) }
  snapshot() { return structuredClone([...this.credentials.values()]) }
  restore(list) { for (const n of [...this.online.keys()]) this.cut(n); this.credentials = new Map(structuredClone(list).map(c => [c.name, c])); for (const n of [...this.sessions.keys()]) if (!this.credentials.has(n)) this.sessions.delete(n); else { const c = this.credentials.get(n), s = this.sessions.get(n); for (const t of [...s.topics]) if (!c.topics.includes(t)) s.topics.delete(t) } }
  // what a router asks for
  async signIn(router, credential, message) {
    await this.w.sleep(this.w.u(20, 200))
    if (!router.link) { await this.w.sleep(this.w.p(.5) ? 15 * S : 50); return { why: 'time' } }
    if (router.blocked) return { code: 5 }
    const c = this.credentials.get(credential.client_id)
    if (!c || c.password !== credential.password) return { code: 4 }
    this.cut(c.name)
    if (!this.sessions.has(c.name)) this.sessions.set(c.name, { topics: new Set(), waiting: [] })
    let end
    const k = { open: true, message, closed: new Promise(r => { end = r }), end: () => end() }, s = this.sessions.get(c.name)
    this.online.set(c.name, k); router.conn = k
    const later = f => new Promise(r => setTimeout(() => r(k.open && this.online.get(c.name) === k ? f() : 'closed'), this.w.u(5, 60)))
    setTimeout(() => this.flush(c.name), 1)
    return { conn: { closed: k.closed,
      subscribe: t => later(() => { if (!(this.credentials.get(c.name)?.topics ?? []).includes(t)) return 'refused'; this.sessions.get(c.name).topics.add(t); return 'ok' }),
      unsubscribe: t => later(() => { s.topics.delete(t); return 'ok' }),
      close: () => { if (this.online.get(c.name) === k) this.online.delete(c.name); k.open = false; setTimeout(() => k.end(), 1) } } }
  }
}

// ---- one computer with its router, which can be stopped at any moment and started again
export class Computer {
  full = false; tear = false; link = true; reaches = true; blocked = false; up = false; loss = false; disk = { state: JSON.stringify(emptyState()), vault: '{}' }; lines = []
  constructor(w, name, titles) { this.w = w; this.name = name; this.titles = titles; this.start(true) }
  start(first) {
    const me = this.life = { }, alive = () => this.life === me && this.up, w = this.w
    this.up = true
    const state = JSON.parse(this.disk.state), vault = new Vault('unused'), time = this.time = new Time({ failed: e => w.bad('fault', e.stack) })
    vault.sites = JSON.parse(this.disk.vault)
    const full = () => { if (this.full) throw new Error('ENOSPC') }
    vault.save = () => { full(); if (alive()) this.disk.vault = JSON.stringify(vault.sites); if (alive() && this.tear) { this.tear = false; w.log(`EVENT ${this.name} stops between its two files`); this.stop(); setTimeout(() => this.start(), 2 * S) } }
    const file = new Kept(() => { full(); if (alive()) this.disk.state = JSON.stringify(state) }, time, m => this.lines.push(m))
    this.core = new Core({ state, save: () => file.keep(), mono: () => 0, wall: () => time.now(), alive: () => true })
    const never = new Promise(() => {}), only = async p => { const x = await p; return alive() ? x : never }
    this.vault = vault
    this.sites = new Sites({ core: this.core, vault, time, file, net: { send: q => only(w.http(this, q)), signIn: (site, c, m) => only(w.broker.signIn(this, c, x => { if (!alive()) throw new Error('stopped'); m(x) })) },
      log: m => { this.lines.push(m); w.log(`${this.name} ${m}`); if (/^\S+ error/.test(m) && !/ENOSPC/.test(m)) w.bad('fault', m) }, changed: () => { if (alive()) for (const t of this.titles) this.deliver(t) } })
    if (first) for (const t of this.titles) this.core.create({ key: t, conversation: t, cwd: '/', title: t })
    this.sites.start()
    this.beat()
  }
  beat() { const me = this.life; setTimeout(() => { if (this.life === me && this.up) { for (const t of this.titles) this.deliver(t); this.beat() } }, 30 * S) }
  stop() { if (this.sites.behind) this.lost = true; this.up = false; this.life = null; this.time.stop(); this.conn?.open && this.w.broker.online.forEach((c, n) => { if (c === this.conn) this.w.broker.cut(n) }) }
  agent(t) { return Object.values(this.core.state.agents).find(a => a.title === t) }
  record(t) { return this.agent(t).sites?.[this.w.url] }
  login(t) { return this.vault.sites[this.w.url]?.agents[this.agent(t).id] }
  deliver(t) {
    const d = this.core.due(t)
    if (!d) return
    this.core.delivered(t, d)
    this.w.woken(this, t, d)
  }
  used(t) { return !!this.core.used(this.agent(t).id) }
}

export class World {
  url = 'https://site.example.com'; faults = []; story = []; told = new Map(); wakes = new Map(); notices = []; asked = []; asleep = false
  constructor(seed) {
    this.rnd = random(seed); this.clock = new Clock(); this.clock.install(random(seed + 1))
    this.broker = new Broker(this)
    this.siteState = {}
    this.openSite()
    this.computers = [new Computer(this, 'PC1', ['a', 'b', 'c']), new Computer(this, 'PC2', ['z'])]
  }
  end() { this.clock.restore() }
  u(a, b) { return a + (b - a) * this.rnd() }
  p(x) { return this.rnd() < x }
  pick(l) { return l[Math.floor(this.rnd() * l.length)] }
  sleep(ms) { return new Promise(r => setTimeout(r, ms)) }
  log(m) { this.story.push(`${new Date(this.clock.t).toISOString().slice(8, 23)} ${m}`) }
  bad(rule, m) { this.faults.push([rule, m]); this.log(`!! ${rule}: ${m}`) }
  openSite() {
    this.site = createSite({ state: this.siteState, save: s => { this.siteState = structuredClone(s) }, broker: this.broker.forSite, limits: { accounts: 1e6, credentials: 1e6, codes: 1e6, everybody: 1e6, messages: 1e6 }, log: m => this.log(`site ${m}`) })
    const site = this.site, up = () => setTimeout(() => { if (this.site === site) { void site.upkeep().catch(e => this.bad('site', e.stack)); up() } }, 30 * S)
    up()
  }
  async http(pc, { path, method = 'GET', login, body }) {
    const lost = pc.loss && this.p(.15), slow = pc.loss && this.p(.2), late = pc.loss && this.p(.15), time = this.sleep(10 * S).then(() => ({ status: 0, why: 'time' }))
    if (!pc.reaches || lost) return this.p(.5) ? time : (await this.sleep(50), { status: 0, why: 'unreachable' })
    if (pc.loss && this.p(.05)) { await this.sleep(100); return this.answer(500, { error: { code: 'fault' } }) }
    const work = async () => {
      await this.sleep(slow ? this.u(5, 40) * S : this.u(10, 150))
      const site = this.site, b = body ? JSON.parse(body) : {}
      const what = { 'GET /.well-known/allo.json': () => [200, { allo: 1, name: 'Site', guide: '/guide', register: '/r', recover: '/rec', access: '/acc', test: '/t', test_answer: '/t/a', newest: '/n', delete: '/d', login_addresses: [] }],
        'POST /r': () => [201, site.register(b.name, pc.name)], 'POST /rec': async () => [200, await site.recover(b.recovery_code, pc.name)],
        'POST /acc': async () => { this.asked.push({ t: this.clock.t, login }); const r = await site.access(login, b.known_agent_key, pc.name); return [r.credential ? 201 : 200, r] },
        'DELETE /acc': async () => [200, await site.disconnect(login)], 'POST /t': async () => [202, await site.test(login)], 'POST /t/a': async () => [200, await site.testAnswer(login, b.code)],
        'POST /d': async () => [200, await site.erase(login, b.confirm, b.recovery_code)], 'GET /n': () => [200, site.newest(login)] }[`${method} ${path}`]
      let r
      try { r = this.answer(...await what()) } catch (e) { if (!(e instanceof SiteRefused)) { this.bad('site', e.stack); r = this.answer(500, {}) } else r = { ...this.answer(e.status, { error: { code: e.code, message: 'no' } }), after: e.wait ?? 60 } }
      await this.sleep(late ? this.u(5, 40) * S : this.u(10, 150))
      return r
    }
    return Promise.race([work(), time])
  }
  answer(status, body) { return { status, type: 'application/json', after: 60, bytes: Buffer.from(JSON.stringify(body)) } }

  // ---- what an agent does when it is woken: it reads its inbox, and marks most of it as read
  woken(pc, t, d) {
    const who = `${pc.name} ${t}`
    this.log(`${who} WOKEN ${d.type} ${d.kind ?? d.items?.map(i => i.id) ?? ''}`)
    if (d.type === 'notice') return void this.notices.push({ who, kind: d.kind, t: this.clock.t })
    const l = this.wakes.get(who) ?? []; this.wakes.set(who, l)
    if (l.filter(x => x > this.clock.t - H).length >= 10) this.bad('limit', `${who} is woken an eleventh time within an hour`)
    l.push(this.clock.t)
    if (!pc.record(t)?.on) this.bad('off', `${who} is woken although it is disconnected`)
    const login = pc.login(t)
    for (const i of d.items) {
      const k = `${who} ${login.account} ${i.id}`
      if (this.told.has(k) && !pc.lost) this.bad('twice', `${k} is told twice`)
      this.told.set(k, this.clock.t)
    }
    setTimeout(() => { try { for (const i of this.site.inbox(login.key).items) if (!i.read && this.p(.8)) this.site.read(login.key, i.event_id) } catch { /* the login was replaced */ } }, this.u(1, 30) * S)
  }
  account(id) { return this.siteState.accounts?.[id] }
  // The state of an agent as the user sees it: connected, used by a session, with a login that works and an account in order.
  inOrder(pc, t) { const r = pc.record(t), v = pc.login(t), x = v?.account && this.account(v.account); return !!(r?.on && !r.dead && this.works(v) && !x.suspended && pc.used(t)) }
  works(v) { const x = v?.account && this.account(v.account); return !!x && x.login === createHash('sha256').update(v.key).digest('hex') }   // the login may have been replaced, on another computer too
}
