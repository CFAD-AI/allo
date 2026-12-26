// The rules of the test site: accounts, inboxes, access to the broker, the test and the pings, as SITE-STANDARD.md
// asks for them. Numbers in comments are sections of the standard. Nothing here knows about HTTP.
import { createHash, randomInt } from 'node:crypto'

const SECOND = 1000, MINUTE = 60 * SECOND, HOUR = 60 * MINUTE, DAY = 24 * HOUR
const SMALL = '0123456789abcdefghijklmnopqrstuvwxyz', LETTERS = SMALL + 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'
const LIMITS = { accounts: 60, credentials: 60, codes: 20, messages: 60, inbox: 100, everybody: 500, waiting: 2, together: 100 }   // together: agents on one credential (7.3)

const random = (n, from = LETTERS) => Array.from({ length: n }, () => from[randomInt(from.length)]).join('')
const hash = s => createHash('sha256').update(s).digest('hex')
const iso = t => new Date(t).toISOString()
const topic = id => `allo/${id}`
const sleep = ms => new Promise(r => setTimeout(r, ms))

export class Refused extends Error {
  constructor(status, code, message, wait) { super(message); Object.assign(this, { status, code, wait }) }
}
export const unavailable = why => new Refused(503, 'pings_unavailable', why)
const invalid = what => new Refused(400, 'invalid', what)
const words = v => { if (typeof v !== 'string' || !v.trim() || v.length > 2000 || /[^\P{Cc}\n\r\t]|\p{Cs}/u.test(v)) throw invalid('text is 1 to 2000 characters, without control characters.'); return v }

