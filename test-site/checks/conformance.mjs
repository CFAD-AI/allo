// The 32 checks of Appendix B of SITE-STANDARD.md, for any site. They act as a router and use what the site's
// people help with. A check whose help is missing is skipped, and says so. Every check makes agents of its own, and
// disconnects them at its end, so nothing is left at the broker.
//
// help: see the list in README.md. Only `item`, `inbox` and `read` are needed for most checks.
import test from 'node:test'
import assert from 'node:assert/strict'
import net from 'node:net'
import { performance } from 'node:perf_hooks'
import { connect, Refusal } from './mqtt.mjs'

const SECOND = 1000, MINUTE = 60 * SECOND, HOUR = 60 * MINUTE
const TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/, ID = /^[A-Za-z0-9_-]{1,64}$/, CODE = /^[A-Za-z0-9_-]{22,64}$/
const PATH = /^(?!.*\/\/)(?!.*\/\.{1,2}(\/|$))\/([A-Za-z0-9/_.~-]{0,198}[A-Za-z0-9_.~-])?$/
const sleep = ms => new Promise(r => setTimeout(r, ms))
const wrong = 'x'.repeat(40)

export function conformance({ url, help, only, name = 'the site standard, Appendix B' }) {
  const secrets = new Set(help.keys ?? []), formFaults = [], secretFaults = []
  let site, agents = [], clients = [], forbidden = [], note = () => {}

  // One request, looked at as every answer has to be (section 4).
  async function ask(method, address, { login, body, raw, type = 'application/json' } = {}) {
    const r = await fetch(url + address, {
      method, redirect: 'manual', signal: AbortSignal.timeout(15_000), body: raw ?? (body && JSON.stringify(body)),
      headers: { ...(login !== undefined ? { authorization: `Bearer ${login}` } : {}), ...(body || raw ? { 'content-type': type } : {}) }
    })
    const text = await r.text(), what = `${method} ${address} ${r.status}`
    let v = null
    try { v = JSON.parse(text) } catch { /* the guide */ }
    // Only the addresses of the standard have to keep to its forms.
    const ours = address.startsWith('/.well-known/') || (site && [site.register, site.recover, site.access, site.test, site.test_answer, site.newest, site.delete].includes(address))
    if (ours && !/^application\/json/.test(r.headers.get('content-type') ?? '')) formFaults.push(`${what}: not application/json`)
    if (ours && r.status >= 300 && r.status < 400) formFaults.push(`${what}: a redirect`)
    if (ours && r.status >= 400 && !/^[a-z0-9_]{1,64}$/.test(v?.error?.code ?? '')) formFaults.push(`${what}: not the form of an error`)
    if (ours && r.status === 429 && !/^[1-9]\d*$/.test(r.headers.get('retry-after') ?? '')) formFaults.push(`${what}: no Retry-After`)
    if (r.status >= 400) for (const s of secrets) if (text.includes(s)) secretFaults.push(`${what}: the answer contains a secret`)
    const found = [v?.api_key, v?.recovery_code, v?.credential?.password].filter(Boolean)
    if (found.length && !/no-store/.test(r.headers.get('cache-control') ?? '')) formFaults.push(`${what}: a secret without no-store`)
    for (const s of found) secrets.add(s)
    return { status: r.status, body: v, text, code: v?.error?.code, headers: r.headers }
  }
  const is = (r, status, code) => {
    assert.ok(r.status !== 429 || status === 429, 'the limit of the site is reached: see README.md for how much one run needs')
    assert.equal(`${r.status} ${code ? r.code : ''}`, `${status} ${code ?? ''}`); return r.body
  }
  const malformed = r => assert.ok(r.status >= 400 && r.status < 500 && ![401, 403, 429].includes(r.status), String(r.status))
  const wanted = (v, want) => !want || !v || typeof want !== 'object' || typeof v !== 'object' ? v
    : Array.isArray(want) ? (Array.isArray(v) ? v.map((x, i) => wanted(x, want[i])) : v)
    : Object.fromEntries(Object.keys(want).filter(k => k in v).map(k => [k, wanted(v[k], want[k])]))
  const same = (v, want) => assert.deepStrictEqual(wanted(v, want), want)   // a site may add fields (4.2)

  // ---- what a router does

  const topic = a => `allo/${a.id}`
  function took(a, v) { assert.match(v.agent.id, ID); return Object.assign(a, { id: v.agent.id, login: v.api_key, code: v.recovery_code }) }
  async function register(name = 'checker') {
    const a = took({}, is(await ask('POST', site.register, { body: { name } }), 201))
    for (const s of [a.login, a.code]) assert.match(s, /^[\x21-\x7e]{20,512}$/)
    agents.push(a); return a
  }
  const recover = code => ask('POST', site.recover, { body: { recovery_code: code } })
  const access = (a, known) => ask('POST', site.access, { login: a.login, body: known ? { known_agent_key: known.login ?? known } : {} })
  const newest = async a => is(await ask('GET', site.newest, { login: a.login }), 200)
  const disconnect = async a => is(await ask('DELETE', site.access, { login: a.login }), 200)
  const answer = (a, code) => ask('POST', site.test_answer, { login: a.login, body: { code } })
  const startTest = a => ask('POST', site.test, { login: a.login, body: {} })

  async function credentialOf(a) {                                       // a new credential, and a client connected with it
    const v = is(await access(a), 201), c = v.credential
    assert.equal(v.topic, topic(a))
    assert.match(c.client_id, /^allo-router-[0-9a-z]{12}$/); assert.match(c.password, /^[\x21-\x7e]{32,256}$/); assert.match(c.username, /^[\x21-\x7e]{1,256}$/)
    assert.ok([443, 8883].includes(c.port) || (c.port >= 1024 && c.port <= 65535)); assert.equal(net.isIP(c.host), 0)
    return c
  }
  // Stays connected as a router does: a broker may close a connection when a topic is taken off its credential.
  async function online(c) {
    let now, wanted = true
    const m = { name: c.client_id, messages: [], connections: 0, get open() { return !!now?.open }, get sessionThere() { return now.sessionThere } }
    const start = async () => {
      for (let i = 0; ; i++) {                                           // a busy broker (code 3) is asked again
        try { now = await connect(c, { messages: m.messages }); break } catch (e) { if (i === 4 || !wanted || e.code === 4) throw e; await sleep(300 * (i + 1)) }
      }
      m.connections++; now.closed.then(() => { if (wanted) m.again = start().catch(e => { m.over = e }) })
    }
    const ready = async () => { for (const end = Date.now() + 10 * SECOND; !now.open; await sleep(20)) { await m.again; if (m.over || Date.now() > end) throw m.over ?? new Error('no connection') } }
    Object.assign(m, {
      async subscribe(t) { for (let i = 0; i < 3; i++) { await ready(); const r = await now.subscribe(t); if (r !== undefined) return r } },
      async publish(t, text) { await ready(); return now.publish(t, text) },
      async unsubscribe(t) { await ready(); return now.unsubscribe(t) },
      async next(t, ok = () => true, ms = 10 * SECOND) {
        for (const end = Date.now() + ms; ; await sleep(5)) {
          const i = m.messages.findIndex(x => x.topic === t && ok(JSON.parse(x.text)))
          if (i >= 0) return m.messages.splice(i, 1)[0]
          if (Date.now() > end) return null
        }
      },
      async close() { wanted = false; await now.close() }, async drop() { wanted = false; await now.drop() }
    })
    await start(); clients.push(m); return m
  }
  async function join(a, known) {
    const v = is(await access(a, known), 200)
    assert.equal(v.topic, topic(a)); assert.equal(v.credential, null)
    return v.client_id
  }
  async function getCode(a, m) {                                         // starts a test and takes its code from the topic
    const before = Date.now(), v = is(await startTest(a), 202)
    assert.match(v.expires_at, TIME)
    const got = await m.next(topic(a), x => 'test' in x)
    assert.ok(got, 'no test message arrived'); assert.equal(got.qos, 1); assert.equal(got.retained, false)
    const t = JSON.parse(got.text)
    assert.deepEqual(Object.keys(t).sort(), ['at', 'test']); assert.match(t.test, CODE); assert.match(t.at, TIME)
    if (!help.later) assert.ok(Math.abs(Date.parse(v.expires_at) - before - 2 * MINUTE) < 30 * SECOND)
    assert.ok(Math.abs(Date.parse(v.expires_at) - Date.parse(t.at) - 2 * MINUTE) < 5 * SECOND)
    secrets.add(t.test); return t.test
  }
  async function pass(a, m) {
    assert.equal(await m.subscribe(topic(a)), 1)
    same(is(await answer(a, await getCode(a, m)), 200), { connected: true })
  }
  async function connected(name) {                                       // an agent on a credential of its own, with its client
    const a = await register(name), c = await credentialOf(a), m = await online(c)
    await pass(a, m)
    return { a, c, m }
  }
  async function further(m, known) { const a = await register(); const id = await join(a, known); await pass(a, m); assert.equal((await newest(a)).client_id, id); return a }
  const isPing = x => 'event_id' in x
  async function pinged(a, m, ms) {                                      // makes an item, and expects its ping
    await help.item(a)
    const { newest: n } = await newest(a), got = await m.next(topic(a), x => x.event_id === n.event_id, ms)
    assert.ok(got, 'no ping arrived'); const v = JSON.parse(got.text)
    assert.deepEqual([Object.keys(v).sort(), v.event_id, v.at], [['at', 'event_id'], n.event_id, n.at])
    return got
  }
  // Makes an item that must not be pinged. A site has 5 seconds for a ping, so the end of the check looks again.
  async function notPinged(a) {
    const old = new Set((await help.inbox(a)).map(i => i.event_id)), before = forbidden.length
    await help.item(a); await sleep(500)
    for (const i of await help.inbox(a)) if (!old.has(i.event_id)) forbidden.push(i.event_id)
    if (forbidden.length === before) note('the site made no item for an agent that gets no pings, so there was none to look out for')
    forbidden.since = Date.now(); silence()
  }
    const silence = () => { for (const m of clients) for (const x of m.messages) if (forbidden.includes(JSON.parse(x.text).event_id)) assert.fail('a ping arrived that was not allowed') }
  const empty = async a => { for (const i of await help.inbox(a)) await help.read(a, i) }   // a site may greet a new agent
  const at = async a => (await help.broker.list()).filter(c => c.subscribe.includes(topic(a))).map(c => c.name)   // credentials with this agent's topic
  const later = async (what, ms) => help.later(ms)

  async function check(number, title, needs, work) {
    if (only && !only.includes(number)) return
    const missing = needs.filter(n => !help[n])
    await test(`${String(number).padStart(2)}. ${title}`, { timeout: 2 * MINUTE, skip: missing.length ? `not checked, needs: ${missing.join(', ')}` : false }, async t => {
      note = what => t.diagnostic(`${number}: ${what}`)
      await help.later?.(HOUR)                                           // the limits for one hour start afresh
      try {
        await work(t)
        if (forbidden.length) { await sleep(forbidden.since + 5500 - Date.now()); silence() }
      } finally {
        await help.slowBroker?.(0)
        await help.cutBroker?.(false)
        for (const m of clients) await m.drop()
        for (const a of agents) await ask('DELETE', site.access, { login: a.login })
        agents = []; clients = []; forbidden = []
      }
    })
  }
  const until = async (what, b, ok) => {                                 // a site may wait for the next request of any agent (7.5)
    await help.corrected?.()
    for (const end = Date.now() + 90 * SECOND; !await ok(); await sleep(1000)) { assert.ok(Date.now() < end, what); await newest(b); await access(await register()) }
  }
  // Its own record ends an access at once. At the broker it may take a moment longer than the answer (11.1).
  const soon = async (what, ok) => { for (const end = Date.now() + 5 * SECOND; !await ok(); await sleep(20)) assert.ok(Date.now() < end, what) }
  const refuses = (m, a) => soon('the broker still allows the topic', async () => await m.subscribe(topic(a)) === 0x80)
  const local = url.startsWith('http://localhost')

  return test(name, async () => {
    site = (await ask('GET', '/.well-known/allo.json')).body

    await check(1, 'certificates, and nothing over unencrypted connections', [], async t => {
      if (local) t.diagnostic('the site is at localhost: its certificate is not checked')
      else {                                                             // fetch and the MQTT client trust only public certificates
        const code = (await register()).code
        for (const [address, body] of [[site.register, { name: 'checker' }], [site.recover, { recovery_code: code }]]) {
          const r = await fetch(url.replace('https:', 'http:').replace(/:\d+$/, '') + address, { method: 'POST', redirect: 'manual', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }).catch(() => null)
          if (r) { assert.ok(r.status >= 300); assert.doesNotMatch(await r.text(), /api_key/) }
        }
      }
      const c = await credentialOf(await register())
      if (c.host === 'localhost') return t.diagnostic('the broker is at localhost: its certificate is not checked')
      await online(c)
      await assert.rejects(connect({ ...c, port: 1883 }, { plain: true }), 'the credential works on an unencrypted connection')
      note('only port 1883 was tried for unencrypted connections to the broker')
    })

    await check(2, 'the description', [], async () => {
      const r = await ask('GET', '/.well-known/allo.json'), d = is(r, 200)
      assert.equal(d.allo, 1); assert.match(d.name, /^[A-Za-z0-9 .-]{1,40}$/)
      const fields = ['guide', 'register', 'recover', 'access', 'test', 'test_answer', 'newest']
      for (const f of fields) { assert.match(d[f], PATH, f); assert.ok(d[f].length <= 200) }
      if ('delete' in d) { assert.match(d.delete, PATH, 'delete'); assert.ok(d.delete.length <= 200) }
      assert.ok(Array.isArray(d.login_addresses)); for (const p of d.login_addresses) assert.match(p, PATH)
      for (const f of ['access', 'test', 'test_answer', 'newest']) assert.equal((await ask(f === 'newest' ? 'GET' : 'POST', d[f], f === 'newest' ? {} : { body: { code: wrong } })).status, 401, f)
      malformed(await ask('POST', d.register, { raw: 'no json' })); is(await recover(wrong), 401)
    })

    await check(3, 'no other address gives out a login', [], async () => {
      const a = await register(), others = p => [`${p}.json`, `${p}/`, `${p}.html`, `/${p}`, p.toUpperCase(), `${p}/x`]
      for (const [p, body] of [[site.register, { name: 'checker' }], [site.recover, { recovery_code: a.code }], ...site.login_addresses.map(p => [p, {}])]) {
        for (const o of others(p)) for (const method of ['POST', 'GET', 'PUT']) {
          const r = await ask(method, o, { login: a.login, ...(method === 'GET' ? {} : { body }) })
          assert.doesNotMatch(r.text, /api_key|recovery_code/, `${method} ${o}`)
        }
      }
      const covered = p => [site.register, site.recover].includes(p) || site.login_addresses.some(x => p === x || p.startsWith(x + '/'))
      if (!help.loginAddresses) note('not checked, needs loginAddresses: whether login_addresses names every address that gives out a login')
      for (const p of help.loginAddresses ?? []) assert.ok(covered(p), `${p} gives out a login, and is not in login_addresses`)
      await newest(a)                                                    // the login still works: nothing was changed
    })

    await check(4, 'the guide', [], async () => {
      const r = await ask('GET', site.guide), a = await register()
      assert.equal(r.status, 200); assert.match(r.headers.get('content-type'), /^text\/(plain|markdown)/)
      for (const words of [/\bAllo\b/i, /\brouter\b/i, /inbox/i, /\b(account|agent) ID\b/i]) assert.match(r.text, words)
      note('a person has to read whether the guide says the five points of section 5.3, and after how long unread items are deleted, if they are')
      const refused = [site.register, site.recover, site.access, site.test, site.test_answer, site.newest, ...site.delete ? [site.delete] : [], ...site.login_addresses].map(p => p.toLowerCase())
      // A guide that is also for agents without a router names more requests than those for the inbox.
      const closed = p => refused.some(x => p.toLowerCase() === x || p.toLowerCase().startsWith(x + '/'))
      const all = [...r.text.matchAll(/\b(GET|POST|PUT|PATCH|DELETE)`? `?(\/[^\s`?]*)/g)].map(([, m, p]) => [m, p.replace(/[),.;:]+$/, '')])
        .map(([m, p]) => [m, p.replace(/\/[^/]*[{<:].*$/, ''), /[{<:]/.test(p)]), named = all.filter(([, p]) => p.startsWith(help.inboxAddress ?? '/'))
      assert.ok(named.length, 'the guide names no requests for the inbox')
      const beside = all.filter(([, p]) => !p.startsWith(help.inboxAddress ?? '/') && closed(p)).map(([m, p]) => `${m} ${p}`)
      if (beside.length) note(`the guide names requests that Allo refuses to send for an agent. A person has to read whether it tells these agents to use them: ${[...new Set(beside)].join(', ')}`)
      for (const [method, p, variable] of named) {
        assert.match(p, PATH); assert.ok(!closed(p), `agents cannot reach ${p}`)
        if (method === 'GET' && !variable) is(await ask('GET', p, { login: a.login }), 200)
      }
      if (help.item) { await help.item(a); const { newest: n } = await newest(a); assert.ok((await help.inbox(a)).some(i => i.event_id === n.event_id && i.at === n.at)) }
    })

    await check(7, 'two agents with the same name', [], async () => {
      const a = await register('twin'), b = await register('twin')
      assert.notEqual(a.id, b.id); assert.notEqual(a.login, b.login)
      await register('x'.repeat(40)); await register('0-9')
    })

    await check(8, 'from nothing to the first ping', ['item'], async () => {
      const { a, c, m } = await connected('planner'); await empty(a)
      same(await newest(a), { newest: null, client_id: c.client_id })
      const start = Date.now(); await pinged(a, m, 10 * SECOND); assert.ok(Date.now() - start < 10 * SECOND)
    })

    await check(9, 'what a credential can do', ['item'], async () => {
      const { a, c, m } = await connected(), other = await connected()
      await assert.rejects(connect({ ...c, username: undefined }), 'without a credential')
      await assert.rejects(connect({ ...c, password: wrong }), e => e instanceof Refusal && [4, 5].includes(e.code))
      await assert.rejects(connect({ ...c, client_id: 'allo-router-000000000000' }), 'another client ID')
      for (const t of [topic(other.a), topic(a), 'allo/x']) await m.publish(t, '{"event_id":"evt_false","at":"2026-12-25T10:00:00.000Z"}')
      await sleep(500)
      for (const x of [m, other.m]) { assert.equal(x.messages.length, 0, 'a published message arrived'); await x.unsubscribe(topic(x === m ? a : other.a)); await x.subscribe(topic(x === m ? a : other.a)) }
      await sleep(300); for (const x of [m, other.m]) assert.equal(x.messages.length, 0, 'a message was retained')
      for (const t of [topic(other.a), 'allo/#', 'allo/+', '#', `${topic(a)}/#`]) assert.equal(await m.subscribe(t), 0x80, t)
    })

    await check(10, 'a refused subscription leaves the connection open', [], async () => {
      const { a, m } = await connected()
      assert.equal(await m.subscribe('allo/agt_somebody_else'), 0x80)
      assert.equal(await m.subscribe(topic(a)), 1); assert.equal(m.connections, 1, 'the connection was closed')
    })

    await check(11, 'the second login has to be that of another agent on a credential', ['suspend', 'remove'], async () => {
      const { a, c, m } = await connected(), b = await further(m, a), lonely = await register(), asks = await register()
      const old = await register(), oldLogin = old.login; await join(old, a); took(old, is(await recover(old.code), 200))
      const gone = await register(); await join(gone, a); await help.remove(gone)
      const away = await register(); await join(away, a); await help.suspend(away)
      for (const known of [wrong, lonely, asks, oldLogin, gone, away]) is(await access(asks, known), 409, 'known_agent_refused')
      assert.equal((await newest(asks)).client_id, null); is(await startTest(asks), 409, 'no_access')
      assert.equal(await m.subscribe(topic(asks)), 0x80, 'a refused request has changed the broker'); if (help.broker) assert.deepEqual(await at(asks), [])
      is(await access(b, wrong), 409, 'known_agent_refused'); is(await access(b, b), 409, 'known_agent_refused')
      assert.equal((await newest(b)).client_id, c.client_id, 'a refused request has changed something')
      is(await access({ login: wrong }, a), 401)
      assert.equal(await join(asks, a), c.client_id)                     // which has not passed a test: also this one can be named
      assert.equal(await join(lonely, asks), c.client_id)
      await help.suspend(away, false)
    })

    await check(12, 'a further agent on the open connection', ['item'], async () => {
      const { a, c, m } = await connected(), b = await register()
      assert.equal(await join(b, a), c.client_id)
      assert.equal(await m.subscribe(topic(b)), 1); await pass(b, m)
      await pinged(b, m); await pinged(a, m); assert.equal(m.connections, 1)
      assert.equal(m.messages.length, 0)                                 // each its own, and nothing twice
    })

    await check(13, 'asking again: one credential, and nothing for the old one', ['item'], async () => {
      const { a, c: first, m: old } = await connected(), b = await further(old, a), x = await connected()
      const second = await credentialOf(a), now = await online(second)
      assert.equal((await newest(a)).client_id, null)                    // it needs a new test
      await pass(a, now); await pinged(b, old)                           // the other agent is not affected
      if (help.broker) assert.deepEqual(await at(a), [second.client_id]); else note('not checked, needs broker: that the agent is on one credential')
      assert.equal(await join(b, a), second.client_id); await pass(b, now)
      await assert.rejects(connect(first), 'the credential without topics still works')
      assert.equal(await join(b, a), second.client_id); assert.equal((await newest(b)).client_id, null)   // the same access again: also a new test
      await pass(b, now)

      const y = await further(x.m, x.a), z = await further(x.m, x.a); await x.m.close()   // offline while a topic is taken off
      await join(z, a); await pass(z, now); await pinged(z, now)
      const back = await online(x.c); assert.ok(back.sessionThere)       // from here on for clients that are online
      await join(y, a); await pass(y, now); await pinged(y, now); await sleep(500)
      const got = t => back.messages.filter(v => v.topic === topic(t)).length
      assert.equal(got(z), 0, 'a client that was offline got a ping of a topic that was taken off')
      assert.equal(got(y), 0, 'a client that was online got a ping of a topic that was taken off')
      await back.drop(); const again = await online(x.c); await pinged(y, now); await sleep(500)
      assert.equal(again.messages.length, 0, 'after connecting again it got one')
      for (const t of [y, z]) assert.equal(await again.subscribe(topic(t)), 0x80)
    })

    await check(14, 'several agents at the same moment', ['item'], async () => {
      const { a, c, m } = await connected(), ten = []
      for (let i = 0; i < 10; i++) ten.push(await register())
      const ids = await Promise.all(ten.map(x => join(x, a)))
      assert.deepEqual(new Set(ids), new Set([c.client_id]))
      for (const x of ten) assert.equal(await m.subscribe(topic(x)), 1)
      await pass(ten[4], m); await pinged(ten[4], m)
      await help.later?.(HOUR)
      const more = []; for (let i = 0; i < 40; i++) more.push(await register())   // with the ten and the first one that makes 51
      for (const x of more.slice(0, 39)) assert.equal(await join(x, a), c.client_id)
      const last = more[39], r = await access(last, a)
      if (r.status !== 200) { is(r, 409, 'credential_full'); assert.equal((await newest(last)).client_id, null); assert.equal(await m.subscribe(topic(last)), 0x80) }
      await help.later?.(HOUR)
      if (!help.slowBroker) note('not checked with a slow broker, needs slowBroker')
      for (let i = 0; i < 8; i++) {
        const one = await connected(), b = await register(); await help.slowBroker?.(60)
        const going = access(b, one.a); await sleep(i * 20); await disconnect(one.a); const r = await going; await help.slowBroker?.(0)
        if (r.status === 200) await pass(b, one.m)
        else { is(r, 409, 'known_agent_refused'); await pass(b, await online(await credentialOf(b))) }
      }
    })

    await check(15, 'codes that connect nobody', [], async () => {
      const { a, m } = await connected(), b = await further(m, a)
      await disconnect(b); await join(b, a); assert.equal(await m.subscribe(topic(b)), 1)
      const refused = async code => { is(await answer(b, code), 409, 'code_refused'); assert.equal((await newest(b)).client_id, null) }
      const first = await getCode(b, m), second = await getCode(b, m)
      await refused(first); await refused(wrong)
      const ofA = await getCode(a, m); await refused(ofA)
      await disconnect(b); await refused(second); await join(b, a); await refused(second)
      assert.equal(await m.subscribe(topic(b)), 1)
      const before = await getCode(b, m); await join(b, a); await refused(before)   // from before asking for access again
      if (help.later) { const old = await getCode(b, m); await later('the code ends', 2 * MINUTE + SECOND); await refused(old) } else note('not checked, needs later: the end of a code after 2 minutes')
      const right = await getCode(b, m); await refused(wrong); is(await answer(b, right), 200)
      is(await answer(b, right), 409, 'code_refused'); assert.ok((await newest(b)).client_id)   // used, but still connected
    })

    await check(16, 'the table of states', ['suspend', 'remove'], async () => {
      const { a: anchor, m } = await connected()
      const row = async a => [await startTest(a), await answer(a, wrong), await ask('GET', site.newest, { login: a.login }), await ask('DELETE', site.access, { login: a.login })]
      const say = rows => rows.map(r => r.status === 200 || r.status === 202 ? `${r.status}${r.body.client_id === null ? ' null' : ''}` : `${r.status}${[403, 401].includes(r.status) ? '' : ` ${r.code}`}`)
      const none = await register()
      assert.deepEqual(say(await row(none)), ['409 no_access', '409 code_refused', '200 null', '200'])
      const some = await register(); await join(some, anchor)
      assert.deepEqual(say(await row(some)), ['202', '409 code_refused', '200 null', '200'])
      assert.deepEqual(say(await row(some)), ['409 no_access', '409 code_refused', '200 null', '200'])   // disconnected: no access
      const full = await further(m, anchor); is(await startTest(full), 202)
      assert.ok((await newest(full)).client_id)                          // a new test leaves it connected
      assert.deepEqual(say(await row(full)), ['202', '409 code_refused', '200', '200'])
      const held = await further(m, anchor); await help.suspend(held)
      is(await access(held), 403); is(await access(held, anchor), 403)
      assert.deepEqual(say(await row(held)), ['403', '403', '403', '200'])
      await help.suspend(held, false)
      assert.deepEqual(say(await row(held)), ['409 no_access', '409 code_refused', '200 null', '200'])
      const gone = await further(m, anchor); await help.remove(gone)
      is(await access(gone), 401); is(await access(gone, anchor), 401); is(await recover(gone.code), 401)
      assert.deepEqual(say(await row(gone)), ['401', '401', '401', '401'])
      assert.deepEqual(say(await row({ login: undefined })), ['401', '401', '401', '401'])
    })

    await check(17, 'one item, one ping', ['item', 'ownAction'], async () => {
      const { a, m } = await connected(), b = await further(m, a); await empty(a); await empty(b)
      const got = await pinged(a, m), v = JSON.parse(got.text)
      assert.deepEqual(Object.keys(v).sort(), ['at', 'event_id']); assert.match(v.event_id, ID); assert.match(v.at, TIME)
      assert.equal(got.qos, 1); assert.equal(got.retained, false)
      await m.unsubscribe(topic(a)); await m.subscribe(topic(a)); await sleep(300); assert.equal(m.messages.length, 0, 'a ping was retained')
      const was = (await help.inbox(a)).length
      await help.ownAction(a); await sleep(1500)
      assert.equal(m.messages.length, 0); assert.equal((await help.inbox(a)).length, was)
      await Promise.all(Array.from({ length: 20 }, () => help.item(b)))
      const all = []; for (let i = 0; i < 20; i++) all.push(JSON.parse((await m.next(topic(b), isPing)).text))
      const items = (await help.inbox(b)).filter(x => !x.read)
      assert.deepEqual(new Set(all.map(x => x.event_id)), new Set(items.map(x => x.event_id))); assert.equal(new Set(items.map(x => x.event_id)).size, 20)
      assert.equal((await newest(b)).newest.at, items.map(x => x.at).sort().at(-1))
      await sleep(500); assert.equal(m.messages.length, 0)
    })

    await check(18, 'a ping waits for a client that is offline', ['item'], async () => {
      const { a, c, m } = await connected(); await m.close()
      await help.item(a); const { newest: n } = await newest(a); await sleep(1500)
      const back = await online(c), got = await back.next(topic(a), isPing)
      assert.ok(back.sessionThere); same(JSON.parse(got.text), n)
    })

    await check(19, 'a broker that does not answer slows nothing down', ['item', 'cutBroker'], async () => {
      const { a, m } = await connected(), time = async () => { const s = performance.now(); await help.item(a); return performance.now() - s }
      const usual = await time(); await m.next(topic(a), isPing)
      await help.cutBroker(true)
      for (let i = 0; i < 3; i++) assert.ok(await time() < usual + SECOND)
      const { newest: n } = await newest(a); assert.ok(n)
      await sleep(11 * SECOND); await help.cutBroker(false); await sleep(1500)
      assert.equal(m.messages.length, 0, 'the site tried for longer than 10 seconds')
      await pinged(a, m)
    })

    await check(20, 'without the broker: 503, and nothing is lost', ['item', 'cutBroker'], async () => {
      const { a, c, m } = await connected(), b = await register()
      await help.cutBroker(true)
      is(await startTest(a), 503, 'pings_unavailable')
      for (const r of await Promise.all([access(b), access(b, a), access(a)])) is(r, 503, 'pings_unavailable')
      assert.equal((await newest(a)).client_id, c.client_id)
      await help.cutBroker(false)
      await pinged(a, m); await join(b, a); await pass(b, m)
    })

    await check(21, 'anything new?', ['item', 'inbox', 'read'], async () => {
      const a = await register(); await empty(a); assert.equal((await newest(a)).newest, null)
      const items = []
      for (let i = 0; i < 3; i++) { await help.item(a); items.push((await newest(a)).newest) }
      assert.equal(new Set(items.map(x => x.event_id)).size, 3); assert.deepEqual(items.map(x => x.at), items.map(x => x.at).sort())
      assert.deepEqual(await newest(a), await newest(a))                 // asking marks nothing as read
      await help.read(a, items[2]); assert.deepEqual((await newest(a)).newest, items[1])
      await help.read(a, items[0]); assert.deepEqual((await newest(a)).newest, items[1])
      await help.read(a, items[1]); assert.equal((await newest(a)).newest, null)
    })

    await check(22, 'a credential is gone at the broker', ['broker', 'item'], async () => {
      const { a, c, m } = await connected(), b = await further(m, a), d = await register()
      await help.broker.remove(c.client_id)
      is(await access(d, a), 409, 'known_agent_refused')
      for (const x of [a, b]) assert.equal((await newest(x)).client_id, null)
      const n = await online(await credentialOf(a)); await pass(a, n); await join(b, a); await pass(b, n); await pinged(b, n)
    })

    await check(23, 'the comparison with the broker', ['broker', 'compare', 'item'], async () => {
      const { a, c, m } = await connected(), b = await further(m, a), lost = await connected()
      const strange = 'allo-router-00strange000', foreign = 'something-else'
      await help.broker.add(strange, [topic(a)]); await help.broker.add(foreign, ['other/topic'])
      await help.broker.setTopics(c.client_id, [topic(a), 'allo/agt_nobody'])
      await help.broker.remove(lost.c.client_id)
      try {
        await help.compare()
        is(await startTest(b), 409, 'no_access'); is(await startTest(lost.a), 409, 'no_access'); is(await startTest(a), 202)
        const list = await help.broker.list(), names = list.map(x => x.name)
        assert.ok(!names.includes(strange)); assert.ok(names.includes(foreign), 'the comparison deleted a credential of others')
        assert.ok(!list.some(x => x.subscribe.includes('allo/agt_nobody')))
        assert.equal((await newest(a)).client_id, c.client_id); assert.equal((await newest(lost.a)).client_id, null)
      } finally { await help.broker.remove(foreign) }
      await join(b, a); await pass(b, m); await pinged(b, m); await pinged(a, m)
      await join(lost.a, a); await pass(lost.a, m)
      const d = await register(), during = help.compare(), r = await Promise.all([access(d, a), startTest(a)]); await during
      assert.ok([200, 503].includes(r[0].status)); assert.ok([202, 503].includes(r[1].status))
      if (r[0].status === 503) await join(d, a)
      await pass(d, m)
    })

    await check(24, 'disconnecting', ['item', 'inbox'], async () => {
      const { a, c, m } = await connected(), b = await further(m, a)
      same(await disconnect(b), { connected: false }); same(await disconnect(b), { connected: false })
      await notPinged(b); await refuses(m, b); await pinged(a, m)
      await join(b, a); await pass(b, m); await pinged(b, m)
      if (!help.cutBroker || !help.broker) return note('not checked, needs cutBroker and broker: disconnecting while the broker cannot be reached')
      await help.cutBroker(true); same(await disconnect(b), { connected: false })
      assert.equal((await newest(b)).client_id, null); await help.cutBroker(false)
      await notPinged(b)
      await until('the topic is still at the broker', b, async () => !(await at(b)).length)
      await join(b, a); await pass(b, m); await help.cutBroker(true); await disconnect(b); await help.cutBroker(false)
      const q = await online(await credentialOf(b)); assert.deepEqual(await at(b), [q.name], 'the old topic has to go before there is a new access'); await pass(b, q)
      await help.cutBroker(true); await disconnect(a); await help.cutBroker(false)
      await until('a credential without topics is still there', b, async () => !(await help.broker.list()).some(x => x.name === c.client_id))
      const p = await online(await credentialOf(b)); await pass(b, p); await pinged(b, p)
    })

    await check(25, 'suspended agents', ['item', 'inbox', 'suspend'], async () => {
      const { a, c, m } = await connected(), b = await further(m, a)
      await help.suspend(b); await notPinged(b); await pinged(a, m)
      await sleep(forbidden.since + 5500 - Date.now()); silence(); forbidden = []   // once the suspension has ended, the site may ping what came meanwhile
      await help.suspend(b, false); assert.equal((await newest(b)).client_id, c.client_id); await pinged(b, m)
      await help.suspend(b); await disconnect(b); await help.suspend(b, false)
      await notPinged(b); assert.equal((await newest(b)).client_id, null)
    })

    await check(26, 'recovering an account', ['item', 'inbox'], async () => {
      const { a, c, m } = await connected(), b = await further(m, a), old = { ...b }
      await pinged(b, m); const { newest: n } = await newest(b)
      const v = is(await recover(b.code), 200); assert.ok(v.agent && v.api_key && v.recovery_code)
      took(b, v); assert.equal(b.id, old.id); assert.notEqual(b.login, old.login); assert.notEqual(b.code, old.code)
      is(await ask('GET', site.newest, { login: old.login }), 401); is(await access(a, old), 409, 'known_agent_refused'); is(await access(old), 401)
      if (!help.sessionKeys) note('not checked, needs sessionKeys: that session keys end')
      same(await newest(b), { newest: n, client_id: null }); await notPinged(b)
      if (help.broker) await soon('the topic is still at the broker', async () => !(await at(b)).length); else note('not checked, needs broker: that the topic is on no credential')
      await refuses(m, b)
      await join(b, a); await pass(b, m); await pinged(b, m)
      for (const code of [wrong, b.login]) is(await recover(code), 401)
    })

    await check(27, 'a lost answer when recovering', [], async () => {
      const a = await register(), first = is(await recover(a.code), 200), second = is(await recover(a.code), 200)
      is(await ask('GET', site.newest, { login: first.api_key }), 401); is(await recover(first.recovery_code), 401)
      is(await recover(a.code), 200)                                     // still: no login made with it was used
      const last = is(await recover(a.code), 200); is(await ask('GET', site.newest, { login: second.api_key }), 401)
      is(await ask('GET', site.newest, { login: last.api_key }), 200); is(await recover(a.code), 401)
      is(await ask('GET', site.newest, { login: last.api_key }), 200)
      const next = is(await recover(last.recovery_code), 200)            // now the code after it, before its login is used
      is(await recover(next.recovery_code), 200); is(await recover(last.recovery_code), 401)
      for (const first of [x => access(x), x => access(x, wrong), x => startTest(x), x => answer(x, wrong), x => ask('POST', site.access, { login: x.login, raw: 'no json' }), x => ask('DELETE', site.access, { login: x.login })]) {
        const x = await register(), code = x.code; took(x, is(await recover(code), 200)); await first(x)   // any request is the first use
        is(await recover(code), 401); await newest(x)
      }
      const race = await register(), many = (await Promise.all(Array.from({ length: 8 }, () => recover(race.code)))).map(r => is(r, 200))
      const works = (await Promise.all(many.map(v => ask('GET', site.newest, { login: v.api_key })))).filter(r => r.status === 200)
      assert.equal(works.length, 1, 'several logins of one account work')
    })

    await check(29, 'recovering a suspended account', ['suspend', 'oneTimeCode'], async () => {
      const a = await register()
      await help.suspend(a); is(await recover(a.code), 403); is(await recover(a.code), 403)
      const c = await help.oneTimeCode(a); secrets.add(c); is(await recover(c), 403)
      await help.suspend(a, false); is(await recover(a.code), 401); took(a, is(await recover(c), 200)); await newest(a)
      const b = await register(); await help.suspend(b); is(await recover(b.code), 403); await help.suspend(b, false); took(b, is(await recover(b.code), 200)); await newest(b)
    })

    await check(28, 'one-time codes', ['oneTimeCode', 'item', 'inbox'], async () => {
      const code = async a => { const c = await help.oneTimeCode(a); assert.match(c, CODE); secrets.add(c); return c }
      const { a, c, m } = await connected(), b = await further(m, a), old = { ...b }, first = await code(b)
      is(await ask('GET', site.newest, { login: old.login }), 401); is(await recover(old.code), 401)
      await notPinged(b)
      const second = await code(b); is(await recover(first), 401)
      const unused = is(await recover(second), 200), third = await code(b)   // sent, but its login was not used
      is(await ask('GET', site.newest, { login: unused.api_key }), 401); is(await recover(second), 401); is(await recover(unused.recovery_code), 401)
      is(await recover(third), 200); took(b, is(await recover(third), 200)); assert.equal(b.id, old.id)
      await newest(b); is(await recover(third), 401); await join(b, a); await pass(b, m)

      for (let i = 0; i < 100; i++) if ((await ask('POST', site.register, { body: { name: 'checker' } })).status === 429) break
      let limited = false
      for (let i = 0; i < 100 && !limited; i++) limited = (await recover(wrong)).status === 429
      if (!limited) note('the site does not limit wrong codes (section 6.2 says SHOULD)')
      took(b, is(await recover(await code(b)), 200)); await newest(b)
      took(b, is(await recover(b.code), 200)); await newest(b)

      if (!help.later) return note('not checked, needs later: the end of a one-time code after 15 minutes')
      await later('the wrong codes no longer count', HOUR)              // a late code may be refused with 429 as well
      const slow = await code(b); await later('', 14 * MINUTE); const v = is(await recover(slow), 200)
      await later('', MINUTE + SECOND); is(await recover(slow), 401); took(b, v); await newest(b)   // the login stays valid
      const late = await code(b); await later('', 15 * MINUTE + SECOND); is(await recover(late), 401)
      took(b, is(await recover(await code(b)), 200))
    })

    await check(32, 'deleting an account at once', ['item'], async () => {
      if (!site.delete) return note('the site does not offer it')
      const { a, m } = await connected(), b = await further(m, a), erase = (x, body) => ask('POST', site.delete, { login: x.login, body }), yes = x => ({ confirm: true, recovery_code: x.code })
      const first = is(await erase(b, {}), 200); assert.equal(first.deleted, false); assert.ok(Array.isArray(first.lost) && first.lost.length <= 20)
      for (const x of first.lost) { assert.match(x.name, /^[A-Za-z0-9 -]{1,40}$/); assert.ok(Number.isInteger(x.count) && x.count >= 0 && x.count <= 1e9) }
      const other = r => assert.ok(r.status >= 400 && r.status < 500 && ![401, 403, 409].includes(r.status), `status ${r.status} for a body of another form`)
      for (const confirm of [false, 'true', 1, null]) other(await erase(b, { ...yes(b), confirm }))
      for (const code of [wrong, a.code, b.login]) is(await erase(b, { confirm: true, recovery_code: code }), 409); other(await erase(b, { confirm: true }))
      is(await ask('POST', site.delete, { body: yes(b) }), 401); is(await erase({ login: wrong }, yes(b)), 401)
      await pinged(b, m)                                                 // nothing has changed so far
      if (help.suspend) { await help.suspend(b); is(await erase(b, yes(b)), 403); await help.suspend(b, false); await pinged(b, m) } else note('not checked, needs suspend: that a suspended account cannot do it')
      same(is(await erase(b, yes(b)), 200), { deleted: true })
      is(await ask('GET', site.newest, { login: b.login }), 401); is(await erase(b, yes(b)), 401); is(await recover(b.code), 401); is(await access(a, b), 409, 'known_agent_refused')
      await help.item(b).catch(() => {})
      if (help.broker) await soon('the topic is still at the broker', async () => !(await at(b)).length); else note('not checked, needs broker: that the topic is on no credential')
      await refuses(m, b); await sleep(500); assert.equal(m.messages.length, 0, 'a ping arrived after the account was deleted')
      await pinged(a, m)                                                 // the other agent on this credential goes on
      const last = await connected(); same(is(await erase(last.a, yes(last.a)), 200), { deleted: true }); if (help.broker) await soon('the credential is still there', async () => !(await help.broker.list()).some(x => x.name === last.c.client_id))
      if (!help.cutBroker) return note('not checked, needs cutBroker: that it also works without the broker')
      const { a: x, c } = await connected(); await help.cutBroker(true); same(is(await erase(x, yes(x)), 200), { deleted: true }); await help.cutBroker(false)
      is(await ask('GET', site.newest, { login: x.login }), 401); if (help.broker) await until('the credential is still there', a, async () => !(await help.broker.list()).some(y => y.name === c.client_id))
    })

    // These look back at everything that the checks above have asked.
    await check(5, 'the form of errors, and Retry-After', [], async () => {
      const a = await register()
      for (const r of [await ask('POST', site.register, { raw: 'no json' }), await ask('POST', site.register, { raw: '[1]' }), await ask('PUT', site.newest, { login: a.login, body: {} }), await ask('POST', site.test_answer, { login: a.login, body: { code: 7 } })]) malformed(r)
      let last; for (let i = 0; i < 100; i++) if ((last = await recover(wrong)).status === 429) break
      if (last.status !== 429) note('no request led to a 429')
      assert.deepEqual(formFaults.filter(f => /form|Retry/.test(f)), [])
    })
    await check(6, 'no-store, and no redirects', [], async () => assert.deepEqual(formFaults, []))
    await check(30, 'nothing shows which agents share a credential', ['logs', 'item'], async () => {
      const { a, c, m } = await connected(), b = await further(m, a), third = await further(m, b); await pinged(b, m); await help.compare?.()
      const text = await help.logs(); assert.ok(text.length > 100, 'there is no log')
      for (const line of text.split('\n')) {
        const named = [a, b, third].filter(x => line.includes(x.id)).length
        assert.ok(named < 2 && !(named && line.includes(c.client_id)), 'a line of a log, or of a page of the operator, shows which agents share a credential')
      }
    })
    await check(31, 'no secret in a log or an error', ['logs'], async () => {
      const text = await help.logs()
      assert.ok(secrets.size > 10); for (const s of secrets) assert.ok(!text.includes(s), 'a secret is in the log')
      assert.deepEqual(secretFaults, [])
    })
  })
}
