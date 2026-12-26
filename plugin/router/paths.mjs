// Where the router keeps its data and where it can be reached. ALLO_HOME moves both, for tests.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash, randomBytes } from 'node:crypto'
import { windows } from './program.mjs'

export const VERSION = '0.6.3'
const env = process.env, own = env.ALLO_HOME
// Not in AppData on Windows: the Claude app gets a private copy of that folder, which no other program sees.
export const dataDir = own ?? (windows ? path.join(os.homedir(), '.allo') : path.join(env.XDG_DATA_HOME ?? path.join(os.homedir(), '.local/share'), 'allo'))
export const place = createHash('sha256').update(dataDir).digest('hex').slice(0, 16)
export const socketPath = windows ? `\\\\.\\pipe\\allo-${place}` : path.join(dataDir, 'router.sock')
export const stateFile = path.join(dataDir, 'state.json')
export const vaultFile = path.join(dataDir, 'secrets.json')
export const settingsFile = path.join(dataDir, 'settings.json')
export const logFile = path.join(dataDir, 'router.log')

export function makeDirs() {
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 })
  if (windows) return                      // there the user's own folder is closed to other users already
  if (fs.statSync(dataDir).uid !== process.getuid()) throw new Error(`${dataDir} belongs to another user`)
  fs.chmodSync(dataDir, 0o700)             // only this user account may enter
}

// Shows that the real router answers: only this user can read the file. On Windows any user of the PC could
// open a pipe with our name while no router runs, and feed words to the agents.
export function secret() {
  const file = path.join(dataDir, 'router.key'), read = () => fs.readFileSync(file, 'utf8')
  try { return read() } catch { /* not there yet */ }
  makeDirs()
  const mine = `${file}.${process.pid}`
  fs.writeFileSync(mine, randomBytes(32).toString('hex'), { mode: 0o600 })
  try { fs.linkSync(mine, file); fs.unlinkSync(mine) } catch (e) {   // whole or not at all, and the first one wins
    if (e.code === 'EEXIST') fs.unlinkSync(mine); else fs.renameSync(mine, file)
  }
  return read()
}
