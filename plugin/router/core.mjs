// The router's rules. No network, no timers: the clock and the saving are passed in, so it is testable.
import { randomBytes } from 'node:crypto'
import { findProject, folderMark, isLost } from './project.mjs'

export const LEASE_MS = 120_000            // a session that is silent this long has lost its agent
const FORGET_SESSION_MS = 30 * 86_400_000
const HOUR = 3_600_000, WOKEN = 1000  // so many items are remembered, to wake nobody twice for one
// A chat in Codex has no waiting program. The router puts a ping into the chat's own queue as a short message.
export const CHAT_WAIT_MS = 600_000        // a chat that reports no end of its turn for this long gets its ping all the same: Codex holds it back
export const LOST_MS = 60_000              // a message comes right after a turn; one that has not come this long after a later turn is lost
export const RETRY_MS = 30_000, RETRY_MOST_MS = 600_000   // after a failure, the next try: later each time
const TITLE = /^[a-z0-9-]{1,40}$/
const CHAT_ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i   // Codex gives each chat such an ID; nothing else goes onto its command line

export class Refused extends Error {
  constructor(code, message, info = {}) { super(message); this.code = code; this.info = info }
}

const count = r => r.wait.length + (r.more ?? 0)

const newId = prefix => {                  // 26 characters of base32: 130 random bits
  const abc = 'abcdefghijklmnopqrstuvwxyz234567'
  return prefix + [...randomBytes(26)].map(b => abc[b & 31]).join('')
}

export const emptyState = () => ({ version: 1, projects: {}, agents: {}, sessions: {}, locks: {}, sites: {} })

export class Core {
  // mono: milliseconds that stand still while the computer sleeps. wall: the time of day. alive: does that program run?
  // most: how many times an hour this agent may be woken.
  constructor({ state = emptyState(), save = () => {}, mono = () => performance.now(), wall = () => Date.now(), alive = () => true, most = () => 10 } = {}) {
    Object.assign(this, { state, save, mono, wall, alive, most })
    this.onUse = () => {}                  // is told which agent a session has begun to use
    this.gathers = new Set()               // sites whose broker may be about to deliver what it has kept: their pings wait, to wake the agent once
    state.sites ??= {}
    this.renewed = {}                      // agent ID -> mono time of the last sign of life
    for (const id of Object.keys(state.locks)) this.renewed[id] = mono()   // after a restart: a fresh lease
    this.#tidy()
  }
  #tidy() { for (const [k, s] of Object.entries(this.state.sessions)) if (this.wall() - s.seen > FORGET_SESSION_MS && !this.#held(k)) delete this.state.sessions[k] }

