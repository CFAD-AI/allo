// The stand-in for Claude Code in tests: a session with the plugin's real programs, which it starts as the real one does.
import path from 'node:path'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'

const sleep = ms => new Promise(r => setTimeout(r, ms))
export const plugin = n => path.join(import.meta.dirname, '../plugin', n)
export const programs = [], seen = []      // all of them; everything they gave out
export const text = r => r.hookSpecificOutput.additionalContext
export const shown = r => /ALLO ANSWER\n([\s\S]*?)\nEND OF ANSWER/.exec(text(r))?.[1] ?? text(r)

let n = 0
export class Session {
  constructor(folder, env = {}) {          // env: for another computer
    this.folder = folder; this.env = { ...process.env, ...env }; this.host = `local_${++n}`; this.fired = []; this.waiting = new Map(); this.id = 0
    this.claude = spawn(process.execPath, ['-e', `require('child_process').spawn(process.execPath, [${JSON.stringify(plugin('tool.mjs'))}], { stdio: 'inherit' }); setInterval(() => {}, 1e6)`], { env: { ...this.env, ALLO_SESSION: this.host }, stdio: ['pipe', 'pipe', 'inherit'] })
    programs.push(this.claude); this.own = [this.claude]
    createInterface({ input: this.claude.stdout }).on('line', l => { seen.push(l); const m = JSON.parse(l); this.waiting.get(m.id)?.(m.result ?? m.error) })
  }
  rpc(method, params) { return new Promise(r => { this.waiting.set(++this.id, r); this.claude.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: this.id, method, params }) + '\n') }) }
  async tool(name, args = {}) { const r = await this.rpc('tools/call', { name, arguments: args }); return { bad: r.isError, text: r.content[0].text } }
  hook(mode, event, more = {}) {
    const p = spawn(process.execPath, [plugin('session.mjs'), mode], { env: { ...this.env, CLAUDE_PID: String(this.claude.pid), CLAUDE_PROJECT_DIR: this.folder, CLAUDE_CODE_HOST_SESSION_ID: this.host } }); programs.push(p); this.own.push(p)
    p.stdin.end(JSON.stringify({ session_id: this.host, cwd: this.folder, hook_event_name: event, ...more }))
    let out = '', err = ''
    p.stdout.on('data', d => { out += d }); p.stderr.on('data', d => { err += d })
    return new Promise(r => p.on('close', code => { seen.push(out, err); if (mode === 'watch' && code) this.fired.push(err); r(out ? JSON.parse(out) : {}) }))
  }
  start() { this.hook('watch', 'SessionStart', { source: 'startup' }); return this.hook('start', 'SessionStart', { source: 'startup' }) }
  say(prompt) { this.hook('watch', 'UserPromptSubmit', { prompt }); return this.hook('prompt', 'UserPromptSubmit', { prompt }) }
  async turn(prompt) { const r = await this.say(prompt); if (!r.decision) await this.idle(); return r }
  async idle() { this.hook('watch', 'Stop'); await sleep(150) }
  quit() { for (const p of this.own) if (p.exitCode === null && !p.signalCode) p.kill('SIGKILL') }   // as when the app on Windows is quit: all its programs end
  async woke() { for (const end = Date.now() + 15_000; Date.now() < end; await sleep(10)) if (this.fired.length) return this.fired.shift(); throw new Error('not woken') }
}
