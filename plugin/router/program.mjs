// Which running program is it? Its mark is its number plus its start time, because numbers are used again.
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'

export const windows = process.platform === 'win32'

// Linux: field 22 of /proc/<pid>/stat.
// One that has ended but was not collected by its parent (state Z or X) runs no more: some containers never do that.
const born = pid => { try { const f = fs.readFileSync(`/proc/${pid}/stat`, 'utf8').replace(/^.*\) /s, '').split(' '); return 'ZX'.includes(f[0]) ? null : f[19] } catch { return null } }
// Windows tells it only through PowerShell, which takes about 0.3 seconds.
export const powershell = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
const bornWindows = pid => {
  try {
    return execFileSync(powershell, ['-NoProfile', '-NonInteractive', '-Command', `(Get-Process -Id ${+pid}).StartTime.ToFileTimeUtc()`],
      { windowsHide: true, timeout: 10_000, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  } catch { return null }
}
// exact: the start time is needed even where it is slow to get. Otherwise Windows gives the number alone.
export const mark = (pid, exact) => windows && !exact ? `${pid}` : `${pid}-${windows ? bornWindows(pid) : born(pid)}`

export function alive(mark) {
  const [pid, start] = String(mark ?? '').split('-')
  if (!+pid) return true                   // nobody told us which program it is
  if (!windows) return String(born(pid)) === start
  try { process.kill(+pid, 0); return true } catch (e) { return e.code !== 'ESRCH' }   // 0 only asks, and ends nothing
}

// Linux: is this the first router? Each makes a link with its mark in the closed folder, with a number one higher
// than that of the last one, whose program has ended. The highest number counts. A link is there whole or not at all,
// and needs no room on a full disk.
export function first(dir) {
  const file = n => path.join(dir, `running.${n}`)
  const numbers = () => fs.readdirSync(dir).map(f => +/^running\.(\d+)$/.exec(f)?.[1]).filter(Boolean).sort((a, b) => b - a)
  for (;;) {
    const [last = 0] = numbers()
    if (last) {
      let text
      try { text = fs.readlinkSync(file(last)) } catch (e) { if (e.code === 'ENOENT') continue; text = '' }   // '': not a link of ours
      if (/^\d+-\d+$/.test(text) && alive(text)) return false
    }
    try { fs.symlinkSync(mark(process.pid), file(last + 1)) } catch (e) { if (e.code === 'EEXIST') continue; throw e }
    const [top, ...old] = numbers()
    for (const n of top === last + 1 ? old : [last + 1]) try { fs.unlinkSync(file(n)) } catch { /* gone */ }
    if (top === last + 1) return true
  }
}
