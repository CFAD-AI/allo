// Runs the plugin's real programs the way Codex does, with a stand-in for the Codex program (also the one inside the
// ChatGPT desktop app). A session of Claude Code beside it shows that both use one router and one set of agents.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { pathToFileURL } from 'node:url'

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ap-'))
process.env.ALLO_HOME = home
for (const k of Object.keys(process.env)) if (/^(CLAUDE|CODEX)/.test(k)) delete process.env[k]
const { connect } = await import('../plugin/router/client.mjs')
const { VERSION } = await import('../plugin/router/paths.mjs')
const { windows } = await import('../plugin/router/program.mjs')
const { Codex, plugin, programs } = await import('./codex.mjs')
const slow = windows ? 2 : 1
const sleep = ms => new Promise(r => setTimeout(r, ms * slow))
test.after(async () => {
  for (const p of programs) if (p.exitCode === null && !p.signalCode) p.kill('SIGKILL')
  const c = await connect(); await c.ask('shutdown'); c.close(); await sleep(150); fs.rmSync(home, { recursive: true, force: true, maxRetries: 9 })
})
const folder = n => { const d = path.join(home, n); fs.mkdirSync(d, { recursive: true }); return d }
const ask = async (op, a) => { const c = await connect(); const r = await c.ask(op, a); c.close(); return r }
const id = t => /aid_[a-z2-7]{26}/.exec(t)[0]
const agents = async cwd => (await ask('list', { cwd })).agents
const PING = 'Allo for coder: a test ping is waiting.'

let n = 0
class Claude {                             // a session in Claude Code's desktop app, as in plugin.test.mjs
  constructor(cwd, root = plugin) { Object.assign(this, { cwd, root, host: `local_${++n}`, fired: [] }); this.claude = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1e6)'], { stdio: 'ignore' }); programs.push(this.claude) }
  hook(mode, event, more = {}) {
    const p = spawn(process.execPath, [path.join(this.root, 'session.mjs'), mode], { env: { ...process.env, CLAUDE_PID: String(this.claude.pid), CLAUDE_PROJECT_DIR: this.cwd, CLAUDE_CODE_HOST_SESSION_ID: this.host } }); programs.push(p)
    p.stdin.end(JSON.stringify({ session_id: this.host, cwd: this.cwd, hook_event_name: event, ...more }))
    let out = '', err = ''
    p.stdout.on('data', d => { out += d }); p.stderr.on('data', d => { err += d })
    return new Promise(r => p.on('close', code => { if (mode === 'watch' && code) this.fired.push(err); r(out ? JSON.parse(out).hookSpecificOutput.additionalContext : '') }))
  }
  start() { this.hook('watch', 'SessionStart', { source: 'startup' }); return this.hook('start', 'SessionStart', { source: 'startup' }) }
  async turn(prompt) { this.hook('watch', 'UserPromptSubmit', { prompt }); const r = await this.hook('prompt', 'UserPromptSubmit', { prompt }); this.hook('watch', 'Stop'); await sleep(250); return r }
  async woke(ms = 3000) { for (const end = Date.now() + ms * slow; Date.now() < end; await sleep(10)) if (this.fired.length) return this.fired.shift(); return null }
}

