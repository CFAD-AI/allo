// The router: one background program per user account. Started by client.mjs when it is needed.
import fs from 'node:fs'
import net from 'node:net'
import { createHmac } from 'node:crypto'
import { signIn } from './broker.mjs'
import { message, queue } from './codex.mjs'
import { Core, Refused, emptyState } from './core.mjs'
import { Kept, writeWhole } from './files.mjs'
import { VERSION, dataDir, logFile, makeDirs, secret, settingsFile, socketPath, stateFile, vaultFile } from './paths.mjs'
import { alive, first, windows } from './program.mjs'
import { Sites } from './sites.mjs'
import { Time } from './time.mjs'
import { Vault } from './vault.mjs'
import { send } from './web.mjs'
import { lines } from './wire.mjs'

process.umask(0o077)
makeDirs()
const key = secret()
const log = m => {
  try {
    if (fs.statSync(logFile, { throwIfNoEntry: false })?.size > 1e6) fs.renameSync(logFile, logFile + '.old')
    fs.appendFileSync(logFile, `${new Date().toISOString()} ${process.pid} ${m}\n`)
  } catch { /* a full disk must not stop the router */ }
}

// Only one router at a time. On Windows the pipe takes care of that, and the system frees it even after a crash.
// No question is answered before the lines below, up to the end, have run.
const server = net.createServer(talk)
if (windows) await new Promise((ok, no) => server.once('error', no).listen(socketPath, ok))
  .catch(e => { log(`not started: ${e.code}`); process.exit(e.code === 'EADDRINUSE' ? 0 : 1) })
else if (!first(dataDir)) process.exit(0)

let state
try {
  state = fs.existsSync(stateFile) ? JSON.parse(fs.readFileSync(stateFile, 'utf8')) : emptyState()
  if (state.version !== 1) throw new Error(`unknown version ${state.version}`)
} catch (e) {                              // never replace a file that may still hold the user's agents
  log(`cannot read ${stateFile}: ${e.message}`)
  process.exit(3)
}
const time = new Time({ failed: e => log(`error: ${e.stack}`) })
// The user may write other numbers into settings.json: { "wake_ups_per_hour": 10, "wake_ups_per_hour_of": { "<agent ID>": 20 } }
function most(id) {
  try { const s = JSON.parse(fs.readFileSync(settingsFile, 'utf8')), n = s.wake_ups_per_hour_of?.[id] ?? s.wake_ups_per_hour; if (Number.isInteger(n) && n >= 0) return n } catch { /* none */ }
  return 10
}
// A command does not fail because the disk is full: it counts at once, and is saved as soon as there is room.
const file = new Kept(() => writeWhole(stateFile, JSON.stringify(state, null, 1)), time, log)
const core = new Core({ state, alive, wall: () => time.now(), most, save: () => file.keep() })

const watchers = new Map()                 // session key -> its newest connection
function pump() {
  for (const [key, w] of watchers) {
    if (w.sent) continue
    const due = core.due(key)
    if (due) { const { items, ...words } = due; w.sent = due; w.send({ event: words }) }
  }
  for (const c of core.chats()) {          // agents whose chat is in Codex: no watcher waits there
    const text = message(c)
    core.queued(c.key, c.id, text)         // first, so that the message is known when it arrives, and no second one follows
    queue(c.program, c.thread, text).then(r => {
      if (r.ok || r.unsure) return log(`${c.type} for ${c.id} put into the queue of its chat${r.ok ? '' : ', perhaps: the Codex program did not end in time'}`)
      core.unqueued(c.key)
      log(`the Codex program did not take a message for the chat of ${c.id}: ${r.said}`)
    })
  }
}
const own = () => { try { return fs.statSync(socketPath).ino } catch { return null } }
let ino
const beat = () => {
  if (!windows && own() !== ino) stop('nobody can reach it any more')      // its socket was deleted; the next command starts another one
  pump()                                   // a ping held back by the hourly limit
  time.later(30_000, beat)
}

// The sites. The file with the logins may take a second to open, and everything else goes on meanwhile.
const vault = new Vault(vaultFile), sites = new Sites({ core, vault, time, file, net: { send, signIn }, log, changed: () => pump() })
let opened, failures = 0
async function open() {                    // tried again every few minutes, for example if Windows was too busy to answer
  try { await vault.open() } catch (e) {
    log(`the saved logins cannot be used: ${e.message}`)
    enough(); core.gathers.clear()
    if (++failures === (left ? 1 : 2)) core.trouble('locked')
    time.later(3 * 60_000, () => { opened = open(); opened.then(pump, pump) })
    throw new Refused('no-vault', e.message)
  }
  if (failures) log('the saved logins are open again')
  core.trouble('locked', false)
  enough(); core.gathers.clear()
  sites.start()
}
for (const url of Object.keys(state.sites)) core.gathers.add(url)   // until the logins are open, but not for long
const enough = time.later(10_000, () => { core.gathers.clear(); pump() })
const left = core.trouble('locked', false) // a notice that an earlier run has left: is it still true? The first try shows it
opened = open()
opened.then(pump, pump)
const SITES = new Set(['connect', 'disconnect', 'erase', 'instruct', 'request'])