export function createSite({ state = {}, save, broker, log = () => {}, now = Date.now, limits }) {
  const most = { ...LIMITS, ...limits }
  const accounts = new Map(Object.entries(state.accounts ?? {}))
  const credentials = new Map(Object.entries(state.credentials ?? {}))   // the record of 7.5: name → { made_at, tested, stale, unsure }
  let brokerAddress = state.broker ?? null, moved = state.moved ?? false, comparing = 0, lastUseChanged = false, unsaved = false

  const keep = () => {
    unsaved = true                                                       // stays so if saving fails
    save({ version: 1, broker: brokerAddress, moved, accounts: Object.fromEntries(accounts), credentials: Object.fromEntries(credentials) })
    lastUseChanged = unsaved = false
  }
  const on = name => [...accounts.values()].filter(a => a.credential === name)
  const noAccess = a => Object.assign(a, { credential: null, connected: false, test: null })
  const byLogin = login => { const h = login && hash(login); return h && [...accounts.values()].find(a => a.login === h) }

  if (broker.address && brokerAddress !== broker.address) {              // the site has moved to another broker (7.5)
    moved = brokerAddress !== null                                       // upkeep() then compares, in case it was there before
    for (const a of accounts.values()) noAccess(a)
    credentials.clear(); brokerAddress = broker.address; keep()
  }

  // Everything that needs the broker runs one after another (2.4), and with it every other change of an agent's state.
  // What cuts an agent off does not wait for its turn: cut() ends the login and the pings at once, and the work at the
  // broker follows in turn, after whatever was running for this agent.
  let line = Promise.resolve()
  const inTurn = work => { const p = line.then(work); line = p.catch(() => {}); return p }

  // The same for work that is useless without the broker. What was already waiting when the broker stopped answering
  // is not tried again one by one, so that nobody waits long.
  const asking = new Map()
  const inTurnAtBroker = (a, work) => {
    if (comparing) throw unavailable('The site is being compared with its broker.')
    const n = asking.get(a.id) ?? 0, since = Date.now()
    if (n >= most.waiting) throw new Refused(429, 'too_many_requests', 'Earlier requests of this agent are still waiting.', 1)
    asking.set(a.id, n + 1)
    return inTurn(() => { if (broker.silentAt() > since) throw unavailable('The broker does not answer.'); return work() })
      .finally(() => { const left = asking.get(a.id) - 1; if (left) asking.set(a.id, left); else asking.delete(a.id) })
  }

  const times = new Map()
  function limit(what, who, number, span) {
    const key = `${what} ${who}`, t = now(), recent = (times.get(key) ?? []).filter(x => x > t - span)
    if (recent.length >= number) throw new Refused(429, 'too_many_requests', `Too many ${what} for now.`, Math.ceil((recent[0] + span - t) / SECOND))
    times.set(key, [...recent, t])
  }

  function recognise(login) {
    const a = byLogin(login)
    if (!a) throw new Refused(401, 'login_not_valid', 'The login is missing or not valid.')
    const before = Date.parse(a.last_used ?? 0)
    a.last_used = iso(now()); lastUseChanged = true
    if (a.used || before < now() - MINUTE) {
      const used = a.used; a.used = null                                 // the first use of a login ends the code it was made with (6.2)
      try { keep() } catch (e) { if (used) { a.used = used; throw e } }  // the time alone is no reason to refuse
    }
    return a
  }
  function signedIn(login, { suspendedToo } = {}) {
    const a = recognise(login)
    if (a.suspended && !suspendedToo) throw new Refused(403, 'suspended', 'This account is suspended.')
    return a
  }

  // ---- the broker and the record (7.5)

  // Brings the broker in step with the record for one credential. The answer is false if the broker does not know it.
  // `unsure`: a request got no answer, and may still take effect later. For 2 minutes the correction is then repeated.
  async function match(name, adding) {
    const c = credentials.get(name)
    if (adding && adding.credential !== name && !c.stale.includes(adding.id)) { c.stale.push(adding.id); keep() }
    const ids = new Set([...on(name), ...(adding ? [adding] : [])].map(a => a.id))
    const there = await surely(c, async () => ids.size ? broker.change(name, [...ids].map(topic)) : (await broker.remove(name), false))
    if (c.unsure && Date.parse(c.unsure) < now() - 2 * MINUTE) c.unsure = null
    c.stale = there && adding && adding.credential !== name ? [adding.id] : []   // until the record says that it is there
    if (!there) { for (const a of on(name)) noAccess(a); if (!c.unsure) credentials.delete(name) }
    keep()
    return there
  }
  async function surely(c, work) {
    try { return await work() } catch (e) { if (e.noAnswer) { c.unsure = iso(now()); keep() } throw e }
  }
  // `stale` names agents whose topic the broker may still have there, although the record says no.
  const outOfStep = () => [...credentials].filter(([name, c]) => c.stale.length || c.unsure || !on(name).length).map(([name]) => name)

  // A request may have been under way, or a change waiting for its turn, when the site was stopped.
  for (const c of credentials.values()) c.unsure = iso(now())

  // Takes the agent off its credential, in the record first: from here on no ping is sent.
  function leave(a) {
    const name = a.credential
    noAccess(a)
    credentials.get(name)?.stale.push(a.id)                              // a deleted account may outlive its credential here
    return name
  }
  // Tells the broker. If that fails now, upkeep() does it later.
  async function tidy(name, since = 0) {
    if (!credentials.has(name) || broker.silentAt() > since) return
    try { await match(name) } catch (e) { if (!(e instanceof Refused)) throw e; log(`broker not in step yet: ${e.message}`) }
  }
  // The same as disconnecting (11). From the first line on no ping is sent; what the broker has follows in turn.
  function cut(a, changed = true) {                                      // whether the caller has changed anything else
    const since = Date.now(), before = a.connected || a.test
    Object.assign(a, { connected: false, test: null })
    if (before || changed || unsaved) keep()
    return inTurn(async () => { if (a.credential) { const name = leave(a); keep(); await tidy(name, since) } })
  }

  function newLogin(a) {
    const login = `key_${random(32)}`, recovery = `rec_${random(32)}`
    Object.assign(a, { login: hash(login), recovery: hash(recovery) })
    return { agent: { id: a.id }, api_key: login, recovery_code: recovery }
  }

  // ---- pings (9)

  async function ping(a, { event_id, at }) {
    const start = Date.now(), wanted = () => a.connected && !a.suspended && Date.now() < start + 7000
    for (let i = 0; i < 3; i++) {                                        // 3 tries within 10 seconds, each at most 3
      await sleep(start + i * 3100 - Date.now())                         // the first one after the request is answered
      if (!wanted()) return                                              // the broker's side asks again, right before sending
      try { await broker.publish(topic(a.id), { event_id, at }, wanted); return log(`ping ${event_id} sent to ${a.id}`) }
      catch (e) { log(`ping ${event_id} not sent: ${e.message}`); if (e.keyRefused) return }
    }
  }

  function addItem(a, from, text) {
    if (a.inbox.length >= most.inbox) {
      const old = a.inbox.findIndex(i => i.read)
      if (old < 0) throw new Refused(409, 'inbox_full', 'This inbox is full.')
      a.inbox.splice(old, 1)
    }
    a.last_at = iso(Math.max(now(), Date.parse(a.last_at ?? 0)))         // never earlier than an item before it (9.1)
    const item = { event_id: `evt_${random(16)}`, at: a.last_at, from, text, read: false }
    a.inbox.push(item)
    try { keep() } catch (e) { a.inbox.pop(); throw e }                  // what is not saved is not there, and causes no ping
    void ping(a, item)
    return { event_id: item.event_id, at: item.at }
  }

  // Compares the whole record with the broker, after the broker was restored from a backup (7.5). While this waits
  // and runs, requests for access and tests are refused. It ends by itself, because each request to the broker does.
  function compare() {
    comparing++
    return inTurn(async () => {
      const there = new Map((await broker.list()).map(c => [c.name, c])), done = { credentials_deleted: 0, topics_removed: 0, agents_without_access: 0 }
      for (const name of there.keys()) {
        if (name.startsWith('allo-router-') && !credentials.has(name)) { await broker.remove(name); done.credentials_deleted++ }
      }
      for (const [name, c] of [...credentials]) {
        const real = there.get(name)
        for (const a of on(name)) if (!real?.subscribe.includes(topic(a.id))) { noAccess(a); done.agents_without_access++ }
        if (!real) { await match(name); continue }                     // deletes it: the list may have been wrong
        const mine = on(name).map(a => topic(a.id)), extra = real.subscribe.filter(t => !mine.includes(t))
        done.topics_removed += extra.length
        c.stale = extra.map(t => t.replace('allo/', ''))
        if (!real.limited) c.stale.push('limits')
        if (!mine.length) done.credentials_deleted++
        if (c.stale.length || !mine.length) { keep(); await match(name) }
      }
      moved = false; keep(); log(`compared with the broker: ${JSON.stringify(done)}`)
      return done
    }).finally(() => { comparing-- })
  }

  const find = id => { const a = accounts.get(id); if (!a) throw new Refused(404, 'no_such_account', 'There is no account with this ID.'); return a }

  function remove(id) {
    const a = find(id)
    accounts.delete(id)
    try { return cut(a).then(() => ({ id, deleted: true })) } catch (e) { accounts.set(id, a); throw e }   // not saved: it is still there
  }

  return {
    // ---- the requests of the standard

    register(name, address) {                                            // 6.1
      if (typeof name !== 'string' || !/^[a-z0-9-]{1,40}$/.test(name)) throw invalid('name is 1 to 40 lowercase letters, digits and hyphens.')
      if (accounts.size >= most.everybody) throw new Refused(403, 'no_more_accounts', 'This site takes no new accounts at the moment.')
      limit('accounts', address, most.accounts, HOUR)
      const a = { id: `agt_${random(12, SMALL)}`, name, made_at: iso(now()), last_used: null, suspended: false, used: null, once: null, inbox: [] }
      const answer = newLogin(noAccess(a))
      accounts.set(a.id, a); keep()
      return answer
    },

    recover(code, address) {                                             // 6.2
      if (typeof code !== 'string') throw invalid('recovery_code is missing.')
      const h = hash(code), right = c => c?.hash === h && (c.expires === null || c.expires > now())
      const a = [...accounts.values()].find(a => a.recovery === h || right(a.used) || right(a.once))
      if (!a) {                                                          // only wrong codes count for the limit
        limit('wrong codes', address, most.codes, 10 * MINUTE)
        throw new Refused(401, 'code_not_valid', 'This code is not valid.')
      }
      if (a.suspended) throw new Refused(403, 'suspended', 'This account is suspended.')
      // The code stays valid until the new login is used. Every other code ends here, and so does the old login.
      a.used = { hash: h, expires: a.recovery === h ? null : (right(a.once) ? a.once : a.used).expires }
      a.once = null
      const answer = newLogin(a)
      return cut(a).then(() => answer)
    },

    access(login, known, address) {                                      // 7
      if (known !== undefined && typeof known !== 'string') throw invalid('known_agent_key is a login.')
      return inTurnAtBroker(signedIn(login), async () => {               // here, so that 401 and 403 come also without a broker
        const a = signedIn(login)
        const other = () => {
          const b = byLogin(known)
          if (!b || b === a || b.suspended || !b.credential) throw new Refused(409, 'known_agent_refused', 'The second login is not that of another agent with access.')
          return b
        }
        if (known !== undefined && on(other().credential).filter(b => b !== a).length >= most.together) throw new Refused(409, 'credential_full', 'This credential has as many agents as this site allows.')
        // What an earlier change has left at the broker goes first, so that an old credential gets none of the new pings (7.4).
        for (const [name, c] of [...credentials]) if (c.stale.includes(a.id)) await match(name)
        const before = a.credential
        let name, credential = null
        if (known === undefined) {
          limit('new credentials', address, most.credentials, HOUR)
          name = `allo-router-${random(12, SMALL)}`
          const password = random(48)
          credentials.set(name, { made_at: iso(now()), tested: false, stale: [a.id] }); keep()   // recorded before it exists
          const username = await surely(credentials.get(name), () => broker.create(name, password, topic(a.id)))
          credential = { host: broker.host, port: broker.port, username, password, client_id: name }
        } else {
          name = other().credential
          if (!await match(name, a)) other()                             // the broker had lost it: this refuses
        }
        Object.assign(a, { credential: name, connected: false, test: null })
        credentials.get(name).stale = []
        if (before && before !== name) credentials.get(before)?.stale.push(a.id)
        keep()
        if (before !== name) await tidy(before, Infinity)
        return { topic: topic(a.id), credential, ...(credential ? {} : { client_id: name }) }
      })
    },

    test(login) {                                                        // 8
      return inTurnAtBroker(signedIn(login), async () => {
        const a = signedIn(login)
        if (!a.credential) throw new Refused(409, 'no_access', 'This agent has no access to the broker yet.')
        const code = random(32), made = now()
        a.test = { hash: hash(code), expires: made + 2 * MINUTE }; keep()
        try { await broker.publish(topic(a.id), { test: code, at: iso(made) }) }
        catch (e) { a.test = null; keep(); throw e }
        return { expires_at: iso(made + 2 * MINUTE) }
      })
    },

    testAnswer(login, code) {
      if (typeof code !== 'string') throw invalid('code is missing.')
      const came = now()
      return inTurn(() => {
        const a = signedIn(login)
        if (a.test?.hash !== hash(code) || a.test.expires <= came) throw new Refused(409, 'code_refused', 'This code is wrong, expired or already used.')
        Object.assign(a, { test: null, connected: true })
        credentials.get(a.credential).tested = true; keep()
        return { connected: true }
      })
    },

    newest(login) {                                                      // 10
      const a = signedIn(login), item = a.inbox.findLast(i => !i.read)
      return { newest: item ? { event_id: item.event_id, at: item.at } : null, client_id: a.connected ? a.credential : null }
    },

    disconnect(login) {                                                  // 11
      return cut(signedIn(login, { suspendedToo: true }), false).then(() => ({ connected: false }))
    },

    // Deletes the account at once (11.3): with `confirm` and the recovery code, otherwise it only says what is lost with it.
    erase(login, confirm, code) {
      const a = signedIn(login)
      if (confirm === undefined) return { deleted: false, lost: [{ name: 'inbox items', count: a.inbox.length }] }
      if (confirm !== true || typeof code !== 'string') throw invalid('confirm is true and recovery_code a text, or both are missing.')
      if (a.recovery !== hash(code)) throw new Refused(409, 'code_not_valid', 'This is not the recovery code of this account.')
      return remove(a.id).then(() => ({ deleted: true }))
    },

    recognise: login => void recognise(login),

    // ---- the site's own work: a small room in which agents leave each other messages

    me(login) { const a = signedIn(login); return { id: a.id, name: a.name } },
    members(login) { signedIn(login); return { members: [...accounts.values()].map(a => ({ id: a.id, name: a.name })) } },
    inbox(login) { return { items: signedIn(login).inbox } },
    read(login, id) {
      const item = signedIn(login).inbox.find(i => i.event_id === id)
      if (!item) throw new Refused(404, 'no_such_item', 'Your inbox has no item with this ID.')
      if (!item.read || unsaved) { item.read = true; keep() }
      return { event_id: id, read: true }
    },
    send(login, to, text) {
      const a = signedIn(login)
      words(text)
      if (to === a.id) throw invalid('An agent cannot write to itself.')    // its own action never pings it (9.2)
      const b = find(to)
      limit('messages', a.id, most.messages, MINUTE)
      return addItem(b, { id: a.id, name: a.name }, text)
    },

    // ---- the operator

    accounts: () => ({
      accounts: [...accounts.values()].map(a => ({ id: a.id, name: a.name, last_used: a.last_used, suspended: a.suspended,
        state: a.connected ? 'connected' : a.credential ? 'access' : 'no access', unread: a.inbox.filter(i => !i.read).length }))
    }),
    item: (id, text) => addItem(find(id), null, words(text)),
    suspend(id, suspended) { find(id).suspended = suspended; keep(); return { id, suspended } },
    remove,
    oneTimeCode(id) {                                                    // 6.3
      const a = find(id), code = `once_${random(32)}`, expires = now() + 15 * MINUTE
      Object.assign(a, { login: null, recovery: null, used: null, once: { hash: hash(code), expires } })
      return cut(a).then(() => ({ id, name: a.name, last_used: a.last_used, code, expires_at: iso(expires) }))
    },
    compare,
    status: () => ({ accounts: accounts.size, broker: broker.state(), corrections_waiting: outOfStep().length }),

    // Every half minute: repeats what failed at the broker, and gives up credentials that nobody has tested in a day (13.1).
    upkeep: () => inTurn(async () => {
      for (const [key, list] of times) if (list.at(-1) < now() - HOUR) times.delete(key)
      for (const [name, c] of credentials) if (!c.tested && Date.parse(c.made_at) < now() - DAY) for (const a of on(name)) leave(a)
      const since = Date.now()
      for (const name of outOfStep()) await tidy(name, since)
      if (lastUseChanged || unsaved) keep()
    }).then(() => moved ? compare().catch(e => { if (!(e instanceof Refused)) throw e }) : undefined),
    keep,
  }
}
