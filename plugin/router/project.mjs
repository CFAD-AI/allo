// Which project does a folder belong to?
import fs from 'node:fs'
import path from 'node:path'

const read = f => { try { return fs.readFileSync(f, 'utf8').trim() } catch { return null } }

const real = p => { try { return fs.realpathSync.native(p) } catch { return null } }
// A path that leads to another computer. Only looking at it can already sign the user in there, on Windows.
const away = p => /^[\\/]{2}/.test(p)

// The main git folder for `dir`, also from a subfolder or a worktree. Null when there is no git.
export function gitRoot(dir) {
  for (let d = dir; ; d = path.dirname(d)) {
    const dot = path.join(d, '.git')
    const st = fs.statSync(dot, { throwIfNoEntry: false })
    if (st?.isDirectory()) return d
    if (st?.isFile()) {
      const m = /^gitdir:\s*(.+)$/m.exec(read(dot) ?? '')
      if (!m) return d
      if (away(m[1]) && !away(d)) return d
      const gitdir = path.resolve(d, m[1])
      const common = read(path.join(gitdir, 'commondir'))   // only worktrees have this file
      if (!common || (away(common) && !away(d))) return d   // a submodule is a project of its own
      const main = path.resolve(gitdir, common), back = read(path.join(gitdir, 'gitdir'))
      // The main folder has to know this worktree. Otherwise any folder could say that it belongs there.
      if (!back || (away(back) && !away(d)) || real(path.resolve(gitdir, back)) !== real(dot) || real(path.dirname(gitdir)) !== real(path.join(main, 'worktrees'))) return d
      return path.basename(main) === '.git' ? path.dirname(main) : d
    }
    if (path.dirname(d) === d) return null
  }
}

// The folder's number on the disk plus its creation time. Null if the disk does not record both.
export function folderMark(dir) {
  const st = fs.statSync(dir, { bigint: true, throwIfNoEntry: false })
  if (!st?.isDirectory() || !st.birthtimeNs) return null
  return `${st.ino}-${st.birthtimeNs}`
}

// Returns { status, project?, root } where status is
//   known    the project was recognised (its path is brought up to date)
//   confirm  the path is known but it is another folder: the user must say if it is the same project
//   unknown  no project here yet
export function findProject(projects, cwd) {
  const here = fs.realpathSync.native(cwd)              // on Windows also with the capitals of the disk
  const all = Object.values(projects)
  const byMark = dir => { const m = folderMark(dir); return m && all.find(p => p.mark === m) }
  const check = dir => {
    const p = byMark(dir)
    if (p) {
      if (p.path !== dir && (!p.path || folderMark(p.path) !== p.mark)) p.path = dir
      return { status: 'known', project: p, root: dir }
    }
    const old = all.find(q => q.path === dir)
    if (old) return { status: old.mark && folderMark(dir) ? 'confirm' : 'known', project: old, root: dir }
  }
  const git = gitRoot(here)
  if (git) return check(git) ?? { status: 'unknown', root: git }
  for (let d = here; ; d = path.dirname(d)) {
    const hit = check(d)
    if (hit) return hit
    if (path.dirname(d) === d) return { status: 'unknown', root: here }
  }
}

// A project is lost when its recorded folder is gone, or is now a different folder.
export const isLost = p => !p.path || !fs.existsSync(p.path) || (!!p.mark && folderMark(p.path) !== p.mark)
