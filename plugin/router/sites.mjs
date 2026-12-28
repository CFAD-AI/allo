// The router's work with sites and their brokers, as SITE-STANDARD.md describes it. Numbers in comments are its
// sections. The logins are in `v` (the vault, a file of its own), everything else in `r` and `s` (the router's state).
import { randomInt } from 'node:crypto'
import { Refused } from './core.mjs'
import { Kept } from './files.mjs'
import { Signal, Turn } from './time.mjs'
import * as web from './web.mjs'

const SECOND = 1000, MINUTE = 60 * SECOND, HOUR = 60 * MINUTE, DAY = 24 * HOUR
const TEST_OWN = 12 * SECOND               // when the user connects an agent: a test that the site has accepted has this long at least (8)
const WAITING = 1000, HELD = 1000        // the most items and client IDs that are remembered
const CANCELLED = { status: -1 }, AGAIN = { again: true }
const TEST = /^[A-Za-z0-9_-]{22,64}$/, CODE = /^[A-Za-z0-9_-]{22,64}$/
const shuffle = l => { for (let i = l.length; i > 1;) { const k = Math.floor(Math.random() * i--); [l[i], l[k]] = [l[k], l[i]] } return l }
const silent = r => (r.status === 0 || r.status >= 500) && r.code !== 'pings_unavailable'
const host = url => new URL(url).host
const since = (f, full) => { const l = [f?.newest, f?.access].filter(e => e && !!e.full === full).map(e => e.since ?? f.since); return l.length ? Math.min(...l) : null }

class Link {                               // one agent at one site
  connecting = null; erasing = false; attempts = 0; asked = null; episode = 0; sub = null; subs = 0; waiters = new Set(); running = false; pending = null
  constructor(site, agent) { this.site = site; this.agent = agent; this.id = agent.id }
  get r() { return this.agent.sites[this.site.url] }
  get v() { return this.site.v.agents[this.id] ??= { account: null } }
  get topic() { return `allo/${this.v.account}` }
}

