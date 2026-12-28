// The stand-in for Codex in tests: chats with the plugin's real programs, started as Codex starts them, and a script
// that plays the Codex program itself, for its commands "queue" and "plugin marketplace upgrade".
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'

const sleep = ms => new Promise(r => setTimeout(r, ms))
const without = env => Object.fromEntries(Object.entries(env).filter(([, v]) => v !== undefined))
export const plugin = path.join(import.meta.dirname, '../plugin')
export const programs = []                 // all that were started, to end them after the tests

// It keeps its queue in a file beside itself. A file "fail" there makes it refuse a message; "upgrade.json" says what
// its marketplace command does: { local } for a marketplace that is a folder, { newest, versions } to put a newer
// version in the place of the installed one, as the real program does.
const PROGRAM = `import fs from 'node:fs'
import path from 'node:path'
const dir = import.meta.dirname, a = process.argv.slice(2), after = n => a[a.indexOf(n) + 1], no = m => { console.error('Error: ' + m); process.exit(1) }
if (a[0] === 'queue') {
  if (fs.existsSync(path.join(dir, 'fail'))) no('no session with that ID')
  fs.appendFileSync(path.join(dir, 'queue.jsonl'), JSON.stringify({ thread: after('--thread'), message: after('--message'), all: a }) + '\\n')
} else if (a.slice(0, 3).join(' ') === 'plugin marketplace upgrade' && a[4] === '--json') {
  const s = JSON.parse(fs.readFileSync(path.join(dir, 'upgrade.json'), 'utf8'))
  fs.appendFileSync(path.join(dir, 'calls.txt'), a.join(' ') + '\\n')
  if (s.local) no('marketplace \`' + a[3] + '\` is not configured as a Git marketplace')
  if (s.errors) { console.log(JSON.stringify({ selectedMarketplaces: [a[3]], upgradedRoots: [], errors: s.errors })); process.exit(0) }
  const old = s.newest && fs.readdirSync(s.versions)[0]
  if (old && old !== s.newest) fs.renameSync(path.join(s.versions, old), path.join(s.versions, s.newest))
  console.log(JSON.stringify({ selectedMarketplaces: [a[3]], upgradedRoots: old && old !== s.newest ? ['/somewhere/' + a[3]] : [], errors: [] }, null, 2))
} else no('unknown command ' + a.join(' '))
`

export class Codex {                       // one Codex program, as in the desktop app: it runs all chats
  constructor(dir, root = plugin) {        // root: the folder of the installed plugin
    fs.mkdirSync(dir, { recursive: true })
    Object.assign(this, { dir, root, file: path.join(dir, 'codex.mjs') })
    fs.writeFileSync(this.file, PROGRAM)
    this.open()
  }
  open() { this.app = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1e6)'], { stdio: 'ignore' }); programs.push(this.app) }
  set(name, value) { const f = path.join(this.dir, name); if (value === null) fs.rmSync(f, { force: true }); else fs.writeFileSync(f, typeof value === 'string' ? value : JSON.stringify(value)) }
  queue() { try { return fs.readFileSync(path.join(this.dir, 'queue.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)) } catch { return [] } }
  take(thread) {                           // the messages for one chat, which leave the queue
    const all = this.queue()
    fs.writeFileSync(path.join(this.dir, 'queue.jsonl'), all.filter(m => m.thread !== thread).map(m => JSON.stringify(m) + '\n').join(''))
    return all.filter(m => m.thread === thread).map(m => m.message)
  }
  chat(cwd, more) { return new Chat(this, cwd, more) }
}

export class Chat {
  // helper: one of the app's own chats, which have no transcript file. terminal: a chat in Codex's terminal program,
  // whose hooks are not told where the Codex program is, as the app's are.
  constructor(codex, cwd, { helper = false, terminal = false } = {}) {
    const id = randomUUID()
    Object.assign(this, { codex, cwd, id, key: `codex-${id}`, transcript: helper ? null : path.join(codex.dir, `${id}.jsonl`), env: {}, terminal })
  }
  hook(mode, event, more = {}) {
    const p = spawn(process.execPath, [path.join(this.codex.root, 'session.mjs'), mode, 'codex'],
      { env: without({ ...process.env, ALLO_CODEX: this.codex.file, ALLO_CODEX_PID: String(this.codex.app.pid), CODEX_APP_RUNTIME_CLI_PATH: this.terminal ? undefined : this.codex.file, ...this.env }) }); programs.push(p)
    p.stdin.end(JSON.stringify({ session_id: this.id, transcript_path: this.transcript, cwd: this.cwd, hook_event_name: event, ...more }))
    let out = '', err = ''
    p.stdout.on('data', d => { out += d }); p.stderr.on('data', d => { err += d })
    return new Promise(r => p.on('close', code => { const o = out ? JSON.parse(out) : {}; r({ code, err, out: o, text: o.hookSpecificOutput?.additionalContext ?? '' }) }))
  }
  start(source = 'startup') { return this.hook('start', 'SessionStart', { source }) }
  say(prompt) { return this.hook('prompt', 'UserPromptSubmit', { prompt }) }
  stop() { return this.hook('idle', 'Stop') }
  end() { return this.hook('end', 'SessionEnd', { reason: 'other' }) }
  async turn(prompt) { const r = await this.say(prompt); if (!r.out.decision) await this.stop(); return r.text }
  // The message that the router has put into this chat's queue, once it is there. It stays in the queue.
  async queued(ms = 3000) { for (const end = Date.now() + ms; Date.now() < end; await sleep(20)) { const m = this.codex.queue().find(m => m.thread === this.id); if (m) return m.message } return null }
  // What Codex does when the chat is loaded and not working: each message in its queue starts a turn.
  async deliver() { const texts = []; for (const m of this.codex.take(this.id)) texts.push(await this.turn(m)); return texts }
  // A call of one of the agent's tools. Codex starts the tool program from the plugin's folder, and names the chat with each call.
  tool(name, args = {}, meta = { threadId: this.id, sessionId: this.id }) {
    const p = spawn(process.execPath, ['./tool.mjs', 'codex'], { cwd: this.codex.root, env: without({ ...process.env, CODEX_APP_RUNTIME_CLI_PATH: undefined, ...this.env }) }); programs.push(p)   // Codex tells the tool program nothing
    return new Promise(r => { p.stdout.once('data', d => { p.kill(); const { result } = JSON.parse(d); r({ bad: result.isError, text: result.content[0].text }) })
      p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args, _meta: meta } }) + '\n') })
  }
}
