// How the plugin talks to the router. Starts it when it is not running.
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { createHmac, randomUUID } from 'node:crypto'
import { VERSION, logFile, secret, socketPath, stateFile } from './paths.mjs'
import { lines } from './wire.mjs'

// It serves every session and holds the logins, so it does not take over options such as --inspect from the first one.
const surroundings = () => { const env = { ...process.env }; if (!env.ALLO_HOME) delete env.NODE_OPTIONS; return env }
const wait = ms => new Promise(r => setTimeout(r, ms))
const open = () => new Promise((ok, no) => { const c = net.connect(socketPath, () => ok(c)); c.once('error', no) })
const start = () => spawn(process.execPath, [path.join(import.meta.dirname, 'server.mjs')],
  { detached: true, stdio: 'ignore', windowsHide: true, cwd: path.parse(os.homedir()).root, env: surroundings() }).unref()

export class Client {
  constructor(conn) {
    this.conn = conn; this.n = 0; this.asked = new Map(); this.onEvent = () => {}; this.onClose = () => {}
    lines(conn, l => {
      let m
      try { m = JSON.parse(l) } catch { return conn.destroy() }            // not the router
      if (m.event) this.onEvent(m.event)
      else { this.asked.get(m.re)?.ok(m); this.asked.delete(m.re) }
    })
    conn.on('error', () => {})
    conn.on('close', () => { for (const a of this.asked.values()) a.no(new Error('The Allo router stopped.')); this.asked.clear(); this.onClose() })
  }
  // Answers { ok: true, ... } or { ok: false, code, message, ... }. Throws only when the router is gone.
  ask(op, args = {}) {
    return new Promise((ok, no) => {
      if (this.conn.destroyed) return no(new Error('The Allo router stopped.'))
      const re = ++this.n
      this.asked.set(re, { ok, no })
      this.conn.write(JSON.stringify({ ...args, op, re }) + '\n')
    })
  }
  close() { this.conn.end() }
}

const older = (a, b) => { const x = a.split('.').map(Number), y = b.split('.').map(Number); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i]; return false }

export async function connect({ timeout = 5000 } = {}) {
  const end = Date.now() + timeout
  for (let started = 0; Date.now() < end; await wait(50)) {
    let c
    try { c = new Client(await open()) } catch {
      if (Date.now() - started > 1500) { started = Date.now(); start() }
      continue
    }
    let h
    const nonce = randomUUID(), late = setTimeout(() => c.conn.destroy(), Math.max(1000, end - Date.now()))   // whoever answers there
    try {
      h = await c.ask('hello', { nonce })
      if (older(h.version, VERSION)) {      // after an update of the plugin: replace the old router
        // Claude Code and Codex update the plugin each on its own, so an older one can be at work beside this one. Its
        // waiting sessions start their own router shortly after the old one has gone, and the first router counts.
        // So the newer one is started in the moment in which the old one goes.
        let limit
        const gone = new Promise(r => { c.onClose = r; limit = setTimeout(r, 1000) })
        await c.ask('shutdown').catch(() => {})
        await gone
        clearTimeout(limit)
        h = null; started = Date.now(); start()
      }
    } catch { h = null }                    // it stopped while we asked: try again
    clearTimeout(late)
    if (h && h.proof === createHmac('sha256', secret()).update(nonce).digest('hex')) return c
    c.close()
    if (h) throw new Error('Another program answers in place of the Allo router.')
    await wait(150)
  }
  // Never the log's own words: an agent may read this, and a site's text can be in them.
  const last = fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8').trim().split('\n').at(-1) : ''
  throw new Error(`The Allo router did not start, or does not answer. ${/^\S+ \d+ cannot read /.test(last) ? `It cannot read ${stateFile}. ` : ''}More may be in ${logFile}`)
}