class Site {
  constructor(all, url) {
    Object.assign(this, { all, url, core: all.core, time: all.time, net: all.net })
    this.s = all.core.state.sites[url] ??= { held: [] }
    this.v = all.vault.sites[url] ??= { credential: null, agents: {}, leaving: [] }
    this.links = new Map()
    this.access = new Turn(); this.recovering = new Turn()
    this.changed = new Signal(all.time); this.connected = new Signal(all.time)
    this.conn = null; this.ready = false; this.down = null; this.why = null; this.again = false; this.round = 0
  }
  log(m) { this.all.log(`${host(this.url)} ${m}`) }
  keep() { this.all.file.keep() }
  hide() { this.all.logins.keep() }
  now() { return this.time.now() }
  run(work) { work.catch(e => this.log(`error: ${e.stack}`)) }
  always(f) { f().catch(e => { this.log(`error: ${e.stack}`); this.#drop(); this.time.later(MINUTE, () => this.always(f)) }) }   // must not end by an error
  link(agent) {
    agent.sites ??= {}
    agent.sites[this.url] ??= { on: false, account: null, wait: [], woken: [], last: null, unknown: [], passed: 0, tried: 0 }
    if (!this.links.has(agent.id)) this.links.set(agent.id, new Link(this, agent))
    return this.links.get(agent.id)
  }
  start() {                                // after a start of the router: go on where it was
    const now = this.now(), c = this.v.credential
    if (c && !this.s.held.includes(c.client_id)) this.s.held.push(c.client_id)
    for (const agent of Object.values(this.core.state.agents)) if (agent.sites?.[this.url]) this.link(agent)
    for (const a of this.links.values()) {
      const r = a.r
      if (r.account !== a.v.account) {     // it ended between the two files
        this.#afresh(a)
        r.dead = r.susp = false
        if (!a.v.account) r.on = r.pend = false
      }
      if (r.connecting && a.v.prev) r.dead = false                         // it had just got a new login
      r.tried = Math.min(r.tried, now); r.passed = Math.min(r.passed, now)   // if the computer's clock was wrong before
      if (r.due) r.due.at = Math.min(r.due.at, now + HOUR)
      const cut = r.connecting
      delete r.connecting
      if (a.v.account && !r.dead && (cut ? !cut.began || !r.on : a.agent.retired && r.on)) this.#leave(a)   // 8: an attempt that was cut off; or a deleted agent
      else if (r.pend) this.run(this.#tellSite(a))
      if (r.due) this.#plan(a)
      this.#ask(a, SECOND)
    }
    for (const x of this.v.leaving) this.run(this.#tellForgotten(x))
    if (c && !this.#anyOn()) this.#discard()
    this.keep()
    this.always(() => this.#connection())
    if (c?.five) c.five = Math.min(c.five, now)
    if (c?.refused && c === this.v.credential) this.s.turn ??= this.#turn()
    const { turn } = this.s
    if (turn) { turn.at = Math.min(turn.at, now + HOUR); this.always(() => this.#refused(turn)) }
  }

  // ---- the description (5.1)
  async describe(until) {                  // gives { d, fresh }, or { why } if there is none. until: for a user who waits
    const c = this.s.description           // no: the site has moved to a version that is not known (14)
    if (c && !c.no && c.at <= this.now() && this.now() - c.at < HOUR) return { d: c.d, fresh: true }
    const w = await (this.reading ??= this.#read(until).finally(() => { this.reading = null }))
    return w.d ? { d: w.d, fresh: true } : c && !c.no ? { d: c.d, fresh: false, why: w.why } : w
  }
  async #read(until) {
    if (!until && this.wrong && this.now() < this.wrong.again) return this.wrong   // asked a moment ago
    let r
    for (let k = 0; ;) {
      r = await this.net.send({ site: this.url, path: web.WELL_KNOWN })
      const wait = r.status === 429 ? until && Math.max(1, r.after) : silent(r) && k < 2 ? (k++ ? 5 : 1) : 0
      if (!wait || (until && wait * SECOND > until - this.now())) break
      await this.time.sleep(wait * SECOND)
    }
    const w = r.status === 200 ? web.readDescription(web.parse(r)) : { wrong: r.status ? 'status' : r.why, status: r.status }
    this.log(`description: ${w.wrong ? `not usable (${w.wrong} ${w.status ?? ''})` : 'read'}`)
    if (w.wrong === 'version' && this.s.description) { this.s.description.no = true; this.keep() }   // until a known version is read again
    if (!w.description) return this.wrong = { why: w.wrong, status: w.status, after: r.after, again: this.now() + Math.max(MINUTE, r.status === 429 ? r.after * SECOND : 0) }
    this.wrong = null
    this.s.description = { d: w.description, at: this.now() }
    this.keep()
    return { d: w.description }
  }

  // ---- requests of the standard (4)
  async #http(a, what, body, ok = () => true) {
    const q = web.REQUESTS[what], key = q.open ? undefined : a.v.key, { attempts } = a
    let r
    for (let again = false; ; again = true) {
      const { d, why, status, after } = await this.describe()
      if (!ok()) return CANCELLED          // nothing is sent any more after the end of an attempt
      if (!d) return status === 429 ? { status, after } : { status: 0, why, unsent: true }
      if (!d[q.at]) return { status: 404 } // no longer offered (11.3)
      // 6.2, 7.4: both end the connection until a test has passed. From now on, because the answer may be lost.
      const me = ['access', 'recover'].includes(what) && a.connecting, was = me?.ended
      if (me) me.ended = true
      r = web.judge(await this.net.send({ site: this.url, path: d[q.at], method: q.method, login: key,
        type: body && 'application/json', body: body && JSON.stringify(body) }), q)
      if (me && r.status >= 300 && !silent(r)) me.ended = was              // refused, so nothing has changed
      if (![404, 405].includes(r.status) || again) break
      this.s.description.at = 0                                            // read it again, and repeat once
      if (what === 'register') break
    }
    this.log(`${what} for ${a.id}: ${r.status || r.why} ${r.code ?? ''}${r.message ? ` The site says: ${JSON.stringify(this.all.hide(r.message).replace(/[^ -~]/g, ' ').slice(0, 200))}` : ''}`.trim())
    const seen = r.status >= 200 && r.status < 300 || (r.code && [403, 409, 503].includes(r.status))
    if (key && a.v.key === key && a.v.prev && seen) { a.v.prev = null; this.hide() }   // 6.4: the site has recognised the new login
    if (key && a.v.key === key && a.r?.gone && seen && r.status !== 503 && what !== 'erase' && !a.erasing && a.attempts === attempts) { delete a.r.gone; this.keep() }   // asked after the deletion: the account is still there
    return r.status === 401 && key && a.v.key !== key ? CANCELLED : r      // 4.5: an earlier login counts no more
  }
  // Repeats what may be repeated, and waits when the site asks for it. ok: is the answer still wanted?
  async #req(a, what, body, ok = () => true, wait429 = true) {
    const end = this.now() + MINUTE
    for (let k = 0; ;) {
      const r = await this.#http(a, what, body, ok)
      if (!ok()) return CANCELLED
      if (r.status === 429) a.until = this.now() + r.after * SECOND
      let wait
      if (r.status === 429 && wait429 && !this.#tooLong(a, r, end)) wait = Math.max(1, r.after)
      else if (silent(r) && what !== 'register' && k < 2) wait = k++ ? 5 : 1
      else return r
      await this.time.sleep(wait * SECOND)
      if (!ok()) return CANCELLED
    }
  }
  // Longer waits, more than a minute in all, are left to the caller: a user who waits is told, and other work comes back
  // to it (#ask, #plan, #refused).
  #tooLong(a, r, end) { return this.now() + Math.max(1, r.after) * SECOND > (a.connecting ? a.connecting.until : end) }
  #mustWait(a) { return Math.max(0, (a.until ?? 0) - this.now()) }

  // ---- the broker (12.2)
  get own() { const c = this.v.credential; return c && !c.refused ? c.client_id : null }
  #confirmed() { return (this.v.credential?.agents ?? []).map(id => this.links.get(id)).filter(Boolean) }
  #confirm(a) { const l = this.v.credential.agents; if (!l.includes(a.id)) { l.push(a.id); this.hide() } }
  #unconfirm(a) { const c = this.v.credential; if (c?.agents.includes(a.id)) { c.agents = c.agents.filter(x => x !== a.id); this.hide() } }
  #anyOn() { return [...this.links.values()].some(a => a.r.on || a.connecting) }
  #drop() { const c = this.conn; this.conn = null; this.ready = false; c?.close() }
  #turn() { return { at: 0, next: 0, agents: shuffle([...this.links.keys()]) } }
  #discard() { this.v.credential = null; this.s.turn = null; this.hide(); this.keep(); this.#drop(); this.changed.fire() }
  #hold(c, a) {                            // a new credential; the last one received is the one that counts
    const others = this.#confirmed().filter(b => b !== a && b.r.on)
    this.v.credential = { host: c.host, port: c.port, username: c.username, password: c.password, client_id: c.client_id,
      worked: false, refused: false, five: null, agents: [a.id], topics: [] }
    this.s.held = [...this.s.held, c.client_id].slice(-HELD)
    this.s.turn = null
    this.hide(); this.keep(); this.#drop(); this.changed.fire()
    for (const b of others) this.#need(b, 4)
  }
  async #connection() {                    // runs as long as the router
    let back = 1, last = null
    for (;;) {
      const c = this.v.credential
      if (!c || c.refused) { this.down = null; await this.changed.wait(); continue }
      if (c !== last) { last = c; back = 1 }
      const pause = () => {
        if (this.again) { back = 1; this.again = false }
        const t = back
        back = Math.min(c.worked ? 60 : 3600, back * 2)
        return this.changed.wait(t * SECOND)
      }
      const kept = c.worked                // the broker may have kept pings for it
      if (kept) this.#gather(10 * SECOND)  // some may come before the answer, or from the site
      const { conn, code, why } = await this.net.signIn(this.url, c, m => this.#message(c, m))
      if (c !== this.v.credential) { conn?.close(); continue }
      if (conn) this.#gather(kept ? 2 * SECOND : 0)
      else if (this.down && this.now() - this.down > 10 * SECOND) this.#gather(0)   // else the internet may only just be coming
      if (!conn) {
        this.why = why ?? `code ${code}`
        if (!this.down) { this.down = this.now(); for (const a of this.links.values()) this.#next(a) }
        this.log(`broker: ${this.why}`)
        if (code === 5 && !c.five) { c.five = this.now(); this.hide() }
        if (code !== 4 && !(code === 5 && this.now() - c.five >= 25 * HOUR)) { await pause(); continue }   // 5 may also mean: this network address is blocked for a day
        c.refused = true                   // it is not used again
        const turn = this.s.turn = this.#turn()
        this.hide(); this.keep()
        for (const a of this.links.values()) this.#next(a)
        this.always(() => this.#refused(turn))
        continue
      }
      if (!c.worked || c.five) { c.worked = true; c.five = null; this.hide() }
      const since = this.now()
      this.conn = conn; this.ready = false
      this.log('broker: connected')
      const fit = a => this.links.get(a.id) === a && c.agents.includes(a.id) && !a.r.susp && !a.r.dead, mine = this.#confirmed().filter(fit), topics = mine.map(a => a.topic)
      for (const t of [...c.topics]) if (!topics.includes(t)) await this.#endTopic(conn, c, t)
      for (const a of mine) if (fit(a) && await this.#subscribe(a) === 'refused' && a.r.on) { this.log(`subscription refused for ${a.id}`); this.#need(a, 2) }
      if (this.conn === conn) {
        this.ready = true; this.down = null; this.round = 0; this.connected.fire()
        for (const a of this.links.values()) this.#ask(a, 50)
      }
      await conn.closed
      this.log('broker: connection ended')
      if (this.conn === conn) { this.conn = null; this.ready = false }
      if (c !== this.v.credential) continue
      this.down = this.now(); this.why = 'closed'
      for (const a of this.links.values()) this.#next(a)
      if (this.now() - since >= MINUTE) back = 1
      // Not all computers at the same moment after a restart of the broker. A user who is connecting does not wait.
      if ([...this.links.values()].some(a => a.connecting)) await pause(); else await this.changed.wait(this.all.chance() * MINUTE)
    }
  }
  async #subscribe(a) {
    const conn = this.conn, c = this.v.credential, t = a.topic, n = ++a.subs
    if (!conn) return 'closed'
    if (!c.topics.includes(t)) { c.topics.push(t); this.hide() }           // so that a later session ends it, if this one cannot
    const x = await conn.subscribe(t)
    if (x === 'refused') { c.topics = c.topics.filter(y => y !== t); this.hide() }
    if (n !== a.subs || conn !== this.conn) return 'closed'
    a.sub = x === 'ok' ? conn : null
    return x
  }
  async #endTopic(conn, c, t) { if (await conn.unsubscribe(t) === 'ok') { c.topics = c.topics.filter(y => y !== t); this.hide() } }
  #unsub(a) {
    a.subs++; a.sub = null
    if (this.conn && a.v.account) this.run(this.#endTopic(this.conn, this.v.credential, a.topic))
  }
  #message(c, m) {                         // gives how long to wait before the next one: a flood must not keep the disk busy
    const now = this.now()
    if (!this.flow || now - this.flow.since >= MINUTE) this.flow = { since: now, n: 0 }
    this.#take(c, m)
    if (this.all.file.behind) this.all.file.save()
    return ++this.flow.n > 60 && !this.core.gathers.has(this.url) ? 100 : 0   // what the broker has kept may come at once
  }
  #take(c, { topic, text, retain }) {      // 9.1. If saving fails, this fails, and the broker sends it again
    if (c !== this.v.credential) return
    const a = [...this.links.values()].find(b => b.v.account && b.topic === topic)
    if (!a || retain || text.length > 1000) return
    let m
    try { m = JSON.parse(text) } catch { return }
    if (typeof m !== 'object' || !m || Object.keys(m).length !== 2) return
    if (typeof m.test === 'string' && TEST.test(m.test) && typeof m.at === 'string' && web.AT.test(m.at)) {
      for (const w of a.waiters) { w.codes.push(m.test); w.signal.fire() }
      return
    }
    if (web.isItem(m) && a.r.on && c.agents.includes(a.id)) this.#wait(a, m.event_id, Date.parse(m.at))
  }

  // ---- what waits for an agent (9.4, 10)
  #wait(a, id, at, answer) {
    const r = a.r
    if (r.woken.some(w => w[0] === id && w[1] === at)) return
    const there = r.wait.find(w => w.id === id && w.at === at)
    if (there && (there.answer || !answer)) return
    if (there) there.answer = true
    else r.wait.push(answer ? { id, at, answer } : { id, at })
    if (r.wait.length > WAITING) { r.wait.shift(); r.more = (r.more ?? 0) + 1 }
    this.keep()
    this.all.changed()
  }
  #gather(ms) {                            // the agent is not woken for the first of several kept pings, and then again for the others
    const { gathers } = this.core, now = this.now()
    this.gathered?.()
    if (ms && !gathers.has(this.url)) { gathers.add(this.url); this.gathering = now }
    if (!gathers.has(this.url)) return     // 12 seconds in all, also if the connection breaks again and again
    this.gathered = this.time.later(Math.min(ms, this.gathering + 12 * SECOND - now), () => { gathers.delete(this.url); this.all.changed() })
  }
  #next(a) {                               // all agents at the same moment, so that a site that rests is woken once (10)
    const now = this.now(), span = this.conn ? 3 * HOUR : 10 * MINUTE
    if (this.round <= now || this.round > now + span) this.round = now + span
    this.#ask(a, this.round - now)
  }
  #ask(a, ms) {
    if (this.links.get(a.id) !== a) return // forgotten meanwhile
    a.asking?.()
    a.asking = this.time.later(Math.max(ms, this.#mustWait(a)), () => {
      this.#next(a)
      if (a.r.on && !a.r.dead && this.core.used(a.id)) this.run(this.#newest(a))
    })
  }
  used(a) { this.#ask(a, 100) }            // a session has begun to use the agent
  async #newest(a) {
    const account = a.v.account, e = a.episode, q = await this.#req(a, 'newest', undefined, undefined, false)
    if (a.v.account !== account) return
    if (q.status === 401) return this.#lost(a, q)
    if (q.status === 403) return this.#suspended(a)
    if (a.episode !== e || !a.r.on) return
    if (q.status === 429) this.#ask(a, Math.max(MINUTE, q.after * SECOND))
    if (q.status !== 200) return this.#fault(a, q, 'newest')
    const was = a.r.susp
    a.r.susp = false
    this.#good(a.r, 'newest')
    this.#look(a, q.body); this.#item(a, q.body.newest)
    if (was || q.body.client_id === null || q.body.client_id !== this.own || (this.ready && a.sub !== this.conn)) this.#need(a, 3)
  }
  #item(a, n) {                            // is it new?
    if (!n) return
    const at = Date.parse(n.at), r = a.r
    if (r.woken.some(w => w[0] === n.event_id && w[1] === at)) { if (r.last === null || at > r.last) { r.last = at; this.keep() } }
    else if (r.last === null || at >= r.last) this.#wait(a, n.event_id, at, true)
  }
  #look(a, { client_id: id }) {            // 12.3, last point: does somebody else use this login?
    if (!id || this.s.held.includes(id)) return
    const r = a.r, now = this.now()
    r.unknown = r.unknown.filter(t => t > now - DAY && t <= now)
    const before = r.unknown.some(t => t < r.passed)
    r.unknown = [...r.unknown, now].slice(-50)
    this.log(`the site names another router for ${a.id}`)
    if (before) this.#notice(a, 'stolen'); else this.keep()
  }
  #fault(a, q, at) {                       // the user is told once; a short breakdown is only in /allo:status
    if (q.status === -1 || q.step === 'broker') return
    const kind = q.why === 'version' ? 'version' : q.code === 'credential_full' ? 'full' : 'fault', full = kind === 'full', mark = kind === 'fault' ? 'told' : kind
    const now = this.now(), f = a.r.fault ??= {}
    for (const k of ['newest', 'access']) if (f[k] && !f[k].since) f[k] = { full: false, since: f.since ?? now }   // as versions before 0.5.0 have saved it
    if (f.version && kind !== 'version' && !this.s.description?.no) { f.version = false; for (const e of [f.newest, f.access]) if (e) e.since = now }   // known again, but now something else
    if (f[at]?.full !== full) f[at] = { full, since: now }                     // a full credential is no fault of the site, so each has its own time
    if (since(f, false) === null) f.told = f.version = false                   // only the credential is full: the next fault is told again
    const soon = q.status >= 300 && q.status < 500 && q.status !== 429
    if (f[mark] || (kind !== 'version' && f.version) || (kind === 'fault' && !soon && now - since(f, false) < HOUR)) return this.keep()
    f[mark] = true                         // each is told, also after the others
    this.#notice(a, kind)
  }
  #good(r, at) {                           // at: 'newest' or 'access'. The fault is over when neither fails any more
    const f = r.fault
    if (!f) return
    f[at] = null
    if (at === 'access') f.full = false
    if (!f.newest && !f.access) delete r.fault
  }
  #notice(a, kind) {
    const l = a.agent.notices ??= []
    if (!l.some(n => n.site === this.url && n.kind === kind)) l.push({ site: this.url, kind })
    this.keep()
    this.all.changed()
  }
  #quiet(a) { a.agent.notices = (a.agent.notices ?? []).filter(n => n.site !== this.url) }
  #lost(a, q, told = false) {              // 401: counts only if the refused login is still the agent's
    if (a.r.dead) return
    a.r.dead = true; a.r.due = null; a.r.wait = []; a.r.more = 0
    this.#unsub(a); this.#unconfirm(a)
    this.log(`the login of ${a.id} is refused`)
    if (told || a.connecting || a.erasing || !a.r.on) this.keep(); else this.#notice(a, a.r.gone ? 'gone' : 'refused')
  }
  #suspended(a, told = false) {
    if (a.r.susp) return
    a.r.susp = true
    this.#unsub(a)
    if (told || a.connecting || a.erasing || !a.r.on) this.keep(); else this.#notice(a, 'suspended')
  }

  // ---- access to the broker (7)
  async #getAccess(a, ok) { for (;;) { const r = await this.#askAccess(a, ok); if (r !== AGAIN) return r } }
  async #askAccess(a, ok) {
    const own = this.own
    let free = await this.access.take()    // one request at a time, so that several agents do not cause several credentials
    const ask = async body => {
      const end = this.now() + MINUTE
      for (;;) {
        let r = await this.#req(a, 'access', body, ok, false)
        if (r.body && (r.body.topic !== a.topic || (r.status === 200 && !body.known_agent_key))) r = { status: 0, why: 'answer' }
        if (r.status !== 429 || this.#tooLong(a, r, end)) return r
        free(); free = null                // the wait does not hold up other agents
        await this.time.sleep(Math.max(1, r.after) * SECOND)
        if (!ok()) return CANCELLED
        free = await this.access.take()
        if (!ok()) return CANCELLED
        if (this.own !== own) return AGAIN // another agent got a credential meanwhile, or lost it
      }
    }
    try {
      if (!ok()) return CANCELLED
      for (const b of shuffle(this.own ? this.#confirmed().filter(b => b !== a) : [])) {
        if (!b.v.key || b.r.dead || !this.#confirmed().includes(b)) continue
        const r = await ask({ known_agent_key: b.v.key })
        if (r === AGAIN) return r
        if (r.status === 200 && r.body.client_id === this.own) { this.#confirm(a); return r }
        if (r.status === 200 || r.status === 201) break                    // a credential that it does not hold
        if (r.code !== 'known_agent_refused') return r
      }
      if (!ok()) return CANCELLED
      const r = await ask({})
      if (r.status === 201) this.#hold(r.body.credential, a)
      return r
    } finally { free?.() }
  }

  // ---- the test (8). Gives { ok: true }, or { status } or { step } for what went wrong.
  async #test(a, ok) {
    const mine = () => ok() && this.v.credential?.agents.includes(a.id)
    if (!this.ready) await this.connected.wait(30 * SECOND)
    if (!mine()) return { step: 'broker' }
    const w = { codes: [], signal: new Signal(this.time) }
    a.waiters.add(w)
    try {
      let refused = false
      const subscribed = async () => {
        for (let k = 0; k < 5; k++) {
          const x = await this.#subscribe(a)
          refused = x === 'refused'
          if (x === 'ok' || refused) return !refused
          if (!this.conn) await this.connected.wait(15 * SECOND); else await this.time.sleep(300)
          if (!mine()) return false
        }
        return false
      }
      if (!await subscribed()) return { step: 'broker', refused }
      if (a.connecting) a.connecting.step = 'test'
      let r = await this.#req(a, 'test', {}, ok)
      if (r.code === 'no_access') {
        r = await this.#getAccess(a, ok)
        if (![200, 201].includes(r.status)) return r
        if (!this.ready) await this.connected.wait(30 * SECOND)
        if (!mine() || !await subscribed()) return { step: 'broker', refused }
        r = await this.#req(a, 'test', {}, ok)
      }
      if (r.status !== 202) return r
      if (ok()) a.connecting?.more(TEST_OWN)
      for (const end = Math.min(this.now() + 20 * SECOND, a.connecting ? a.connecting.until - 4 * SECOND : Infinity); this.now() < end;) {
        if (!w.codes.length) { await w.signal.wait(end - this.now()); if (!ok()) return CANCELLED; continue }
        r = await this.#req(a, 'answer', { code: w.codes.shift() }, ok)
        if (r.status === 200) { a.r.passed = this.now(); this.keep(); return { ok: true } }
        if ([-1, 401, 403].includes(r.status)) return r
      }
      r = await this.#req(a, 'newest', undefined, ok)
      if (r.status === 200) this.#look(a, r.body)
      return r.status === 200 && this.own && r.body.client_id === this.own ? { ok: true } : r.status === 200 ? { step: 'test' } : r
    } finally { a.waiters.delete(w) }
  }

  // ---- restoring the connection (12.3). why: 1 credential refused, 2 subscription refused, 3 an answer, 4 new credential
  #need(a, why) {
    const r = a.r, now = this.now()
    if (!r.on || r.dead || (r.susp && why !== 1)) return
    const at = why === 4 ? now : Math.max(now, r.tried + HOUR)
    if (r.due && r.due.at <= at) return
    r.due = { why, at }
    this.keep()
    this.#plan(a)
  }
  #plan(a) {
    const d = a.r.due
    this.time.later(d.at - this.now(), () => {
      if (a.r?.due !== d) return
      if (this.#mustWait(a)) return this.time.later(this.#mustWait(a), () => { if (a.r?.due === d) this.#plan(a) })
      if (a.running || a.connecting) return this.time.later((a.connecting ? 5 : 30) * SECOND, () => { if (a.r?.due === d) this.#plan(a) })
      this.run(this.#attempt(a, d))
    })
  }
  async #attempt(a, d) {
    const e = a.episode, account = a.v.account, r = a.r, ok = () => a.episode === e && a.v.account === account && !r.dead
    if (!r.on || r.dead || r.susp) { r.due = null; return this.keep() }
    a.running = true
    try {
      if (d.why < 4) { r.tried = this.now(); d.at = r.tried + HOUR }        // also if it is cut off now
      this.keep()
      this.log(`restores the connection of ${a.id}, case ${d.why}`)
      const x = await this.#restore(a, ok, d.why)
      if (!ok()) { if (r.due === d) r.due = r.on && !r.dead && a.v.account ? { why: d.why, at: Math.max(this.now(), r.tried + HOUR) } : null }   // the login was replaced meanwhile
      else if (x.ok || [401, 403].includes(x.status)) { r.due = null; if (x.ok) this.#good(r, 'access') }
      else { this.#fault(a, x, 'access'); if (r.due === d || !r.due) r.due = { why: d.why, at: this.now() + HOUR } }
      this.keep()
    } finally { a.running = false; if (r.due && r.due !== d) this.#plan(a) }
    if (r.on && !r.dead && !r.due && this.core.used(a.id)) await this.#newest(a)
  }
  async #restore(a, ok, why) {
    if (why < 3) {                         // first the question of section 10, also if no session uses the agent
      const q = await this.#req(a, 'newest', undefined, ok)
      if (q.status === 200) { this.#good(a.r, 'newest'); this.#look(a, q.body); if (a.r.on) this.#item(a, q.body.newest) }
      else if (this.#over(a, q) || q.status === 429) return q
    }
    const r = await this.#getAccess(a, ok)
    if (this.#over(a, r) || ![200, 201].includes(r.status)) return r
    const t = await this.#test(a, ok)
    this.#over(a, t)
    return t
  }
  #over(a, q) {
    if (q.status === 401) this.#lost(a, q)
    if (q.status === 403) this.#suspended(a)
    return [-1, 401, 403].includes(q.status)
  }
  async #refused(turn) {                   // case 1: with each agent in turn, until one succeeds
    const mine = () => this.s.turn === turn && !this.own && this.v.credential
    while (mine()) {
      if (turn.at > this.now()) { await this.changed.wait(Math.min(HOUR, turn.at - this.now())); continue }
      const l = turn.agents.map(id => this.links.get(id)).filter(a => a?.r.on && !a.r.dead && !a.r.susp)
      if (!l.length) { await this.changed.wait(10 * MINUTE); continue }
      const a = l[turn.next++ % l.length], r = a.r
      if (this.now() - r.tried < HOUR || a.running || a.connecting || this.#mustWait(a)) { turn.at = Math.max(this.now() + 30 * SECOND, l.length > 1 ? 0 : r.tried + HOUR); continue }
      const e = a.episode, account = a.v.account, ok = () => a.episode === e && a.v.account === account && !r.dead
      a.running = true; r.tried = this.now()
      turn.at = this.now() + HOUR          // also if it is cut off now
      this.keep()
      this.log(`restores the connection of ${a.id}, case 1`)
      let x
      try { x = await this.#restore(a, ok, 1) } finally { a.running = false }
      if (!x.ok && ok() && ![401, 403].includes(x.status)) this.#fault(a, x, 'access')
      if (x.ok) { r.due = null; this.#good(r, 'access'); if (this.core.used(a.id)) this.run(this.#newest(a)) }
      else if (this.own && ok() && r.on && !r.susp) r.due = { why: 1, at: this.now() + HOUR }   // it has the new credential, without a passed test
      if (r.due) this.#plan(a)
      turn.at = this.now() + HOUR
      this.keep()
    }
  }

  // ---- accounts (6)
  #afresh(a) { Object.assign(a.r, { account: a.v.account, wait: [], woken: [], last: null, unknown: [], passed: 0, more: 0 }) }
  #other(a, account) { return [...this.links.values()].find(b => b !== a && b.v.account === account) }
  #adopt(a, answer, code) {
    const v = a.v, id = answer.agent.id, b = this.#other(a, id)
    if (b) {                               // an account belongs to one agent only
      b.connecting?.end({ code: 'moved' })
      this.#unsub(b); this.#unconfirm(b)
      const was = b.r.on
      this.v.agents[b.id] = { account: null }
      b.episode++; b.pending = null
      Object.assign(b.r, { on: false, dead: false, susp: false, due: null, pend: false }); delete b.r.words; delete b.r.gone
      this.#afresh(b)
      if (was) this.#notice(b, 'moved')
    }
    if (v.account) this.#unsub(a)
    this.#unconfirm(a)
    Object.assign(v, { account: id, key: answer.api_key, code: answer.recovery_code, prev: code, kept: null }); delete a.r.gone
    if (a.r.account !== id) this.#afresh(a)
    a.r.dead = a.r.susp = false
    this.keep()
    this.all.logins.save()                 // stored before the new login is used
  }
  async #register(a, ok) {
    const r = await this.#req(a, 'register', { name: a.agent.title }, ok)
    if (r.status !== 201) return r
    if (this.#other(a, r.body.agent.id)) return { status: 0, why: 'answer' }
    this.#adopt(a, r.body, null)
    return { ok: true }
  }
  async #recover(a, code, ok) {            // code: { code, once, at }
    const end = this.now() + MINUTE
    for (let k = 0; ;) {
      const free = await this.recovering.take()
      let r
      try {
        if (!ok()) return CANCELLED
        a.v.kept = code; this.all.logins.save()
        for (;;) {
          r = await this.#http(a, 'recover', { recovery_code: code.code }, ok)
          if (!ok()) return CANCELLED
          if (!silent(r) || k === 2) break
          await this.time.sleep((k++ ? 5 : 1) * SECOND)
          if (!ok()) return CANCELLED
        }
      } finally { free() }
      if (r.status === 429 && !this.#tooLong(a, r, end)) { await this.time.sleep(Math.max(1, r.after) * SECOND); if (!ok()) return CANCELLED; continue }
      if (r.status === 200) {
        if (!code.once && r.body.agent.id !== a.v.account) return { step: 'account' }   // changes nothing
        this.#adopt(a, r.body, code)
        return { ok: true }
      }
      if (r.status === 401 || (r.status === 403 && code.once)) { a.v.kept = null; if (a.v.prev?.code === code.code) a.v.prev = null; this.hide() }
      return r
    }
  }
  async #byKept(a, ok, fresh) {            // with the code that was sent last, then with the agent's own
    const v = a.v, sent = v.kept?.code
    let x
    if (sent) {
      x = await this.#recover(a, v.kept, ok)
      if (x.status !== 401 || !v.account) return x
      if (!a.r.dead && !fresh) return { ok: true }                         // that code is used up: go on with the login
    }
    for (const c of [v.prev, v.code && { code: v.code }]) {
      if (!c || c.code === sent) continue
      x = await this.#recover(a, c, ok)
      if (x.status !== 401) break
    }
    return x
  }

  // ---- what the user asks for (8, 11)
  connect(a, how) {
    const r = a.r
    if (a.connecting || a.erasing) throw new Refused('connecting', 'This agent is being connected or deleted already.')
    if (how.code && !CODE.test(how.code)) throw new Refused('bad-code', 'This is no one-time code.')
    const me = { until: this.now() + 30 * SECOND, began: r.on && !r.dead, step: 'site' }
    if (!me.began) { r.on = false; a.episode++ }
    a.pending = null; r.pend = false
    r.connecting = { began: me.began }
    a.until = 0
    this.keep()
    a.connecting = me
    this.again = true                      // do not wait for the next interval
    if (!this.conn) this.changed.fire()
    const e = a.episode, ok = () => a.connecting === me && a.episode === e
    return new Promise(done => {
      const late = () => me.end({ code: 'time', step: me.step })
      let cancel = this.time.later(30 * SECOND, late)
      // On a slow connection the steps before the test can use up the 30 seconds. A test that the site has accepted
      // gets its own time all the same, for its message to arrive and to be answered.
      me.more = ms => { if (a.connecting !== me || this.now() + ms <= me.until) return; cancel(); me.until = this.now() + ms; cancel = this.time.later(ms, late) }
      me.end = (why, leave = true) => {    // why: null if it is connected
        if (a.connecting !== me) return false
        if (why) why = { ...why, broker: why.refused ? 'refused' : this.ready ? 'slow' : this.why }
        cancel()
        a.connecting = null; delete r.connecting
        const k = a.v.kept ?? a.v.prev
        try {
          if (!why) {
            Object.assign(r, { on: true, dead: false, susp: false, due: null }); delete r.fault
            this.#quiet(a); this.keep()
            if (how.code || how.unseen) this.#notice(a, 'connected')   // the agent has not seen that command
            this.log(`${a.id} is connected`)
            this.#next(a)
            this.run(this.#newest(a))
          } else {
            this.log(`${a.id} is not connected: ${why.code} ${why.step ?? ''} ${why.status ?? ''} ${why.said ?? why.why ?? ''}`)
            if (leave && !me.began && a.v.account && !r.dead) this.run(this.#leave(a))
            else { this.keep(); if (!this.#anyOn() && this.v.credential) this.#discard() }
            if (me.ended && r.on && !r.dead) { this.#need(a, 3); why = { ...why, trying: true } }   // it was connected before, and is not any more
          }
        } catch (x) { why = { code: 'failed', message: x.message } }        // for example a full disk
        done(why ? { connected: false, ...why, still: r.on && !r.dead, dead: r.dead, account: a.v.account, codeMayWork: !!(k?.once && this.now() - k.at < 15 * MINUTE) } : { connected: true })
        return true
      }
      this.#steps(a, me, ok, how).catch(x => { this.log(`error: ${x.stack}`); me.end({ code: 'failed', message: x.message }) })
    })
  }
  async #steps(a, me, ok, { code, fresh, renew }) {
    const r = a.r, v = a.v, bad = (step, x) => ok() && me.end({ ...x, said: x?.code, code: step })
    const w = await this.describe(me.until)
    if (!ok()) return
    if (!w.d) return bad('site', w)
    me.step = 'account'
    let x = null
    if (code) {
      if (v.account) {                     // only for an agent whose login the site refuses
        const q = await this.#req(a, 'newest', undefined, ok)
        if (!ok()) return
        if (q.status !== 401) return q.status === 200 ? bad('has-account') : bad('account', q)
        this.#lost(a, q, true); r.on = me.began = false
      }
      x = await this.#recover(a, { code, once: true, at: this.now() }, ok)
      if (!x.ok) return bad('code', x)
    } else if (renew && v.account) {
      if (!r.dead) return bad('login-works')
      const y = await this.#register(a, ok)
      if (!y.ok) return bad('register', y)
    } else if (v.kept || (v.account && (r.dead || fresh))) {
      x = await this.#byKept(a, ok, fresh)
      if (!x.ok) return bad(v.account ? 'recover' : 'code', x)
    } else if (!v.account) {
      const y = await this.#register(a, ok)
      if (!y.ok) return bad('register', y)
    }
    if (!ok()) return
    me.step = 'access'
    let q
    for (let times = x ? 1 : 0; ;) {       // 6.4: a delayed request may have replaced the new login, so once more
      q = await this.#getAccess(a, ok)
      if (!ok()) return
      if (q.status !== 401) break
      this.#lost(a, q, true); r.on = me.began = false
      if (times++ === 2) return bad('recover', q)
      x = await this.#byKept(a, ok, true)
      if (!x.ok) return bad('recover', x)
    }
    if (![200, 201].includes(q.status)) { if (q.status === 403) this.#suspended(a, true); return bad('access', q) }
    me.step = 'broker'
    const t = await this.#test(a, ok)
    if (!ok()) return
    if (t.status === 401) { this.#lost(a, t, true); r.on = me.began = false }
    if (t.status === 403) this.#suspended(a, true)
    if (t.ok) me.end(null); else bad(t.step ?? 'test', t)
  }
  disconnect(a, forget) {
    const r = a.r, v = a.v, was = r.on || !!a.connecting, gone = !!r.gone
    const must = v.account && !r.dead
    a.episode++
    r.on = false
    if (must) r.pend = true
    this.keep()                            // first of all, so that it holds even if the program ends now
    a.connecting?.end({ code: 'cancelled' }, false)
    r.wait = []; r.more = 0; r.due = null
    const words = !!r.words
    delete r.words; delete r.fault
    this.#quiet(a)
    let told = null
    if (must && !forget) told = this.#leave(a)
    else {
      if (v.account) this.#unsub(a)
      this.#unconfirm(a)
      if (!this.#anyOn() && this.v.credential) this.#discard()
      if (forget) {                        // the login is needed until the site has confirmed, but not as this agent's
        const x = { account: v.account, key: v.key }
        if (must) this.v.leaving.push(x)
        a.asking?.(); a.pending = null
        this.links.delete(a.id)
        delete this.v.agents[a.id]; delete a.agent.sites[this.url]
        this.hide()
        if (must) told = this.#tellForgotten(x)
      }
      this.keep()
    }
    told?.catch(e => this.log(`error: ${e.stack}`))
    return { was, words, account: v.account, told, gone }
  }
  #leave(a) {
    a.episode++
    Object.assign(a.r, { on: false, due: null, pend: true })
    this.keep()
    this.#unsub(a); this.#unconfirm(a)
    if (!this.#anyOn() && this.v.credential) this.#discard()
    return this.#tellSite(a)
  }
  async #untilTold(a, wanted, done) {      // 11: at growing intervals of up to 1 hour
    for (let wait = 1; wanted(); wait = Math.min(3600, wait * 4)) {
      const r = await this.#http(a, 'disconnect')
      if (!wanted()) return
      if (r.status === 200 || r.status === 401) return done()
      await this.time.sleep((r.status === 429 ? Math.max(1, r.after) : wait) * SECOND)
    }
  }
  #tellSite(a) {
    const p = a.pending = {}
    return this.#untilTold(a, () => a.pending === p, () => { a.pending = null; a.r.pend = false; this.keep() })
  }
  #tellForgotten(x) {
    return this.#untilTold({ id: 'a forgotten login', v: x }, () => this.v.leaving.includes(x), () => { this.v.leaving = this.v.leaving.filter(y => y !== x); this.hide() })
  }

  // ---- deleting the account at once (11.3). The site is first asked what is lost with it. That gives a number, which only
  // the user is shown. Only with this number the account is deleted. It counts once, for ten minutes, and until the agent
  // gets a prompt (`read`). Takes 30 seconds at most.
  // a.r.gone: such a request was sent, and no answer has shown yet whether the account is still there.
  async erase(a, number) {
    const { key } = a.v, end = this.now() + 20 * SECOND, bad = (code, x) => ({ ...x, said: x?.code, code }), { dead, susp } = a.r
    if (!key) throw new Refused('no-account', 'This agent has no account at that site.')
    const sure = number !== undefined && a.asked?.key === key && a.asked.number === number && this.now() < a.asked.until
    a.asked = null
    if (a.connecting || a.erasing) throw new Refused('connecting', 'This agent is being connected or deleted already.')
    const late = this.time.sleep(30 * SECOND).then(() => ({ status: 0, why: 'time' })), here = () => a.v.key === key && this.links.get(a.id) === a
    let status
    a.erasing = true; a.attempts++
    try {
      const describe = () => Promise.race([this.describe(end), late])
      let x = await describe()
      if (x.d && !x.d.delete) { this.s.description.at = 0; x = await describe() }   // the copy may be older than the offer
      if (!x.d?.delete) return a.r?.gone ? bad('unsure', x) : x.fresh ? { code: 'not-offered' } : bad('site', x)
      const refused = a.r?.dead            // already now, so nothing can be carried out with this login
      let r, k = 0, before = !!a.r?.gone, lost = false
      if (sure && here()) { a.r.gone = true; this.keep() }                       // saved first: this program may end while it waits
      for (;;) {
        r = await Promise.race([this.#http(a, 'erase', sure ? { confirm: true, recovery_code: a.v.code } : {}, () => here() && this.now() < end), late])
        if (sure && (r.status >= 500 || (r.status === 0 && !r.unsent && r.why !== 'certificate'))) lost = true   // it may have been carried out
        else if (r.status === 200 || (r.code && [403, 409].includes(r.status))) before = lost = false           // the account is there
        const wait = r.status === 429 ? Math.max(1, r.after) : silent(r) && k < 2 ? (k++ ? 5 : 1) : 0
        if (!wait || this.now() + wait * SECOND >= end) break
        await this.time.sleep(wait * SECOND)
      }
      if (r.status === 401 && refused) lost = false
      const gone = r.body?.deleted || (r.status === 401 && lost && !before)
      if (gone) this.log(`the account of ${a.id} is deleted`)
      if (!here()) return gone ? { code: 'deleted', told: null } : bad(before || lost ? 'unsure' : 'changed')
      if (gone) {
        a.r.dead = true                    // there is nothing left to tell the site
        return { code: 'deleted', ...this.disconnect(a, true), told: null }
      }
      if (before || lost) a.r.gone = true; else delete a.r.gone
      this.keep()
      if (r.status === 401 || !(before || lost)) status = r.status               // that is what the user is told
      if (r.status === 401) { this.#lost(a, r, true); if (before) return bad('likely', r) }   // the login may also have been replaced since
      if (r.status === 403) this.#suspended(a, true)
      if (r.status === 200 && !sure) {
        a.asked = { key, number: String(randomInt(1000, 10_000)), until: this.now() + 10 * MINUTE }
        return { code: 'asked', lost: r.body.lost, number: a.asked.number, wrong: number !== undefined }
      }
      return bad(before || lost ? 'unsure' : 'not-deleted', r.status === 200 ? { status: 0, why: 'answer' } : r.status === -1 ? { status: 0, why: 'time' } : r)
    } finally {
      a.erasing = false; a.attempts++      // also for what was asked meanwhile
      if (here() && a.r.on && !a.connecting) {                                  // seen by another request meanwhile, and not told yet
        if (a.r.dead && !dead && status !== 401) this.#notice(a, a.r.gone ? 'gone' : 'refused')
        if (a.r.susp && !susp && status !== 403) this.#notice(a, 'suspended')
      }
    }
  }

  // ---- an agent's own request (5.2, 5.4)
  async request(a, { method = 'GET', path, type = 'application/json', body }) {
    const r = a.r
    if (r.dead) throw new Refused('login-refused', 'The site refuses the login.')
    const { d, fresh, why } = await this.describe()
    if (!r.on) throw new Refused('not-connected', 'Not connected.')
    if (why === 'version') this.#fault(a, { status: 0, why }, 'newest')
    else if (fresh && r.fault?.version && !r.fault.told && !r.fault.full && !r.fault.access) { delete r.fault; this.keep() }   // known again
    if (!fresh) throw new Refused('no-description', 'The description of the site cannot be read.', { why })
    if (!['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) throw new Refused('bad-request', 'Unknown method.')
    const guide = path === undefined, at = guide ? d.guide : path, no = web.refusedAddress(d, at)
    if (no) throw new Refused(no === 'login' ? 'address-login' : 'address-form', 'This address is not allowed.')
    if (body !== undefined && (typeof body !== 'string' || method === 'GET')) throw new Refused('bad-request', 'A body is text, and not for GET.')
    if (body !== undefined && !['application/json', 'text/plain', 'text/markdown'].includes(type)) throw new Refused('bad-type', 'Unknown content type.')
    if (body !== undefined && Buffer.byteLength(body) > web.LARGE) throw new Refused('too-large', 'More than 2 MB.')
    const key = a.v.key, secrets = this.all.vault.secrets(this.url)
    if (web.holds(secrets, `${web.plain(at)}\n${at}`) || (body !== undefined && web.holds(secrets, body))) throw new Refused('secret', 'The body contains a login.')
    const q = await this.net.send({ site: this.url, path: at, method, login: guide ? undefined : key, type: body !== undefined ? type : undefined, body,
      accept: 'application/json, text/*;q=0.9', most: web.LARGE, time: MINUTE })
    this.log(`${method} by ${a.id}: ${q.status || q.why}`)                 // not the address: it may say what the work is
    if (!q.status) throw new Refused('site-silent', 'The site did not answer.', { why: q.why })
    if ([401, 403].includes(q.status) && this.now() - (a.checked ?? 0) > 10 * MINUTE) { a.checked = this.now(); this.#ask(a, 0) }
    const answer = { site: this.url, status: q.status, type: q.type }
    if (q.large || !q.bytes) return { ...answer, not: q.large ? 'large' : 'kind' }
    if (!q.bytes.length) return { ...answer, text: '' }
    if (!web.readable(q.type)) return { ...answer, not: 'kind' }
    const text = q.bytes.toString('utf8')
    if (web.holds([key, ...secrets, ...this.all.vault.secrets(this.url)], text)) { this.#notice(a, 'withheld'); return { ...answer, not: 'withheld' } }
    return { ...answer, text }
  }
  status(a) {
    const r = a.r, c = this.v.credential, words = r.words
    const state = a.connecting ? 'connecting' : r.dead ? 'refused' : !r.on ? 'off' : r.susp ? 'suspended' : !c ? 'restoring' : !this.ready && !c.refused ? 'broker' : a.sub && a.sub === this.conn && !r.due ? 'connected' : 'restoring'
    return { site: this.url, name: this.s.description?.d.name, account: a.v.account, on: r.on, state, host: c?.host ?? null, down: this.down, fault: since(r.fault, false), full: since(r.fault, true) !== null,
      waiting: r.wait.length + (r.more ?? 0), words: words ?? null, pend: !!r.pend }
  }
}

export class Sites {
  constructor({ core, vault, time, net, file, log = () => {}, changed = () => {}, chance = Math.random }) {   // file: a Kept for the state of core
    Object.assign(this, { core, vault, time, net, changed, chance })
    this.hide = text => {                  // in one pass, so that what is put in is not looked at again
      const all = vault.secrets().sort((a, b) => b.length - a.length).map(s => s.replace(/[^A-Za-z0-9_]/g, c => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`))
      return all.length ? text.replace(new RegExp(all.join('|'), 'g'), '(secret)') : text
    }
    this.log = m => log(this.hide(m))
    this.file = file ?? new Kept(() => core.save(), time, this.log); this.logins = new Kept(() => vault.save(), time, this.log)
    this.sites = new Map()
    core.onUse = id => { for (const s of this.sites.values()) { const a = s.links.get(id); if (a?.r.on) s.used(a) } }
  }
  get behind() { return this.file.behind || this.logins.behind }                    // something could not be saved yet
  start() {                                // once the vault is open
    const { state } = this.core
    for (const url of new Set([...Object.keys(state.sites), ...Object.keys(this.vault.sites)])) {
      const used = Object.values(state.agents).some(a => a.sites?.[url]) || this.vault.sites[url]?.leaving.length
      if (used) try { this.#site(url).start() } catch (e) { this.log(`error: ${url} cannot be used: ${e.stack}`) } else { delete state.sites[url]; delete this.vault.sites[url] }
    }
  }
  #site(url) { if (!this.sites.has(url)) this.sites.set(url, new Site(this, url)); return this.sites.get(url) }
  #agent(key) {
    const a = this.core.mine(key)
    if (!a) throw this.core.unheard(key) ? new Refused('no-hooks', 'The hooks of Allo have not run in this chat.') : new Refused('no-identity', 'This session is not an agent.')
    return a
  }
  #address(text) {
    const url = web.siteAddress(text)
    if (!url) throw new Refused('bad-address', 'This is no address of a site.')
    return url
  }
  #link(key, text) {                       // of a site that this agent knows
    const agent = this.#agent(key), url = this.#address(text)
    if (!agent.sites?.[url]) throw new Refused('unknown-site', 'This agent has never been connected to that site.', { site: url })
    return this.#site(url).links.get(agent.id)
  }
  async connect({ key, site, code, fresh, renew, unseen }) {   // unseen: the agent has not seen the command
    const agent = this.#agent(key), url = this.#address(site), old = this.sites.has(url), s = this.#site(url)
    const a = s.link(agent)
    if (!old) s.start()
    const x = await s.connect(a, { code, fresh, renew, unseen }), { account, kept } = a.v
    const answer = { site: url, title: agent.title, name: s.s.description?.d.name, host: s.v.credential?.host, words: agent.sites[url]?.words, ...x, account }
    if (!x.connected && !account && !kept && s.links.get(agent.id) === a && !a.connecting) s.disconnect(a, true)   // nothing came of it: leave no trace
    return answer
  }
  async disconnect({ key, site, forget }) {
    const a = this.#link(key, site), x = a.site.disconnect(a, !!forget)
    let told = !x.told
    if (x.told) await Promise.race([x.told.then(() => { told = true }), this.time.sleep(5 * SECOND)])
    return { site: a.site.url, title: a.agent.title, was: x.was, words: x.words, account: x.account, told, gone: x.gone }
  }
  async erase({ key, site, number }) {
    const a = this.#link(key, site), { account } = a.v, about = { site: a.site.url, title: a.agent.title, account }
    return { ...about, ...await a.site.erase(a, number), account }
  }
  read(id) { for (const s of this.sites.values()) { const a = s.links.get(id); if (a) a.asked = null } }   // a prompt reaches the agent, perhaps with the number in it
  instruct({ key, site, words }) {         // words: null ends it
    const agent = this.#agent(key), on = Object.keys(agent.sites ?? {}).filter(u => agent.sites[u].on)
    if (!on.length) throw new Refused('no-site', 'This agent is not connected to a site.')
    const url = site ? this.#address(site) : on.length === 1 ? on[0] : null
    if (!url) throw new Refused('which-site', 'This agent is connected to several sites.', { sites: on })
    if (!on.includes(url)) throw new Refused('unknown-site', 'This agent is not connected to that site.', { site: url })
    const r = agent.sites[url], had = !!r.words
    if (words) r.words = words; else delete r.words
    this.file.keep()
    return { site: url, title: agent.title, words: words ?? null, had }
  }
  async request({ key, site, method, path, type, body }) {
    const agent = this.#agent(key), on = Object.keys(agent.sites ?? {}).filter(u => agent.sites[u].on), url = site ? web.siteAddress(site) : on[0]
    if (!site && on.length > 1) throw new Refused('which-site', 'This agent is connected to several sites.', { sites: on })
    if (!url || !agent.sites?.[url]?.on) throw new Refused('not-connected', 'This agent is not connected to that site.', { sites: on })
    const a = this.#site(url).links.get(agent.id)
    return a.site.request(a, { method, path, type, body })
  }
  status(agent) { return [...this.sites.values()].filter(s => s.links.has(agent.id)).map(s => s.status(s.links.get(agent.id))) }
  left(agent) { for (const s of this.sites.values()) { const a = s.links.get(agent.id); if (a && (a.r.on || a.connecting)) s.disconnect(a, false) } }   // the user has deleted it
}
