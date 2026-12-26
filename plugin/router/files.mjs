// Writing a file so that it is never half there: beside it first, then swapped in.
import fs from 'node:fs'
import path from 'node:path'
import { windows } from './program.mjs'

export function writeWhole(file, text) {
  const tmp = file + '.tmp', fd = fs.openSync(tmp, 'w', 0o600)
  try { fs.writeFileSync(fd, text); fs.fsyncSync(fd) } finally { fs.closeSync(fd) }   // all of it, or an error
  for (let i = 1; ; i++) {
    try { fs.renameSync(tmp, file); break } catch (e) {          // on Windows a virus scanner may hold the old file for a moment
      if (!windows || i === 20 || !['EPERM', 'EACCES', 'EBUSY'].includes(e.code)) throw e
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25)
    }
  }
  if (windows) return
  const d = fs.openSync(path.dirname(file), 'r')                 // so that a power cut does not bring the old file back
  try { fs.fsyncSync(d) } finally { fs.closeSync(d) }
}

// Keeps a file in step with the memory. If that fails, for example on a full disk, it is tried again every minute.
// save() also throws then, for what must not go on without having been saved; keep() does not.
export class Kept {
  behind = false
  constructor(write, time, log) { Object.assign(this, { write, time, log }) }
  save() {
    try { this.write(); this.behind = false } catch (e) {
      if (!this.behind) this.log(`cannot save: ${e.message}`)
      this.behind = true
      this.timer ??= this.time.later(60_000, () => { this.timer = null; if (this.behind) this.keep() })
      throw e
    }
  }
  keep() { try { this.save() } catch { /* again in a minute */ } }
}