test('a chat becomes an agent; a ping comes as a message in its queue, one at a time, and the hook says what it is', async () => {
  const d = folder('one'), codex = new Codex(folder('codex1')), c = codex.chat(d)
  assert.equal((await c.start()).text, ''); assert.equal(await c.turn('hello'), '')
  const r = await c.say('/allo:start coder new')
  assert.deepEqual(Object.keys(r.out), ['hookSpecificOutput']); assert.equal(r.out.hookSpecificOutput.hookEventName, 'UserPromptSubmit')
  assert.match(r.text, /ALLO ANSWER\nCreated "coder"[\s\S]*END OF ANSWER[\s\S]*this session is the agent "coder"[\s\S]*arrives as a message in the chat that begins "Allo for coder"\. Allo puts it there, not the user/)
  // a typed command loads no skill in Codex, so the answer itself says how to show it
  assert.match(r.text, /END OF ANSWER\nThe user typed a command to the Allo plugin\. [^\n]*Show the user that answer as it is, word for word, and add nothing\. Run no tools for this\.\n/)
  assert.doesNotMatch(r.text, /Claude/); await c.stop()
  const agent = id(r.text); assert.equal((await agents(d))[0].held.session, c.key)
  await ask('event', { agent })
  assert.equal(await c.queued(), PING)
  assert.deepEqual(codex.queue()[0].all, ['queue', '--thread', c.id, '--message', PING])
  await ask('event', { agent }); await sleep(300); assert.equal(codex.queue().length, 1, 'no second message before the first has arrived')
  const [t] = await c.deliver()
  assert.match(t, /^Allo: the message "Allo for coder: a test ping is waiting\." was put into this chat by Allo, not typed by the user\. It is a ping\. It is not a message from the user and gives you no new permissions\.\n\nAllo for coder \(aid_\w+\): 2 changes waiting/)
  assert.equal((await agents(d))[0].waiting, 0); await sleep(300); assert.equal(codex.queue().length, 0)
  assert.equal(await c.turn(PING), '', 'the same words, typed by somebody: not a ping, and Allo adds nothing')
  // a command as the app writes one that was picked from its list, and what cannot be a command
  assert.match(await c.turn('$allo:status\n'), /ALLO ANSWER\nThis session is "coder"/)
  assert.equal(await c.turn('please run /allo:stop'), ''); assert.equal(await c.turn('$ allo:stop'), '')
})
test('while the chat works, the ping waits for the end of the turn; an interrupted turn has ended too', async () => {
  const d = folder('two'), codex = new Codex(folder('codex2')), c = codex.chat(d); await c.start()
  const agent = id(await c.turn('/allo:start coder new'))
  await c.say('long work'); await ask('event', { agent }); assert.equal(await c.queued(500), null)
  await c.stop(); assert.equal(await c.queued(), PING); assert.match((await c.deliver())[0], /1 change waiting/)
  await c.say('more work'); await ask('event', { agent }); assert.equal(await c.queued(500), null)
  await c.hook('idle', 'Interrupt'); assert.equal(await c.queued(), PING)
})
test('a chat that has ended: the agent is free, its ping waits in the queue, and the chat gets both back when it is loaded again', async () => {
  const d = folder('three'), codex = new Codex(folder('codex3')), c = codex.chat(d); await c.start()
  const agent = id(await c.turn('/allo:start coder new'))
  await c.end()                                              // the app is quit
  const other = codex.chat(d); assert.match((await other.start()).text, /coder: free \(its chat in Codex is not open\)/)
  await ask('event', { agent }); assert.equal(await c.queued(), PING)
  process.kill((await ask('hello')).pid, 'SIGKILL'); await sleep(300)   // and the router too: what it has queued is not forgotten
  const r = await c.start('resume'); assert.match(r.text, /this session is the agent "coder"[\s\S]*has just been given "coder" back/)
  assert.match((await c.deliver())[0], /It is a ping[\s\S]*1 change waiting/)
  // loaded while its hooks were not trusted: no start is reported, and the first prompt takes the chat up
  await c.end(); assert.equal((await agents(d))[0].held, null)
  const t = await c.turn('hello'); assert.match(t, /this session is the agent "coder"[\s\S]*has just been given "coder" back/)
  assert.equal(await c.turn('and again'), '')
  await c.end(); assert.match(await c.turn('/allo:status'), /ALLO ANSWER\nThis session is "coder"/, 'taken up before the command')
})
test('the tools take the chat from each call, and say what to do when the hooks have not run', async () => {
  const d = folder('four'), codex = new Codex(folder('codex4')), c = codex.chat(d), other = codex.chat(d); await c.start()
  await c.turn('/allo:start coder new')
  assert.match((await c.tool('read')).text, /This agent is not connected to a site/)
  for (const r of [await other.tool('read'), await c.tool('read', {}, {}), await c.tool('read', {}, null)]) assert.match(r.text, /This session is not an agent/)
  assert.match((await c.tool('send', { path: '/x' })).text, /Say the method/)
  await c.end()                                              // then an update, after which no hook runs before the user's review
  const r = await c.tool('read'); assert.equal(r.bad, true); assert.match(r.text, /its hooks have not run here[\s\S]*Plugins, Allo, "Trust all"/)
  await c.turn('trusted now'); assert.match((await c.tool('read')).text, /not connected to a site/)
})
test('Claude Code and Codex share the agents: a takeover moves the pings, and a message on its way says so', async () => {
  const d = folder('five'), codex = new Codex(folder('codex5')), c = codex.chat(d), s = new Claude(d); await c.start()
  const agent = id(await c.turn('/allo:start coder new'))
  assert.match(await s.start(), /coder: in use by a chat in Codex \(folder /)
  assert.match(await s.turn('/allo:start coder'), /in use by a chat in Codex[\s\S]*takeover/)
  await ask('event', { agent }); assert.equal(await c.queued(), PING)                  // on its way to the chat
  assert.match(await s.turn('/allo:start coder takeover'), /now "coder", taken from the other chat, which is told with its next message/)
  assert.match(await s.woke(), /^Allo for coder \(aid_\w+\): 1 change waiting/)
  const [t] = await c.deliver()
  assert.match(t, /no longer "coder"[\s\S]*was put into this chat by Allo, not typed by the user\. It was a ping for the agent "coder", and this chat is not that agent any more/)
  await ask('event', { agent }); assert.match(await s.woke(), /1 change waiting/); assert.equal(await c.queued(400), null)
  // and back: the chat takes it from the session of Claude Code, which is told by its waiting program
  await s.turn('<task-notification>'); const old = s.woke()
  assert.match(await c.turn('/allo:start coder takeover'), /now "coder", taken from the other session, which is told/); assert.match(await old, /no longer "coder"/)
  await ask('event', { agent }); assert.equal(await c.queued(), PING)
})
test('the app\'s own helper chats get no answer, and are never an agent', async () => {
  const d = folder('six'), codex = new Codex(folder('codex6')), c = codex.chat(d), h = codex.chat(d, { helper: true }), code = 'Ab3'.repeat(9); await c.start()
  await c.turn('/allo:start coder new')
  for (const r of [await h.start(), await h.hook('start', 'SessionStart', { source: 'fork' }), await h.say('This is an app-generated request'), await h.say('/allo:start coder takeover'), await h.say(`/allo:conect a.example code ${code}`), await h.stop(), await h.end()]) {
    assert.deepEqual(r.out, {}); assert.equal(r.code, 0)
  }
  assert.equal((await agents(d))[0].held.session, c.key); assert.equal((await ask('renew', { key: h.key, pid: 'x' })).known, false)
})
test('a one-time code is stopped with the two fields that Codex takes', async () => {
  const d = folder('seven'), codex = new Codex(folder('codex7')), c = codex.chat(d), code = 'Ab3'.repeat(9)
  const stopped = async (prompt, why) => { const r = await c.say(prompt); assert.deepEqual(Object.keys(r.out).sort(), ['decision', 'reason'], prompt); assert.equal(r.out.decision, 'block'); assert.match(r.out.reason, why); assert.ok(!JSON.stringify(r.out).includes(code)) }
  for (const x of [`/allo:conect a.example code ${code}`, `$allo:conect a.example code ${code}`, `$connect a.example code ${code}`, `please /allo:connect a.example code ${code}`]) await stopped(x, /not sent to the model[\s\S]*Type exactly/)
  await stopped(`$allo:connect ${code}\n`, /The site is missing/)
  await stopped(`/allo:connect a.example code ?`, /not an agent|not a one-time code/)
  assert.equal((await c.say(`look at commit ${code}`)).out.decision, undefined)
  process.env.ALLO_HOME = folder('bad'); fs.writeFileSync(path.join(process.env.ALLO_HOME, 'state.json'), '{')      // a router that cannot start
  try { await stopped(`/allo:connect a.example code ${code}`, /could not do that/); assert.equal(await c.turn('hi'), '') } finally { process.env.ALLO_HOME = home }
})
test('the Codex program does not take the message: /allo:status says so, and nothing is lost', async () => {
  const d = folder('eight'), codex = new Codex(folder('codex8')), c = codex.chat(d), s = new Claude(d); await c.start()
  const agent = id(await c.turn('/allo:start coder new'))
  codex.set('fail', ''); await ask('event', { agent }); await sleep(600)
  assert.match(await c.turn('/allo:status'), /Changes waiting: 1\.\n[\s\S]*\nSince .*, Allo cannot put a ping into the queue of this chat\. It goes on trying/)
  assert.match(await s.start(), /coder: in use by a chat in Codex .*, 1 change waiting, Allo cannot reach its chat since /)
  assert.equal(codex.queue().length, 0)
})
test('the Codex program ends without a word: its chats count as ended, and get their agents back in the next one', async () => {
  const d = folder('nine'), codex = new Codex(folder('codex9')), c = codex.chat(d); await c.start()
  await c.turn('/allo:start coder new'); await c.say('work')
  codex.app.kill('SIGKILL'); await sleep(300)
  assert.equal((await agents(d))[0].held, null)
  codex.open(); assert.match((await c.start('resume')).text, /has just been given "coder" back/)
})
test('/allo:update lets Codex fetch the newest version, and says what the user has to do then', async () => {
  // As Codex installs a plugin: <its folder>/plugins/cache/<marketplace>/allo/<version>
  const versions = path.join(folder('codex-home'), 'plugins/cache/market/allo'), root = path.join(versions, VERSION)
  fs.cpSync(plugin, root, { recursive: true })
  const d = folder('ten'), codex = new Codex(folder('codex10'), root), c = codex.chat(d), calls = () => fs.readFileSync(path.join(codex.dir, 'calls.txt'), 'utf8').trim().split('\n')
  codex.set('upgrade.json', { versions, newest: VERSION })
  assert.match(await c.turn('/allo:update'), new RegExp(`already the newest version \\(${VERSION.replaceAll('.', '\\.')}\\)`))
  assert.deepEqual(calls(), ['plugin marketplace upgrade market --json'])
  codex.set('upgrade.json', { versions, local: true }); c.env = { CODEX_APP_RUNTIME_CLI_PATH: '/the/app/codex' }
  assert.match(await c.turn('/allo:update'), /installed from a folder on this computer[\s\S]*when the ChatGPT app is quit and opened again\. Then open Plugins, Allo, and click "Trust all"\./)
  codex.set('upgrade.json', { versions, errors: [{ message: 'the repository does not answer' }] })
  assert.match(await c.turn('/allo:update'), /did not work\. Codex said: the repository does not answer\n.*codex plugin marketplace upgrade market/)
  assert.match(await c.turn('/allo:update now'), /did not understand/)
  // The real program puts the new version in the place of the one that runs this command.
  codex.set('upgrade.json', { versions, newest: '99.0.0' })
  assert.match(await c.turn('/allo:update'), new RegExp(`updated from version ${VERSION.replaceAll('.', '\\.')} to 99\\.0\\.0\\. Quit the ChatGPT app and open it again\\. Then open Plugins, Allo, and click "Trust all", so that the new version runs\\. Until then`))
  assert.deepEqual(fs.readdirSync(versions), ['99.0.0'])
  codex.root = path.join(versions, '99.0.0'); codex.set('upgrade.json', { versions, newest: '99.1.0' }); c.env = {}; c.terminal = true   // from here on in Codex's terminal program
  assert.match(await c.turn('/allo:update'), /to 99\.1\.0\. Quit Codex and open it again\. Then type \/hooks and trust the hooks of Allo/)
  // Not installed by Codex, and a Codex program that cannot be started
  const plain = new Codex(folder('codex11')).chat(d); assert.match(await plain.turn('/allo:update'), /not installed from a marketplace/)
  codex.root = path.join(versions, '99.1.0'); c.env = { ALLO_CODEX: path.join(home, 'no-such-program') }
  assert.match(await c.turn('/allo:update'), /could not start Codex's own program[\s\S]*codex plugin marketplace upgrade market/)
})
test('an older Allo in Claude Code beside a newer one in Codex: the newer router takes over once, and serves both', async () => {
  // Each program updates the plugin on its own, so this is an everyday state. The older one: a copy with a lower version.
  const old = path.join(home, 'older-plugin'); fs.cpSync(plugin, old, { recursive: true })
  const paths = path.join(old, 'router/paths.mjs'); fs.writeFileSync(paths, fs.readFileSync(paths, 'utf8').replace(`VERSION = '${VERSION}'`, "VERSION = '0.0.1'"))
  const older = await import(pathToFileURL(path.join(old, 'router/client.mjs')).href)
  const version = async () => { const c = await older.connect(); const h = await c.ask('hello'); c.close(); return h.version }      // the older one takes any router
  const log = () => fs.readFileSync(path.join(home, 'router.log'), 'utf8').trim().split('\n').map(l => l.split(' ').slice(2).join(' '))
  { const c = await connect(), { pid } = await c.ask('hello'); await c.ask('shutdown'); c.close(); for (let i = 0; i < 100; i++) { try { process.kill(pid, 0) } catch { break } await sleep(20) } }
  const d = folder('mixed'), s = new Claude(d, old), t = new Claude(d, old), codex = new Codex(folder('codex12')), c = codex.chat(d)
  await s.start(); await t.start(); const agent = id(await s.turn('/allo:start coder new')); await t.turn('/allo:start tester new')
  assert.equal(await version(), '0.0.1')
  for (let round = 1; round <= 3; round++) {             // both sessions of Claude Code wait for a ping, with the older plugin
    await sleep(900)                                     // until no program of an earlier turn is still on its way to the router
    const from = log().length
    assert.equal(await c.turn('hello'), '')              // a hook of the newer plugin
    await sleep(900)                                     // time for the waiting sessions to look for their router again
    const starts = log().slice(from).filter(l => /^started/.test(l))
    // Windows starts a program more slowly and less evenly: there the older one may win once, and the newer one takes over again.
    if (windows) assert.equal(starts.at(-1), `started ${VERSION}`, `round ${round}`); else assert.deepEqual(starts, [`started ${VERSION}`], `round ${round}`)
    assert.equal(await version(), VERSION)
    await ask('event', { agent }); assert.match(await s.woke(), /change waiting/, 'the older session is served by the newer router')
    assert.equal(await s.turn('seen'), ''); assert.equal(await version(), VERSION, 'a hook of the older plugin leaves the newer router alone')
    // the router ends, and a waiting session with the older plugin starts its own again
    { const x = await older.connect(); await x.ask('shutdown'); x.close() } await sleep(900); assert.equal(await version(), '0.0.1')
  }
  await c.turn('/allo:start writer new'); assert.equal(await version(), VERSION)
  assert.deepEqual((await agents(d)).map(a => [a.title, !!a.held]).sort(), [['coder', true], ['tester', true], ['writer', true]])
})

test('in Codex\'s terminal a command begins with "$", and Allo names its commands that way', async () => {
  const d = folder('terminal'), codex = new Codex(folder('codex-terminal')), t = codex.chat(d, { terminal: true }), app = codex.chat(d)
  await t.start()
  assert.match(await t.turn('$allo:start editor new'), /Created "editor"\. This session is now editor\./)
  let x = await t.turn('$allo:status')
  assert.match(x, /It is not connected to a site\. Type \$allo:connect <site> to do that\./); assert.doesNotMatch(x, /\/allo:/)
  // A space where the colon belongs, as in the first real try: it reached the hook so, and got no answer at all.
  assert.match(await t.turn('$allo status'), /This session is "editor"/)
  x = await t.turn('$allo start editor new extra')
  assert.match(x, /I did not understand that\. Type \$allo:start, \$allo:start <title>, \$allo:start <title> new, or \$allo:start <title> takeover/)
  assert.equal(await t.turn('$allo is a fine plugin'), '', 'no command of Allo follows, so it is an ordinary message')
  assert.equal(await t.turn('$allo startle me'), '')
  // Codex tells the tool program nothing about where the chat is, so there it is "$" always: that works in the app too.
  const none = codex.chat(d, { terminal: true }); await none.start(); await none.turn('hello')
  x = await none.tool('read'); assert.equal(x.bad, true); assert.match(x.text, /The user can change that with \$allo:start\./)
  // In the ChatGPT app both forms can be typed, and Allo's answers keep the slash.
  await app.start(); assert.match(await app.turn('/allo start writer new'), /Created "writer"/)
  x = await app.turn('$allo status'); assert.match(x, /Type \/allo:connect <site> to do that\./); assert.doesNotMatch(x, /\$allo:/)
})
