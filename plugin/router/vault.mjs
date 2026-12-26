// The logins, recovery codes and broker passwords, in a file of their own. On Windows it is encrypted with a key that
// Windows keeps for this computer login (DPAPI). On Linux it is closed to other computer logins.
import fs from 'node:fs'
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { execFile } from 'node:child_process'
import { writeWhole } from './files.mjs'
import { powershell, windows } from './program.mjs'

const NAME = 'aes-256-gcm'
// The bytes go in and out through pipes, never on the command line, which other programs can see.
const dpapi = (what, bytes) => new Promise((ok, no) => {
  const p = execFile(powershell, ['-NoProfile', '-NonInteractive', '-Command',
    `Add-Type -AssemblyName System.Security; $b=[Convert]::FromBase64String([Console]::In.ReadToEnd()); [Convert]::ToBase64String([Security.Cryptography.ProtectedData]::${what}($b,$null,'CurrentUser'))`],
  { windowsHide: true, timeout: 30_000, encoding: 'utf8' }, (e, out) => {
    const b = Buffer.from(e ? '' : out.trim(), 'base64')
    if (b.length) ok(b); else no(new Error('Windows did not open its key store.'))
  })
  p.stdin.on('error', () => {})
  p.stdin.end(bytes.toString('base64'))
})

export class Vault {
  sites = {}                               // address of the site -> { credential, agents, leaving }
  constructor(file, { system = windows ? dpapi : null } = {}) { this.file = file; this.system = system }
  async open() {                           // never replaces a file that it cannot read
    let f = null
    // Not the reason: it would quote the file, and it goes into the log.
    if (fs.existsSync(this.file)) { const t = fs.readFileSync(this.file, 'utf8'); try { f = JSON.parse(t) } catch { throw new Error('The file is damaged.') } }
    if (f && f.version !== 1) throw new Error(`unknown version ${f.version}`)
    if (this.system) {
      this.key = f ? await this.system('Unprotect', Buffer.from(f.key, 'base64')) : randomBytes(32)
      this.wrapped = f ? f.key : (await this.system('Protect', this.key)).toString('base64')
    }
    if (f) this.sites = this.system ? this.#decrypt(f) : f.sites
    return this
  }
  #decrypt(f) {
    const d = createDecipheriv(NAME, this.key, Buffer.from(f.iv, 'base64')).setAuthTag(Buffer.from(f.tag, 'base64'))
    return JSON.parse(Buffer.concat([d.update(f.data, 'base64'), d.final()]).toString('utf8'))
  }
  save() {
    const plain = JSON.stringify(this.sites)
    if (!this.system) return writeWhole(this.file, `{"version":1,"sites":${plain}}`)
    const iv = randomBytes(12), c = createCipheriv(NAME, this.key, iv), data = Buffer.concat([c.update(plain, 'utf8'), c.final()])
    writeWhole(this.file, JSON.stringify({ version: 1, key: this.wrapped, iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64'), data: data.toString('base64') }))
  }
  // Everything that nobody may see. `at`: for texts at one site. A login that another site has chosen counts there only
  // if it looks like one, so that no site can choose a common text as login and so block the work at others.
  secrets(at) {
    const all = []
    for (const [url, s] of Object.entries(this.sites)) {
      const l = [s.credential?.password]
      for (const a of [...Object.values(s.agents), ...s.leaving]) l.push(a.key, a.code, a.kept?.code, a.prev?.code)
      all.push(...l.filter(x => x && (!at || at === url || (/^(?=.*\d)[A-Za-z0-9_-]{20,}$/.test(x) || /^(?!\/|.*:\/\/)(?=.*\d)(?=.*[a-z])(?=.*[A-Z])[A-Za-z0-9._~+/=:-]{20,}$/.test(x)))))
    }
    return all
  }
}