const OPS = new Set(['list', 'create', 'take', 'release', 'rename', 'remove', 'restore', 'status', 'lostProjects',
  'confirmProject', 'reconnect', 'start', 'prompt', 'turnEnd', 'renew', 'end', 'event'])

function talk(conn) {
  let of = null                            // the session this connection waits for
  const me = { sent: null, send: o => conn.writable && conn.write(JSON.stringify(o) + '\n') }
  const answer = m => {
    if (m.op === 'hello') return { version: VERSION, pid: process.pid, proof: createHmac('sha256', key).update(String(m.nonce)).digest('hex') }
    if (m.op === 'shutdown') { setTimeout(stop, 50, 'asked to stop'); return {} }
    if (core.nested(m)) {
      log(`refused ${m.op}: another program in the same session`)
      throw new Refused('nested', 'This session belongs to another program.')
    }
    if (m.op === 'watch') {                // stay connected; the newest watcher of a session wins, unless it is only for the case that there is none
      if (m.spare && watchers.has(m.key)) return { held: false, due: false }
      watchers.get(m.key)?.send({ event: { type: 'replaced' } })
      of = m.key
      watchers.set(of, me)
      return { held: core.renew({ key: of }).held, due: !!core.due(of) }
    }
    if (m.op === 'ack') {                  // the watcher is about to hand it to Claude Code
      if (watchers.get(of) !== me || !me.sent) throw new Refused('not-current', 'Another watcher took over.')
      const now = core.due(of)             // still true? the user may just have stopped or started a turn
      if (now?.type !== me.sent.type || now.id !== me.sent.id || now.site !== me.sent.site) {
        me.sent = null
        throw new Refused('not-current', 'It no longer applies.')
      }
      core.delivered(of, me.sent)
      log(`${me.sent.type} given to the session of ${me.sent.id}`)
      watchers.delete(of)
      return {}
    }
    if (SITES.has(m.op)) return opened.then(() => sites[m.op](m))
    if (m.op === 'status') return opened.then(() => null, e => e).then(e => {
      const r = core.status(m)
      return { ...r, sites: r.agent && !e ? sites.status(r.agent) : [], vault: !e, behind: sites.behind }
    })
    if (m.op === 'remove') return opened.then(() => { const r = core.remove(m); sites.left(r); return r }, () => core.remove(m))
    if (!OPS.has(m.op)) throw new Refused('bad-request', `Unknown request "${m.op}".`)
    if (m.op === 'prompt') { const r = core.prompt(m); if (r.agent) sites.read(r.agent.id); return r }
    if (m.op === 'event') log(`event for ${m.agent}`)
    return core[m.op](m)
  }
  const refuse = (m, e) => {
    if (!(e instanceof Refused)) log(`error in ${m?.op}: ${e.stack}`)
    me.send({ re: m?.re, ok: false, code: e.code ?? 'failed', message: e.message, ...e.info })
  }
  lines(conn, line => {
    let m = {}
    try {
      m = JSON.parse(line)
      const r = answer(m), good = x => me.send({ re: m.re, ok: true, ...x })
      if (r instanceof Promise) r.then(good).catch(e => refuse(m, e)).finally(pump); else good(r)
    } catch (e) { refuse(m, e) }
    pump()
  })
  conn.on('error', () => {})
  conn.on('close', () => { if (of && watchers.get(of) === me) watchers.delete(of) })
}
function stop(why) {
  log(`stopped: ${why}`)
  if (!windows && own() === ino) try { fs.unlinkSync(socketPath) } catch { /* already gone */ }
  process.exit(0)
}
process.on('SIGTERM', () => stop('SIGTERM'))
process.on('SIGINT', () => stop('SIGINT'))
process.on('SIGHUP', () => {})
if (!windows) {
  try { fs.unlinkSync(socketPath) } catch { /* left by a crash, or none */ }
  await new Promise(ok => server.once('error', e => { log(`not started: ${e.code}`); process.exit(1) }).listen(socketPath, ok))
  ino = own()
}
log(`started ${VERSION}`)
beat()