  // ---- small functions
  #held(key) { return Object.keys(this.state.locks).find(id => this.state.locks[id].session === key) }
  #lock(id) {                              // the live lock on an agent, dropping one that ran out or whose session is gone
    const l = this.state.locks[id], s = l && this.state.sessions[l.session]
    // A chat in Codex has no program that could stay silent: it ends with a report, or with its Codex program.
    if (l && ((!s?.codex && this.mono() - this.renewed[id] >= LEASE_MS) || !this.alive(s?.pid))) { this.#unlock(id); return null }
    return l ?? null
  }
  #unlock(id) { delete this.state.locks[id]; delete this.renewed[id] }
  #grab(id, key) {
    this.state.locks[id] = { session: key, since: this.wall(), working: false }
    this.renewed[id] = this.mono()
    this.state.sessions[key].last = id
    delete this.state.sessions[key].notice
    const a = this.state.agents[id]        // the agent's chat: where its pings go in Codex, also when that chat has ended
    if (this.state.sessions[key].codex) a.chat = key; else delete a.chat
    this.onUse(id)
  }
  #agents(project) { return Object.values(this.state.agents).filter(a => a.project === project.id && !a.retired) }
  #wakes(a) { const now = this.wall(); return (a.wakes ?? []).filter(t => t > now - HOUR && t <= now) }
  #later(a) { const n = this.most(a.id), l = this.#wakes(a); return n && l.length >= n ? l.at(-n) + HOUR : null }   // when it may be woken again
  #view(a) {
    const l = this.#lock(a.id)
    const sites = Object.entries(a.sites ?? {}).filter(([, r]) => r.on)
    const c = a.chat && this.state.sessions[a.chat]
    return { id: a.id, title: a.title, waiting: sites.reduce((n, [, r]) => n + count(r), a.ping?.count ?? 0), held: l ? this.#holder(l) : null,
      known: Object.keys(a.sites ?? {}).length, later: this.#later(a), chat: c ? { failed: c.wake?.failed ?? null, lost: c.wake?.lost ?? null } : null,
      sites: sites.map(([site, r]) => ({ site, account: r.account, words: r.words ?? null })) }
  }
  used(id) { return !!this.#lock(id) }     // does a session use this agent now?
  mine(key) { const id = this.#held(key); return id && this.#lock(id) ? this.state.agents[id] : null }
  #holder(l) {
    const s = this.state.sessions[l.session]
    return { session: l.session, title: s?.title ?? null, folder: s?.folder ?? null, since: l.since, working: l.working, codex: !!s?.codex }
  }
  #session(key, { conversation, cwd, title, pid, codex } = {}) {
    if (typeof key !== 'string' || !key) throw new Refused('bad-request', 'No session given.')
    if (!this.state.sessions[key]) this.#tidy()
    const s = this.state.sessions[key] ??= { conversation: '', worked: {}, last: null }
    if (conversation) s.conversation = conversation
    if (cwd) s.folder = cwd
    if (pid) s.pid = pid
    if (codex) s.codex = String(codex).slice(0, 1000)   // a chat in Codex, and the Codex program that can reach its queue
    if (title) s.title = String(title).slice(0, 200)
    s.seen = this.wall()
    return s
  }
  #project(cwd) {
    const f = findProject(this.state.projects, cwd)
    if (f.status === 'confirm') throw new Refused('confirm-project',
      'This folder has the path of a known project, but it is not the same folder.', { path: f.root })
    return f
  }
  #title(t) {
    if (!TITLE.test(t ?? '')) throw new Refused('bad-title', 'A title has 1 to 40 characters: a-z, 0-9 and "-".')
    return t
  }
  #find(cwd, title) {
    this.#title(title)
    const { project } = this.#project(cwd)
    const a = project && this.#agents(project).find(x => x.title === title)
    if (!a) throw new Refused('no-agent', `This project has no agent "${title}".`, { title })
    return a
  }
  // Which agent a conversation worked as. Kept per conversation, because "Undo clear" can bring one back.
  #bound(s) { return s.worked[s.conversation] ?? null }
  #bind(s, id) { s.worked[s.conversation] = id }
  #oneAgent(s, id) {
    const was = this.#bound(s)
    if (was && was !== id) throw new Refused('one-agent',
      'This session already worked as another agent.', { title: this.state.agents[was]?.title })
  }
  #take(key, s, id) {
    const other = this.#held(key)
    if (other && other !== id) this.#unlock(other)
    this.#grab(id, key)
    this.#bind(s, id)
    this.save()
    return this.#view(this.state.agents[id])
  }

  // ---- what the user asks for
  list({ cwd }) {
    const { project } = this.#project(cwd)
    return { agents: project ? this.#agents(project).map(a => this.#view(a)) : [] }
  }
  create({ key, conversation, cwd, sessionTitle, title, pid, codex }) {
    this.#title(title)
    const f = this.#project(cwd)
    if (f.project && this.#agents(f.project).some(a => a.title === title))
      throw new Refused('title-used', `This project already has "${title}".`, { title })
    const s = this.#session(key, { conversation, cwd, title: sessionTitle, pid, codex })
    this.#oneAgent(s, null)
    let p = f.project
    if (!p) {
      p = { id: newId('prj_'), path: f.root, mark: folderMark(f.root), created: this.wall() }
      this.state.projects[p.id] = p
    }
    const a = { id: newId('aid_'), project: p.id, title, created: this.wall() }
    this.state.agents[a.id] = a
    return { agent: this.#take(key, s, a.id) }
  }
  take({ key, conversation, cwd, sessionTitle, title, pid, codex, takeover = false }) {
    const a = this.#find(cwd, title)
    const s = this.#session(key, { conversation, cwd, title: sessionTitle, pid, codex })
    this.#oneAgent(s, a.id)
    const l = this.#lock(a.id)
    if (l?.session === key) { this.#bind(s, a.id); this.save(); return { agent: this.#view(a), already: true } }
    if (l) {
      const by = this.#holder(l)
      if (!takeover) throw new Refused('held', `"${title}" is in use.`, { by })
      if (l.working) throw new Refused('working', `"${title}" is working in another session.`, { by })
      const old = this.state.sessions[l.session]
      if (old) { old.last = null; old.notice = { kind: 'taken', title: a.title, id: a.id } }
      this.#unlock(a.id)
      return { agent: this.#take(key, s, a.id), from: by }
    }
    return { agent: this.#take(key, s, a.id) }
  }
  release({ key }) {                       // /allo:stop
    const id = this.#held(key), s = this.#session(key)
    s.last = null
    if (id) { this.#unlock(id); delete this.state.agents[id].chat; delete s.wake }
    this.save()
    return { agent: id ? this.#view(this.state.agents[id]) : null }
  }
  rename({ cwd, title, to }) {
    const a = this.#find(cwd, title)
    this.#title(to)
    if (to !== title && Object.values(this.state.agents).some(x => x.project === a.project && !x.retired && x.title === to))
      throw new Refused('title-used', `This project already has "${to}".`, { title: to })
    a.title = to
    this.save()
    return { agent: this.#view(a) }
  }
  remove({ cwd, title }) {
    const a = this.#find(cwd, title), l = this.#lock(a.id)
    if (l) throw new Refused('held', `"${title}" is in use.`, { by: this.#holder(l) })
    a.retired = this.wall()
    delete a.ping; delete a.notices; delete a.chat
    this.save()
    return { id: a.id, title }
  }
  restore({ cwd, title }) {
    this.#title(title)
    const { project } = this.#project(cwd)
    const a = project && Object.values(this.state.agents)
      .filter(x => x.project === project.id && x.retired && x.title === title).sort((x, y) => y.retired - x.retired)[0]
    if (!a) throw new Refused('no-agent', `No deleted agent "${title}" in this project.`, { title })
    if (this.#agents(project).some(x => x.title === title))
      throw new Refused('title-used', `This project already has "${title}".`, { title })
    delete a.retired
    this.save()
    return { agent: this.#view(a) }
  }
  status({ key, cwd }) {
    const id = this.#held(key), l = id && this.#lock(id)
    return { agent: l ? this.#view(this.state.agents[id]) : null, ...this.list({ cwd }) }
  }

  // ---- projects the router cannot recognise by itself
  lostProjects() {
    return { projects: Object.values(this.state.projects).filter(isLost)
      .map(p => ({ id: p.id, path: p.path, agents: this.#agents(p).map(a => a.title) })).filter(p => p.agents.length) }
  }
  confirmProject({ cwd, same }) {
    const f = findProject(this.state.projects, cwd)
    if (f.status !== 'confirm') throw new Refused('nothing-to-confirm', 'There is nothing to confirm in this folder.')
    if (same) f.project.mark = folderMark(f.root)
    else f.project.path = null             // it stays in the list of lost projects
    this.save()
    return { same: !!same, agents: same ? this.#agents(f.project).map(a => this.#view(a)) : [] }
  }
  reconnect({ cwd, project }) {
    const p = this.state.projects[project]
    if (!p || !isLost(p)) throw new Refused('no-project', 'That project is not one of the lost ones.')
    const f = this.#project(cwd)
    if (f.project && Object.values(this.state.agents).some(a => a.project === f.project.id))
      throw new Refused('has-agents', 'This folder already is a project with agents of its own.')
    if (f.project) delete this.state.projects[f.project.id]
    p.path = f.root
    p.mark = folderMark(f.root)
    this.save()
    return { agents: this.#agents(p).map(a => this.#view(a)) }
  }

  // ---- what the plugin reports about a session
  start({ key, conversation, cwd, title, pid, codex, source }) {
    const s = this.#session(key, { conversation, cwd, title, pid, codex })
    if (source === 'resume') this.#remember(key, s)
    const mine = this.#held(key)
    if (mine) {                            // compacting can happen in the middle of a turn
      if (source !== 'compact') this.state.locks[mine].working = false
      this.renewed[mine] = this.mono()
    }
    let agent = mine ? this.state.agents[mine] : null, busy = null, back = false
    const last = !mine && s.last && this.state.agents[s.last]
    if (last && !last.retired) {
      const l = this.#lock(last.id)
      if (l) { busy = { title: last.title, by: this.#holder(l) }; s.last = null }
      else { this.#grab(last.id, key); agent = last; back = true }      // not bound yet: after /clear any agent may be taken
    }
    let agents = [], confirm = false
    try { agents = this.list({ cwd }).agents } catch (e) { if (e.code !== 'confirm-project') throw e; confirm = true }
    this.save()
    return { agent: agent && this.#view(agent), back, busy, agents, confirm }
  }
  // In a terminal a resumed conversation is a new session to the router: carry over what it worked as.
  #remember(key, s) {
    if (s.worked[s.conversation]) return
    const old = Object.entries(this.state.sessions).filter(([k, o]) => k !== key && o.worked[s.conversation])
      .map(([, o]) => o).sort((a, b) => b.seen - a.seen)[0]
    if (!old) return
    this.#bind(s, old.worked[s.conversation])
    if (old.conversation === s.conversation) s.last ??= old.last
  }
  // queued: the prompt, if it begins like a message that the router puts into the queue of a chat in Codex.
  prompt({ key, conversation, cwd, title, pid, codex, command = false, queued }) {
    const s = this.#session(key, { conversation, cwd, title, pid, codex })
    const id = this.#held(key), notice = s.notice ?? null
    delete s.notice
    let ping = null
    if (s.queued && queued === s.queued.text) {       // the router's own message has arrived
      const q = s.queued, a = this.state.agents[q.id]
      delete s.queued; delete s.wake
      if (id !== q.id) ping = { type: 'moved', title: a?.title ?? null }     // this chat is no longer that agent
      else {
        const { items, ...m } = this.#news(a, false) ?? { type: 'none', id, title: a.title }
        if (m.type !== 'none') this.delivered(key, { ...m, items })
        ping = m
      }
    } else if (s.queued) s.queued.later = true        // another turn has begun since
    if (id) {
      Object.assign(this.state.locks[id], { working: true, turn: this.wall() })
      this.renewed[id] = this.mono()
      if (!command) this.#bind(s, id)
    }
    this.save()
    return { agent: id ? this.#view(this.state.agents[id]) : null, notice, ping }
  }
  turnEnd({ key }) {                       // the turn finished, failed or was interrupted
    const id = this.#held(key), q = this.state.sessions[key]?.queued
    if (q?.later) q.ended ??= this.wall()
    if (id) { this.state.locks[id].working = false; this.renewed[id] = this.mono() }
    if (id || q?.later) this.save()
    return {}
  }
  renew({ key, pid }) {                    // known: this program has reported for the session, so what is held is its own
    const id = this.#held(key)
    if (id) this.renewed[id] = this.mono()
    return { held: !!id, known: !!pid && this.state.sessions[key]?.pid === pid }
  }
  end({ key, pid }) {                      // ended, archived, cleared or crashed: `last` stays, to take it back
    const s = this.state.sessions[key], id = this.#held(key)
    if (pid && s?.pid && s.pid !== pid) return {}   // a late report from a program that was already replaced
    if (s) s.pid = null
    if (id) this.#unlock(id)
    this.save()
    return {}
  }
  // Another program speaks for a session that is an agent, while the session's own program still runs: a claude started
  // by the agent itself, which inherits the app's session ID. It must not act as its parent.
  nested({ key, pid }) {                   // not in Codex: there one program runs all chats, and a chat keeps its ID in the next one
    const s = this.state.sessions[key], id = this.#held(key)
    return !!(pid && s?.pid && s.pid !== pid && !s.codex && id && this.#lock(id))
  }
  // A chat in Codex that was an agent, and no hook has reported from it since it was loaded: its hooks do not run.
  unheard(key) {
    const s = this.state.sessions[key], a = s?.codex && s.last && this.state.agents[s.last]
    return !!a && !a.retired && !this.#lock(a.id)
  }

  // ---- pings
  event({ agent, at }) {
    const a = this.state.agents[agent]
    if (!a || a.retired) throw new Refused('no-agent', 'No such agent.')
    a.ping = { count: (a.ping?.count ?? 0) + 1, latest: Math.max(a.ping?.latest ?? 0, at ?? this.wall()) }
    this.save()
    return { waiting: a.ping.count }
  }
  trouble(kind, on = true) {               // tells every agent that is connected to a site, once; or it is over
    if (!on && !Object.values(this.state.agents).some(a => a.notices?.some(n => n.kind === kind))) return false
    for (const a of Object.values(this.state.agents)) {
      const site = Object.keys(a.sites ?? {}).find(u => a.sites[u].on)
      a.notices = (a.notices ?? []).filter(n => n.kind !== kind)
      if (on && site) a.notices.push({ site, kind })
    }
    this.save()
    return true
  }
  // What a session's watcher should be told now, if anything. Pings are kept back while it is working, and when the
  // agent has been woken often enough within an hour. Two sites with news make two pings.
  due(key) {
    const s = this.state.sessions[key]
    if (s?.notice) return { type: 'taken', ...s.notice }
    const id = this.#held(key), l = id && this.#lock(id), a = l && this.state.agents[id]
    if (!a || l.working) return null
    return this.#news(a)
  }
  #news(a, limited = true) {               // what an agent is to be told next; limited: not more often than is allowed within an hour
    const news = Object.entries(a.sites ?? {}).filter(([u, r]) => r.on && r.wait.length && !this.gathers.has(u)).sort((x, y) => (x[1].at ?? 0) - (y[1].at ?? 0))[0]   // the sites take turns
    if (!a.ping && !news && !a.notices?.length) return null
    a.wakes = this.#wakes(a)
    if (limited && a.wakes.length >= this.most(a.id)) return null
    const who = { id: a.id, title: a.title }
    if (a.notices?.length) return { type: 'notice', ...who, ...a.notices[0], ...(a.notices[0].kind === 'connected' ? { sites: this.#view(a).sites } : {}) }
    if (a.ping) return { type: 'ping', ...who, count: a.ping.count, latest: a.ping.latest }
    const [site, r] = news
    return { type: 'ping', ...who, site, count: count(r), latest: Math.max(...r.wait.map(w => w.at)), words: r.words ?? null, items: [...r.wait] }
  }
  delivered(key, m) {
    const s = this.state.sessions[key], a = this.state.agents[m.id]
    if (m.type === 'taken') { if (s?.notice?.id === m.id) delete s.notice }
    else {
      a.wakes = [...(a.wakes ?? []), this.wall()]
      if (s) this.#bind(s, m.id)
      const r = a.sites?.[m.site]
      if (m.type === 'notice') a.notices = a.notices.filter(n => n.site !== m.site || n.kind !== m.kind)
      else if (!m.site) { if (a.ping && (a.ping.count -= m.count) <= 0) delete a.ping }
      else if (r) {
        r.wait = r.wait.filter(w => !m.items.some(i => i.id === w.id && i.at === w.at)); r.more = 0
        r.at = this.wall()
        r.woken = [...r.woken, ...m.items.map(i => [i.id, i.at])].slice(-WOKEN)
        for (const i of m.items) if (i.answer && (r.last === null || i.at > r.last)) r.last = i.at
      }
    }
    this.save()
  }

  // ---- pings for chats in Codex
  // Which chats are to get a message in their queue now. One at a time for each chat: what comes later waits here,
  // and arrives together with it.
  chats() {
    const out = [], now = this.wall()
    for (const a of Object.values(this.state.agents)) {
      const s = a.chat && this.state.sessions[a.chat]
      if (!s?.codex || !CHAT_ID.test(s.conversation)) continue
      if (s.queued?.ended && now - s.queued.ended >= LOST_MS) { s.wake = this.#again(s, 'lost'); delete s.queued; this.save() }
      if (s.queued || now < (s.wake?.next ?? 0)) continue
      const l = this.#lock(a.id)             // none: the chat has ended. Its queue keeps the message until it is loaded again
      if (l?.working && now - (l.turn ?? 0) < CHAT_WAIT_MS) continue
      const m = this.#news(a)
      if (m) out.push({ key: a.chat, thread: s.conversation, program: s.codex, id: a.id, title: a.title, type: m.type, site: m.site ?? null })
    }
    return out
  }
  #again(s, why) {
    const n = (s.wake?.n ?? 0) + 1, now = this.wall()
    return { n, next: now + Math.min(RETRY_MOST_MS, RETRY_MS * 2 ** (n - 1)), failed: why === 'failed' ? s.wake?.failed ?? now : null, lost: why === 'lost' ? now : s.wake?.lost ?? null }
  }
  queued(key, id, text) {                  // noted before the Codex program is asked, so that the message is known when it arrives
    this.state.sessions[key].queued = { id, text, at: this.wall() }
    this.save()
  }
  unqueued(key) {                          // the Codex program did not take it
    const s = this.state.sessions[key]
    delete s.queued
    s.wake = this.#again(s, 'failed')
    this.save()
  }
}
