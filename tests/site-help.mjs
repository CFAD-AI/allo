// For the tests with sites: the router's rules in this program, with a real test site and a stand-in for the broker.
// The clock runs as always, and can be moved forward.
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { signIn } from '../plugin/router/broker.mjs'
import { Core, emptyState } from '../plugin/router/core.mjs'
import { Sites } from '../plugin/router/sites.mjs'
import { Vault } from '../plugin/router/vault.mjs'
import { send } from '../plugin/router/web.mjs'
import { standIn, ca } from '../test-site/checks/stand-in.mjs'
import { startSite } from '../test-site/server.mjs'

export const S = 1000, M = 60 * S, H = 60 * M
export const sleep = ms => new Promise(r => setTimeout(r, ms))
export async function until(f, ms = 5000) { for (const end = Date.now() + ms; Date.now() < end; await sleep(10)) { const x = await f(); if (x) return x } throw new Error(`not in time: ${f}`) }

export class FastTime {                    // the same as Time, with a way to jump
  jump = 0; list = new Set()
  constructor() { this.tick = setInterval(() => this.run(), 5) }
  now() { return Date.now() + this.jump }
  later(ms, f) { const x = { at: this.now() + ms, f }; this.list.add(x); return () => this.list.delete(x) }
  sleep(ms) { return new Promise(r => this.later(ms, r)) }
  run() { for (const x of [...this.list].sort((a, b) => a.at - b.at)) if (x.at <= this.now() && this.list.delete(x)) x.f() }
  async skip(ms, steps = 1) { for (let i = 0; i < steps; i++) { this.jump += ms / steps; this.run(); await sleep(30) } }
  stop() { clearInterval(this.tick); this.list.clear() }
}

export class Router {                      // one router, without its program
  constructor(world, titles, { state = emptyState(), sites = {}, net = {} } = {}) {
    this.home = fs.mkdtempSync(path.join(world.home, 'r-')); this.time = world.time; this.lines = []; this.asked = []; this.busy = 0
    this.vault = new Vault(path.join(this.home, 'secrets.json'), { system: null }); this.vault.sites = sites
    this.core = new Core({ state, wall: () => this.time.now(), mono: () => 0 })
    this.sites = new Sites({ core: this.core, vault: this.vault, time: this.time, chance: () => 1 / 60, log: m => this.lines.push(m),
      net: { send: q => { this.asked.push(q); this.busy++; return send(q).finally(() => this.busy--) },
        signIn: async (...x) => { const a = this.dead ? new Promise(() => {}) : await signIn(...x); this.conn = a.conn; return a }, ...net } })
    for (const t of titles) if (!this.agent(t)) this.core.create({ key: t, conversation: t, cwd: world.home, title: t })
    this.sites.start()
  }
  stop() { this.dead = true; this.conn?.close() }                          // its program ends, and with it the connection
  agent(t) { return Object.values(this.core.state.agents).find(a => a.title === t) }
  record(t, url) { return this.agent(t).sites?.[url] }
  login(t, url) { return this.vault.sites[url]?.agents[this.agent(t).id] }
  connect(t, site, how = {}) { return this.sites.connect({ key: t, site, ...how }) }
  request(t, site, q) { return this.sites.request({ key: t, site, ...q }) }
  async quiet() { for (let n = 0; n < 5; n++) { await sleep(20); if (this.busy) n = -1 } }     // no question to a site is under way
  due(t) { return this.core.due(t) }
  take(t) { const d = this.core.due(t); if (d) this.core.delivered(t, d); return d }
  state(t) { return this.sites.status(this.agent(t))[0] }
}

// Its port is free on 127.0.0.1, but on ::1 a server of another test may have it.
export async function start(how) { for (let i = 1; ; i++) try { return await startSite(how) } catch (e) { if (e.code !== 'EADDRINUSE' || i === 5) throw e; await sleep(50) } }
export async function world({ broker = true, limits } = {}) {
  const w = { home: fs.mkdtempSync(path.join(os.tmpdir(), 'ap-site-')), time: new FastTime(), routers: [] }
  w.broker = await standIn()
  w.server = await start({ home: path.join(w.home, 'site'), ca, say() {}, limits, now: () => w.time.now(), settings: { port: 0, broker: broker ? w.broker.settings : {} } })
  w.url = w.server.url; w.site = w.server.site
  w.router = (titles, more) => { const r = new Router(w, titles, more); w.routers.push(r); return r }
  w.close = async () => { w.time.stop(); w.broker.close(); await w.server.close(); fs.rmSync(w.home, { recursive: true, force: true, maxRetries: 9 }) }
  return w
}
// A site that answers as the test says: { 'GET /path': [status, body, headers] or a function (body, headers) that gives it }.
export async function oddSite(answers) {
  const requests = []
  const s = http.createServer(async (q, r) => {
    let body = ''; for await (const d of q) body += d
    requests.push({ method: q.method, url: q.url, headers: q.headers, body })
    let a = answers[`${q.method} ${q.url.split('?')[0]}`] ?? [404, { error: { code: 'not_found' } }]
    if (typeof a === 'function') a = await a(body && JSON.parse(body), q.headers)
    if (!a) return
    const [status, v, headers = {}] = a, text = typeof v === 'string' || Buffer.isBuffer(v) ? v : JSON.stringify(v)
    r.writeHead(status, { 'content-type': 'application/json', ...headers }); r.end(text)
  })
  await new Promise(r => s.listen(0, 'localhost', r))
  return { url: `http://localhost:${s.address().port}`, requests, answers, close: () => { s.closeAllConnections(); s.close() } }
}
export const description = { allo: 1, name: 'Odd', guide: '/guide', register: '/v1/agents', recover: '/v1/recover', access: '/v1/access', test: '/v1/test', test_answer: '/v1/test/answer', newest: '/v1/newest', login_addresses: ['/v1/me/key'] }
