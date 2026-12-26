import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync, spawnSync } from 'node:child_process'
import { Core, LEASE_MS } from '../plugin/router/core.mjs'

// On the real disk, not in /tmp, because recognising folders depends on the disk.
const base = process.platform === 'win32' ? os.tmpdir() : path.join(os.homedir(), '.cache'); fs.mkdirSync(base, { recursive: true })
function setup(t) {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(base, 'allo-test-')))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 9 }))
  const mk = n => { const d = path.join(dir, n); fs.mkdirSync(d, { recursive: true }); return d }
  let now = 1000, saved
  const dead = new Set(), alive = pid => !dead.has(pid)
  const core = new Core({ alive, mono: () => now, wall: () => 1.7e12 + now, save: () => { saved = JSON.stringify(core.state) } })
  return { dir, mk, core, dead, sleep: ms => { now += ms }, again: () => new Core({ alive, state: JSON.parse(saved), mono: () => now, wall: () => 1.7e12 + now }) }
}
const code = c => e => { assert.equal(e.code, c, e.stack); return true }
const S = (key, cwd, title, more) => ({ key, conversation: key + '-c1', cwd, title, ...more })
const git = (cwd, ...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd, stdio: 'pipe' })

test('two projects each have their own reviewer', t => {
  const { core, mk } = setup(t), a = mk('a'), b = mk('b')
  const x = core.create(S('s1', a, 'reviewer')).agent, y = core.create(S('s2', b, 'reviewer')).agent
  assert.notEqual(x.id, y.id)
  assert.match(x.id, /^aid_[a-z2-7]{26}$/)
  assert.deepEqual(core.list({ cwd: a }).agents.map(v => v.id), [x.id])
  assert.throws(() => core.create(S('s3', a, 'reviewer')), code('title-used'))
})
test('bad and unknown titles are refused', t => {
  const { core, mk } = setup(t), a = mk('a')
  for (const bad of ['', 'Reviewer', 'a b', 'x'.repeat(41), '../x', 'é', undefined, '$(id)'])
    assert.throws(() => core.create(S('s1', a, bad)), code('bad-title'))
  assert.throws(() => core.take(S('s1', a, 'nobody')), code('no-agent'))
  assert.equal(core.list({ cwd: a }).agents.length, 0)
})
test('a held agent is refused, and the holder is described', t => {
  const { core, mk } = setup(t), a = mk('a')
  core.create(S('s1', a, 'reviewer', { sessionTitle: 'Session A' }))
  assert.throws(() => core.take(S('s2', a, 'reviewer')), e => {
    assert.equal(e.code, 'held'); assert.equal(e.info.by.title, 'Session A'); assert.equal(e.info.by.folder, a); return true
  })
  assert.equal(core.take(S('s1', a, 'reviewer')).already, true)
})
test('takeover: refused while working, works when idle, and the old session is told once', t => {
  const { core, mk } = setup(t), a = mk('a')
  const { id } = core.create(S('s1', a, 'reviewer')).agent
  core.prompt({ key: 's1', conversation: 's1-c1' })
  assert.throws(() => core.take(S('s2', a, 'reviewer', { takeover: true })), code('working'))
  core.turnEnd({ key: 's1' })
  core.take(S('s2', a, 'reviewer', { takeover: true }))
  core.event({ agent: id })
  assert.equal(core.due('s1').type, 'taken')
  assert.equal(core.due('s2').type, 'ping')
  assert.equal(core.prompt({ key: 's1', conversation: 's1-c1' }).notice.title, 'reviewer')
  assert.equal(core.due('s1'), null)
  core.end({ key: 's2' })
  assert.equal(core.start({ key: 's1', conversation: 's1-c1', cwd: a }).agent, null, 'does not take it back by itself')
})
test('one agent per session until /clear, also after Undo clear', t => {
  const { core, mk } = setup(t), a = mk('a')
  core.create(S('s1', a, 'builder')); core.release({ key: 's1' })
  assert.throws(() => core.create(S('s1', a, 'reviewer')), code('one-agent'))
  core.create(S('s2', a, 'reviewer')); core.release({ key: 's2' })
  assert.throws(() => core.take(S('s1', a, 'reviewer')), code('one-agent'))
  core.take(S('s1', a, 'builder'))
  // /clear in the desktop app: the session ends, and starts again with a new conversation
  core.end({ key: 's1' })
  assert.equal(core.start({ key: 's1', conversation: 's1-c2', cwd: a }).agent.title, 'builder')
  core.prompt({ key: 's1', conversation: 's1-c2', command: true })
  assert.equal(core.take(S('s1', a, 'reviewer', { conversation: 's1-c2' })).agent.title, 'reviewer')
  assert.equal(core.list({ cwd: a }).agents.find(x => x.title === 'builder').held, null, 'the first agent is free')
  assert.throws(() => core.take(S('s1', a, 'reviewer', { conversation: 's1-c1' })), code('one-agent'))
})
test('after /clear, working on as the same agent ties the session to it', t => {
  const { core, mk } = setup(t), a = mk('a')
  core.create(S('s2', a, 'reviewer')); core.release({ key: 's2' })
  core.create(S('s1', a, 'builder')); core.end({ key: 's1' })
  core.start({ key: 's1', conversation: 'new', cwd: a })
  core.prompt({ key: 's1', conversation: 'new' })
  assert.throws(() => core.take(S('s1', a, 'reviewer', { conversation: 'new' })), code('one-agent'))
})
test('/allo:stop frees the agent for good; pings wait for the next session', t => {
  const { core, mk } = setup(t), a = mk('a')
  const { id } = core.create(S('s1', a, 'reviewer')).agent
  assert.equal(core.release({ key: 's1' }).agent.title, 'reviewer')
  for (let i = 0; i < 20; i++) core.event({ agent: id })
  assert.equal(core.due('s1'), null)
  assert.equal(core.start({ key: 's1', conversation: 's1-c1', cwd: a }).agent, null)
  core.take(S('s2', a, 'reviewer'))
  assert.equal(core.due('s2').count, 20)
})
test('pings are kept back while working, and none is lost while one is delivered', t => {
  const { core, mk } = setup(t), a = mk('a')
  const { id } = core.create(S('s1', a, 'reviewer')).agent
  core.prompt({ key: 's1', conversation: 's1-c1' })
  core.event({ agent: id, at: 5 }); core.event({ agent: id, at: 3 })
  assert.equal(core.due('s1'), null)
  core.turnEnd({ key: 's1' })
  const p = core.due('s1')
  assert.deepEqual([p.count, p.latest], [2, 5])
  core.event({ agent: id, at: 9 })
  core.delivered('s1', p)
  assert.equal(core.due('s1').count, 1)
})
test('each session gets only its own pings', t => {
  const { core, mk } = setup(t), a = mk('a')
  const r = core.create(S('s1', a, 'reviewer')).agent
  core.create(S('s2', a, 'builder'))
  core.event({ agent: r.id })
  assert.equal(core.due('s2'), null); assert.equal(core.due('s1').id, r.id)
  assert.throws(() => core.event({ agent: 'aid_nobody' }), code('no-agent'))
})
test('a silent session loses its agent after 2 minutes, not before; renewing keeps it', t => {
  const { core, mk, sleep } = setup(t), a = mk('a')
  core.create(S('s1', a, 'reviewer'))
  sleep(LEASE_MS - 1); assert.throws(() => core.take(S('s2', a, 'reviewer')), code('held'))
  core.renew({ key: 's1' })
  sleep(LEASE_MS - 1); assert.throws(() => core.take(S('s2', a, 'reviewer')), code('held'))
  sleep(1); core.take(S('s2', a, 'reviewer'))
  assert.equal(core.renew({ key: 's1' }).held, false)
})
test('a session whose program is gone loses its agent at once, also after a restart, and can take it back', t => {
  const { core, mk, again, dead } = setup(t), a = mk('a')
  core.create(S('s1', a, 'reviewer', { pid: 'p1' })); dead.add('p1')
  const c = again(); assert.equal(c.list({ cwd: a }).agents[0].held, null)
  assert.equal(c.start({ key: 's1', conversation: 's1-c1', cwd: a, pid: 'p2' }).agent.title, 'reviewer')
  assert.throws(() => c.take(S('s2', a, 'reviewer', { pid: 'p3' })), code('held'))
})
test('a program inside a session is told apart from its parent, until the parent ends', t => {
  const { core, mk, dead } = setup(t), a = mk('a'), inner = { key: 's1', pid: 'p2' }
  assert.equal(core.nested(inner), false)
  core.create(S('s1', a, 'reviewer', { pid: 'p1' }))
  assert.equal(core.nested(inner), true); assert.equal(core.nested({ key: 's1', pid: 'p1' }), false); assert.equal(core.nested({ key: 's1' }), false)
  core.end(inner); assert.equal(core.list({ cwd: a }).agents[0].held.session, 's1')
  dead.add('p1'); assert.equal(core.nested(inner), false)
  dead.clear(); core.start({ key: 's1', conversation: 's1-c1', cwd: a, pid: 'p1' }); assert.equal(core.nested(inner), true)
  core.end({ key: 's1', pid: 'p1' }); assert.equal(core.nested(inner), false)
})
test('a restart keeps agents, holders and waiting pings', t => {
  const { core, mk, again, sleep } = setup(t), a = mk('a')
  const { id } = core.create(S('s1', a, 'reviewer')).agent
  core.event({ agent: id }); core.event({ agent: id })
  sleep(LEASE_MS * 5)
  const c = again()
  assert.equal(c.due('s1').count, 2)
  assert.throws(() => c.take(S('s2', a, 'reviewer')), code('held'))
})
test('reopening a session: takes its agent back if free, says so if not', t => {
  const { core, mk } = setup(t), a = mk('a')
  core.create(S('s1', a, 'reviewer')); core.end({ key: 's1' })
  assert.equal(core.start({ key: 's1', conversation: 's1-c1', cwd: a }).agent.title, 'reviewer')
  core.end({ key: 's1' }); core.take(S('s2', a, 'reviewer', { sessionTitle: 'Other' }))
  const r = core.start({ key: 's1', conversation: 's1-c1', cwd: a })
  assert.equal(r.agent, null); assert.equal(r.busy.by.title, 'Other')
})
test('rename keeps the ID and pings; delete frees the title; restore brings it back', t => {
  const { core, mk } = setup(t), a = mk('a')
  const { id } = core.create(S('s1', a, 'reviewer')).agent
  core.event({ agent: id })
  assert.deepEqual([core.rename({ cwd: a, title: 'reviewer', to: 'checker' }).agent].map(x => [x.id, x.waiting])[0], [id, 1])
  assert.throws(() => core.remove({ cwd: a, title: 'checker' }), code('held'))
  core.release({ key: 's1' }); core.remove({ cwd: a, title: 'checker' })
  assert.equal(core.list({ cwd: a }).agents.length, 0)
  assert.throws(() => core.event({ agent: id }), code('no-agent'))
  const n = core.create(S('s2', a, 'checker')).agent
  assert.notEqual(n.id, id)
  assert.throws(() => core.restore({ cwd: a, title: 'checker' }), code('title-used'))
  core.rename({ cwd: a, title: 'checker', to: 'other' })
  assert.equal(core.restore({ cwd: a, title: 'checker' }).agent.id, id)
  assert.throws(() => core.rename({ cwd: a, title: 'other', to: 'checker' }), code('title-used'))
})
const skip = spawnSync('git', ['--version']).error && 'git is not installed'
test('subfolders and git worktrees belong to the main folder; a submodule does not', { skip }, t => {
  const { core, mk, dir } = setup(t), a = mk('a')
  git(a, 'init', '-q'); git(a, 'commit', '-q', '--allow-empty', '-m', 'x')
  git(a, 'worktree', 'add', '-q', path.join(dir, 'tree')); mk('a/deep/er'); mk('tree/sub')
  const { id } = core.create(S('s1', path.join(a, 'deep'), 'reviewer')).agent
  for (const d of [a, path.join(a, 'deep/er'), path.join(dir, 'tree'), path.join(dir, 'tree/sub')])
    assert.equal(core.list({ cwd: d }).agents[0]?.id, id, d)
  const lib = mk('lib'); git(lib, 'init', '-q'); git(lib, 'commit', '-q', '--allow-empty', '-m', 'x')
  git(a, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', lib, 'lib')
  assert.equal(core.list({ cwd: path.join(a, 'lib') }).agents.length, 0)
})
test('a folder cannot pass itself off as a worktree of another project, nor lead to another computer', { skip }, t => {
  const { core, mk, dir } = setup(t), a = mk('a'); git(a, 'init', '-q'); git(a, 'commit', '-q', '--allow-empty', '-m', 'x'); git(a, 'worktree', 'add', '-q', path.join(dir, 'tree'))
  core.create(S('s1', a, 'reviewer')); const none = d => assert.equal(core.list({ cwd: d }).agents.length, 0, d)
  const copied = mk('copied'); fs.copyFileSync(path.join(dir, 'tree/.git'), path.join(copied, '.git')); none(copied)               // the main folder knows another one
  const own = mk('own'), meta = mk('own/meta'); fs.writeFileSync(path.join(own, '.git'), `gitdir: ${meta}\n`)
  fs.writeFileSync(path.join(meta, 'commondir'), path.join(a, '.git')); fs.writeFileSync(path.join(meta, 'gitdir'), path.join(own, '.git')); none(own)   // not in its list
  const far = mk('far'), seen = [], read = fs.readFileSync
  fs.writeFileSync(path.join(far, '.git'), 'gitdir: \\\\evil.example\\share\\x\n'); fs.readFileSync = (f, ...o) => { seen.push(String(f)); return read(f, ...o) }
  try { none(far) } finally { fs.readFileSync = read }
  assert.ok(!seen.some(f => f.includes('evil')))
})
test('without git, subfolders belong to the folder where the first agent was made', t => {
  const { core, mk, dir } = setup(t), a = mk('a'); mk('a/sub')
  const { id } = core.create(S('s1', a, 'reviewer')).agent
  assert.equal(core.list({ cwd: path.join(a, 'sub') }).agents[0].id, id)
  assert.equal(core.list({ cwd: dir }).agents.length, 0)
})
test('a renamed or moved project keeps its agents; a copy and a new folder do not get them', t => {
  const { core, mk, dir } = setup(t), a = mk('a'); mk('else')
  const { id } = core.create(S('s1', a, 'reviewer')).agent
  const b = path.join(dir, 'else/b'); fs.renameSync(a, b)
  assert.equal(core.list({ cwd: b }).agents[0].id, id)
  fs.cpSync(b, path.join(dir, 'copy'), { recursive: true })
  assert.equal(core.list({ cwd: path.join(dir, 'copy') }).agents.length, 0)
  fs.rmdirSync(b)
  for (let i = 0; i < 20; i++) assert.equal(core.list({ cwd: mk('new' + i) }).agents.length, 0)
})
test('the same path with another folder asks; yes keeps the agents, no starts empty', t => {
  for (const same of [true, false]) {
    const { core, mk } = setup(t), a = mk('a')
    const { id } = core.create(S('s1', a, 'reviewer')).agent
    core.release({ key: 's1' }); fs.rmdirSync(a); mk('filler'); mk('a')
    assert.throws(() => core.list({ cwd: a }), code('confirm-project'))
    assert.equal(core.start({ key: 's9', conversation: 'x', cwd: a }).confirm, true)
    core.confirmProject({ cwd: a, same })
    assert.deepEqual(core.list({ cwd: a }).agents.map(x => x.id), same ? [id] : [])
    assert.equal(core.lostProjects().projects.length, same ? 0 : 1)
  }
})
test('a lost project can be reconnected, but not onto one with agents, nor when it is not lost', t => {
  const { core, mk } = setup(t), a = mk('a'), b = mk('b'), c = mk('c')
  const { id } = core.create(S('s1', a, 'reviewer')).agent
  core.create(S('s2', c, 'builder'))
  const pid = core.state.agents[id].project
  assert.throws(() => core.reconnect({ cwd: b, project: pid }), code('no-project'))
  fs.rmdirSync(a)
  assert.deepEqual(core.lostProjects().projects.map(p => p.agents), [['reviewer']])
  assert.throws(() => core.reconnect({ cwd: c, project: pid }), code('has-agents'))
  assert.equal(core.reconnect({ cwd: b, project: pid }).agents[0].id, id)
  assert.equal(core.list({ cwd: b }).agents[0].id, id)
})
test('sessions that nobody has used for a month are forgotten while the router runs', t => {
  const { mk, core, sleep } = setup(t), d = mk('p'); core.create(S('a', d, 'one')); core.create(S('b', d, 'two')); core.release({ key: 'b' }); sleep(31 * 86_400_000); core.renew?.({ key: 'a' })
  core.list(S('c', d)); core.create(S('d', d, 'three')); assert.ok(!core.state.sessions.b); assert.ok(core.state.sessions.d)
})
