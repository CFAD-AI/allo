// /allo:update. The Claude Code that runs this session fetches the newest Allo: the desktop app has no button for
// that, and brings no command "claude" for a terminal.
import fs from 'node:fs'
import path from 'node:path'
import { execFile, execFileSync } from 'node:child_process'
import { powershell, windows } from './router/program.mjs'

const NAME = 'allo', env = process.env

// The program of this session, by its number. An installation through npm runs in Node.js: that one is found by its name.
function program(pid) {
  if (env.ALLO_CLAUDE) return [process.execPath, env.ALLO_CLAUDE]          // for tests: a script that plays Claude Code
  const ask = (file, args) => execFileSync(file, args, { windowsHide: true, timeout: 10_000, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  let file = env.CLAUDE_CODE_EXECPATH
  try {
    if (!file && pid) file = windows ? ask(powershell, ['-NoProfile', '-NonInteractive', '-Command', `(Get-Process -Id ${pid}).Path`])
      : process.platform === 'linux' ? fs.readlinkSync(`/proc/${pid}/exe`) : ask('ps', ['-o', 'comm=', '-p', String(pid)])
  } catch { /* then by its name */ }
  return [file && fs.existsSync(file) && !/^(node|bun|deno)(\.exe)?$/i.test(path.basename(file)) ? file : 'claude']
}

const call = (cmd, args, cwd, ms) => new Promise(done => execFile(cmd[0], [...cmd.slice(1), ...args],
  { cwd, timeout: ms, windowsHide: true, encoding: 'utf8', maxBuffer: 4e6 }, (error, out, err) => done({
    ok: !error, out, code: !error ? null : ['ENOENT', 'EINVAL', 'EACCES'].includes(error.code) ? 'no-program' : error.killed ? 'slow' : 'failed',
    said: `${out}\n${err}`.split('\n').map(l => l.trim()).filter(Boolean).at(-1)?.slice(0, 300),
  })))

// me: { pid, cwd }. Returns { code: updated | same | not-installed | no-program | slow | failed, from?, to?, market?, said? }.
export async function update({ pid, cwd }) {
  const cmd = program(parseInt(pid) || 0), end = Date.now() + 50_000, left = () => Math.max(1000, end - Date.now())   // the command has a minute
  const list = async () => {
    const r = await call(cmd, ['plugin', 'list', '--json'], cwd, Math.min(left(), 20_000))
    try { return r.ok ? { ok: true, mine: JSON.parse(r.out).filter(p => p?.id?.startsWith(`${NAME}@`)) } : r } catch { return { code: 'failed', said: r.said } }
  }
  const before = await list()
  if (!before.ok) return before
  const market = before.mine[0]?.id.slice(NAME.length + 1)
  if (!market) return { code: 'not-installed' }
  for (const m of new Set(before.mine.map(p => p.id.slice(NAME.length + 1)))) {            // without this, Claude Code compares with its old copy
    const r = await call(cmd, ['plugin', 'marketplace', 'update', m], cwd, left())
    if (!r.ok) return { ...r, market }
  }
  for (const p of before.mine) {
    const r = await call(cmd, ['plugin', 'update', p.id, '--scope', p.scope ?? 'user'], cwd, left())
    if (!r.ok) return { ...r, market }
  }
  const after = await list()
  if (!after.ok) return { ...after, market }
  const now = p => after.mine.find(q => q.id === p.id && q.scope === p.scope)?.version, changed = before.mine.find(p => now(p) && now(p) !== p.version)
  return changed ? { code: 'updated', from: changed.version, to: now(changed) } : { code: 'same', to: after.mine[0]?.version ?? before.mine[0].version }
}
