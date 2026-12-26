// One router with one site and one broker that do exactly what a test says, in time that jumps.
import { Core, emptyState } from '../plugin/router/core.mjs'
import { Sites } from '../plugin/router/sites.mjs'
import { Vault } from '../plugin/router/vault.mjs'

export const S = 1000, M = 60 * S, H = 60 * M, url = 'https://site.example.com', settle = async () => { for (let i = 0; i < 3; i++) await new Promise(r => setImmediate(r)) }
class Clock {
  t = Date.parse('2026-12-25T10:00:00Z'); list = []; n = 0
  now() { return this.t }
  later(ms, f) { const x = { at: this.t + Math.max(0, ms), n: ++this.n, f }; this.list.push(x); return () => { this.list = this.list.filter(y => y !== x) } }
  sleep(ms) { return new Promise(r => this.later(ms, r)) }
  async run(ms) {
    const end = this.t + ms
    for (;;) {
      await settle()
      const x = this.list.filter(y => y.at <= end).sort((a, b) => a.at - b.at || a.n - b.n)[0]
      if (!x) break
      this.list = this.list.filter(y => y !== x); this.t = Math.max(this.t, x.at); x.f()
    }
    this.t = end
  }
}
export const D = { name: 'Site', guide: '/guide', register: '/reg', recover: '/rec', access: '/acc', test: '/t', test_answer: '/t/a', newest: '/n', login_addresses: [] }
const WORD = { '/reg': 'register', '/rec': 'recover', '/t': 'test', '/t/a': 'answer', '/n': 'newest', '/.well-known/allo.json': 'description' }
export const cid = n => `allo-router-${String(n).padStart(12, '0')}`
export const refuse = (status, code) => [status, { error: { code } }]
export class Small {                       // one router. site[what] and broker.* may be replaced by a test
  constructor(titles, old, first) {
    const c = this.clock = old?.clock ?? new Clock(), me = this
    this.chance = 0; this.log = []; this.accounts = 0; this.creds = old?.creds ?? 0; this.current = old?.current ?? new Map(); this.asked = []; this.signs = []; this.subs = []; this.conns = []
    this.site = { description: () => [200, { allo: 1, ...D }], register: () => [201, this.account(++this.accounts)], recover: (l, b) => [200, this.account(b.recovery_code.split('_')[1], '_new')],
      access: (login, b) => b.known_agent_key ? [200, { topic: this.topic(login), credential: null, client_id: this.current.get(b.known_agent_key) }] : [201, this.credential(login)],
      disconnect: () => [200, { connected: false }], test: login => { this.say(this.topic(login), { test: 'x'.repeat(32), at: this.at() }); return [202, {}] }, answer: login => { this.passed?.(login); return [200, { connected: true }] },
      newest: login => [200, { newest: null, client_id: this.current.get(login) ?? null }] }
    this.usual = { ...this.site }; for (const k in old?.site) if (old.site[k] !== old.usual[k]) this.site[k] = old.site[k]
    this.broker = { signIn: () => ({}), subscribe: () => 'ok', ...old?.broker }
    const net = {
      send: async q => {
        const what = WORD[q.path] ?? (q.path === '/acc' ? (q.method === 'DELETE' ? 'disconnect' : 'access') : 'other'), body = q.body && JSON.parse(q.body)
        me.asked.push({ what, login: q.login, body, t: c.t }); await c.sleep(20)
        const a = await me.site[what](q.login, body)
        if (typeof a === 'string') { await c.sleep(a === 'time' ? 10 * S : 20); return a === 'unsent' ? { status: 0, why: 'unreachable', unsent: true } : { status: 0, why: a } }
        if (a[0] < 300 && what === 'access') me.current.set(q.login, a[1].credential?.client_id ?? a[1].client_id)
        return { status: a[0], type: 'application/json', after: a[2] ?? 60, bytes: Buffer.from(JSON.stringify(a[1])) }
      },
      signIn: async (u, cr, message) => {
        me.signs.push({ id: cr.client_id, t: c.t }); await c.sleep(20)
        const a = await me.broker.signIn(cr, message); if (a.code || a.why) return a
        let end; const k = { id: cr.client_id, open: true, topics: new Set(), message, closed: new Promise(r => { end = r }), end() { k.open = false; end() } }
        me.conns.push(k)
        const later = async (op, t, f) => { me.subs.push([op, t]); await c.sleep(20); return k.open ? f() : 'closed' }
        return { conn: { closed: k.closed, close: () => k.end(), subscribe: t => later('+', t, () => { const x = me.broker.subscribe(t); if (x === 'ok') k.topics.add(t); return x }), unsubscribe: t => later('-', t, () => { k.topics.delete(t); return 'ok' }) } }
      } }
    this.vault = new Vault('none', { system: null }); this.saved = []; this.vault.sites = old ? structuredClone(old.vault.sites) : {}; this.vault.save = () => { this.saved.push(JSON.stringify(this.vault.sites)) }
    this.core = new Core({ state: old ? JSON.parse(JSON.stringify(old.core.state)) : emptyState(), wall: () => c.now(), mono: () => 0 })
    this.sites = new Sites({ core: this.core, vault: this.vault, time: { now: () => c.now(), later: (ms, f) => c.later(ms, () => { if (!this.dead) f() }), sleep: ms => c.sleep(ms) }, net, chance: () => this.chance, log: m => this.log.push(m) })
    for (const t of titles) if (!this.agent(t)) this.core.create({ key: t, conversation: t, cwd: '/', title: t })
    first?.(this)
    this.sites.start()
  }
  restart(first) { this.dead = true; for (const k of this.conns) k.open = false; return new Small([], this, first) }
  at() { return new Date(this.clock.t).toISOString() }
  account(n, more = '') { return { agent: { id: `agt_${n}` }, api_key: `key_${n}_${'k'.repeat(20)}${more}`, recovery_code: `rec_${n}_${'r'.repeat(20)}${more}` } }
  topic(login) { return `allo/agt_${login.split('_')[1]}` }
  credential(login) { return { topic: this.topic(login), credential: { host: 'mqtt.example.com', port: 8883, username: 'u', password: 'p'.repeat(40), client_id: cid(++this.creds) } } }
  say(topic, m) { for (const k of this.conns) if (k.open && k.topics.has(topic)) k.message({ topic, text: JSON.stringify(m), retain: false }) }
  ping(t, id) { this.say(`allo/${this.login(t).account}`, { event_id: id, at: this.at() }) }
  cut() { for (const k of this.conns) if (k.open) k.end() }
  agent(t) { return Object.values(this.core.state.agents).find(a => a.title === t) }
  r(t) { return this.agent(t).sites[url] }
  login(t) { return this.vault.sites[url].agents[this.agent(t).id] }
  state(t) { return this.sites.status(this.agent(t))[0].state }
  count(what, from = 0) { return this.asked.filter(q => q.what === what && q.t >= from).length }
  async connect(t, how = {}, ms = 5 * S) { let x; this.sites.connect({ key: t, site: url, ...how }).then(y => { x = y }); await this.clock.run(ms); return x }
}
