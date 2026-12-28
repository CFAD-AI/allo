// The router's rules for agents whose session is a chat in Codex. No programs, and a clock that the test moves.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { CHAT_WAIT_MS, Core, LEASE_MS, LOST_MS, RETRY_MOST_MS, RETRY_MS } from '../plugin/router/core.mjs'

const base = process.platform === 'win32' ? os.tmpdir() : path.join(os.homedir(), '.cache'); fs.mkdirSync(base, { recursive: true })
function setup(t) {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(base, 'allo-test-')))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 9 }))
  let now = 1000, saved
  const dead = new Set(), alive = pid => !dead.has(pid)
  const core = new Core({ alive, mono: () => now, wall: () => 1.7e12 + now, save: () => { saved = JSON.stringify(core.state) } })
  return { dir, core, dead, sleep: ms => { now += ms }, again: () => new Core({ alive, state: JSON.parse(saved), mono: () => now, wall: () => 1.7e12 + now }) }
}
// A chat in Codex: its key, and what its hook reports with everything. A session of Claude Code has no "codex".
const chat = (cwd, pid = 'codex-program') => { const id = randomUUID(); return { key: `codex-${id}`, conversation: id, cwd, pid, codex: '/opt/codex' } }
const claude = (key, cwd) => ({ key, conversation: `${key}-c1`, cwd, pid: key })
const TEXT = 'Allo for coder: a test ping is waiting.'
// What the router does with the answer of chats(): it notes the message, and the Codex program takes it.
const queue = (core, text = TEXT) => { const all = core.chats(); for (const c of all) core.queued(c.key, c.id, text); return all }

test('a chat keeps its agent however long it is silent; a session of Claude Code loses it', t => {
  const { core, dir, sleep } = setup(t), c = chat(dir), s = claude('s1', dir)
  core.create({ ...c, title: 'coder' }); core.create({ ...s, title: 'reviewer' })
  sleep(LEASE_MS * 50)
  const { agents } = core.list({ cwd: dir })
  assert.equal(agents.find(a => a.title === 'coder').held.session, c.key); assert.equal(agents.find(a => a.title === 'coder').held.codex, true)
  assert.equal(agents.find(a => a.title === 'reviewer').held, null)
})
test('a ping goes into the queue of the chat, one at a time, and counts when it arrives', t => {
  const { core, dir } = setup(t), c = chat(dir), { id } = core.create({ ...c, title: 'coder' }).agent
  assert.deepEqual(core.chats(), [])
  core.event({ agent: id })
  const [q] = queue(core)
  assert.deepEqual(q, { key: c.key, thread: c.conversation, program: '/opt/codex', id, title: 'coder', type: 'ping', site: null })
  core.event({ agent: id }); assert.deepEqual(core.chats(), [], 'no second message before the first has arrived')
  assert.equal(core.due(c.key).type, 'ping', 'still waiting')
  assert.equal(core.prompt({ ...c, queued: 'Allo for coder: something else.' }).ping, null, 'another text is not the message')
  const { ping } = core.prompt({ ...c, queued: TEXT })
  assert.equal(ping.type, 'ping'); assert.equal(ping.count, 2); assert.equal(ping.items, undefined)
  assert.equal(core.list({ cwd: dir }).agents[0].waiting, 0)
  assert.equal(core.prompt({ ...c, queued: TEXT }).ping, null, 'the same text again is not a ping')
  core.turnEnd(c); assert.deepEqual(core.chats(), [])
})
test('while the chat works the ping waits for the end of the turn, but not longer than ten minutes', t => {
  const { core, dir, sleep } = setup(t), c = chat(dir), { id } = core.create({ ...c, title: 'coder' }).agent
  core.prompt(c); core.event({ agent: id })
  sleep(CHAT_WAIT_MS - 1000); assert.deepEqual(core.chats(), [])
  core.turnEnd(c); assert.equal(core.chats().length, 1)
  core.prompt(c); assert.deepEqual(core.chats(), [])
  sleep(CHAT_WAIT_MS); assert.equal(core.chats().length, 1, 'Codex has no report for a turn that failed')
})
test('not more often than is allowed within an hour', t => {
  const { core, dir, sleep } = setup(t), c = chat(dir), { id } = core.create({ ...c, title: 'coder' }).agent
  for (let i = 0; i < 10; i++) { core.event({ agent: id }); assert.equal(queue(core).length, 1); assert.equal(core.prompt({ ...c, queued: TEXT }).ping.count, 1); core.turnEnd(c); sleep(1000) }
  core.event({ agent: id }); assert.deepEqual(core.chats(), [])
  sleep(3_600_000); assert.equal(core.chats().length, 1)
})
test('a chat that has ended stays the agent\'s chat: its ping is queued, and arrives when the chat is loaded again', t => {
  const { core, dir, again } = setup(t), c = chat(dir), { id } = core.create({ ...c, title: 'coder' }).agent
  core.end(c)
  assert.equal(core.list({ cwd: dir }).agents[0].held, null); assert.ok(core.list({ cwd: dir }).agents[0].chat)
  core.event({ agent: id }); assert.equal(queue(core).length, 1)
  const later = again()                                // the router was started again meanwhile
  const r = later.start({ ...c, source: 'resume' }); assert.equal(r.back, true); assert.equal(r.agent.id, id)
  assert.equal(later.prompt({ ...c, queued: TEXT }).ping.count, 1)
})
test('/allo:stop, another session, or deleting the agent: no more messages for the chat', t => {
  const { core, dir } = setup(t), c = chat(dir), s = claude('s1', dir), { id } = core.create({ ...c, title: 'coder' }).agent
  core.event({ agent: id })
  core.release(c); assert.deepEqual(core.chats(), []); assert.equal(core.list({ cwd: dir }).agents[0].chat, null)
  core.take({ ...c, title: 'coder' }); assert.equal(queue(core).length, 1)
  // taken over while the message is on its way: it goes to the new session, and the chat learns that it is not the agent
  const from = core.take({ ...s, title: 'coder', takeover: true }).from; assert.equal(from.codex, true)
  assert.equal(core.due(s.key).type, 'ping'); assert.deepEqual(core.chats(), [])
  const r = core.prompt({ ...c, queued: TEXT }); assert.deepEqual(r.ping, { type: 'moved', title: 'coder' }); assert.equal(r.notice.title, 'coder')
  assert.equal(core.due(s.key).type, 'ping', 'nothing was counted as delivered')
  // back in a chat, which then ends, and the agent is deleted
  core.release(s); const d = chat(dir); core.take({ ...d, title: 'coder' }); core.end(d); assert.equal(core.chats().length, 1)
  core.remove({ cwd: dir, title: 'coder' }); assert.deepEqual(core.chats(), [])
})
test('a message that does not arrive although a later turn has ended is taken as lost, and sent again', t => {
  const { core, dir, sleep } = setup(t), c = chat(dir), { id } = core.create({ ...c, title: 'coder' }).agent
  core.event({ agent: id }); queue(core)
  sleep(5 * 3_600_000); assert.deepEqual(core.chats(), [], 'a chat that is not loaded: the message just waits')
  core.prompt(c); sleep(LOST_MS * 5); assert.deepEqual(core.chats(), [], 'it may come right after this turn')
  core.turnEnd(c); sleep(LOST_MS - 1000); assert.deepEqual(core.chats(), [])
  sleep(1000); assert.deepEqual(core.chats(), [], 'not at once: the next try comes later each time')
  assert.ok(core.status({ ...c }).agent.chat.lost)
  sleep(RETRY_MS); assert.equal(queue(core).length, 1)
  assert.equal(core.prompt({ ...c, queued: TEXT }).ping.count, 1); assert.equal(core.status({ ...c }).agent.chat.lost, null)
})
test('the Codex program does not take the message: tried again later each time, up to every ten minutes, and nothing is lost', t => {
  const { core, dir, sleep } = setup(t), c = chat(dir), { id } = core.create({ ...c, title: 'coder' }).agent
  core.event({ agent: id })
  let wait = RETRY_MS, since
  for (let i = 0; i < 8; i++) {
    assert.equal(queue(core).length, 1, `try ${i}`); core.unqueued(c.key)
    since ??= core.status({ ...c }).agent.chat.failed
    assert.equal(core.status({ ...c }).agent.chat.failed, since, 'since the first failure')
    sleep(wait - 1000); assert.deepEqual(core.chats(), [], `try ${i}`); sleep(1000)
    wait = Math.min(wait * 2, RETRY_MOST_MS)
  }
  assert.equal(wait, RETRY_MOST_MS)
  queue(core); assert.equal(core.prompt({ ...c, queued: TEXT }).ping.count, 1); assert.equal(core.status({ ...c }).agent.chat.failed, null)
})
test('the Codex program has ended without a word: its chats count as ended', t => {
  const { core, dir, dead } = setup(t), c = chat(dir, 'codex-1'), d = chat(dir, 'codex-1')
  core.create({ ...c, title: 'coder' }); core.create({ ...d, title: 'tester' })
  dead.add('codex-1')
  assert.deepEqual(core.list({ cwd: dir }).agents.map(a => a.held), [null, null])
  // the app is opened again: another program, the same chat
  assert.equal(core.start({ ...c, pid: 'codex-2', source: 'resume' }).back, true)
  assert.equal(core.nested({ key: c.key, pid: 'codex-3' }), false, 'a chat is not bound to one program')
})
test('a chat that was an agent, and from which nothing was reported since: its hooks do not run', t => {
  const { core, dir } = setup(t), c = chat(dir), s = claude('s1', dir), d = chat(dir)
  core.create({ ...c, title: 'coder' })
  assert.equal(core.unheard(c.key), false); assert.equal(core.unheard(d.key), false)
  core.end(c); assert.equal(core.unheard(c.key), true)
  core.start({ ...c, source: 'resume' }); assert.equal(core.unheard(c.key), false)
  core.end(c); core.take({ ...s, title: 'coder' }); assert.equal(core.unheard(c.key), false, 'another session has it: this chat is simply not the agent')
  const o = claude('s2', dir); core.create({ ...o, title: 'reviewer' }); core.end(o); assert.equal(core.unheard(o.key), false, 'only in Codex')
})
test('nothing but a chat ID of Codex goes onto the command line', t => {
  const { core, dir } = setup(t), c = { ...chat(dir), conversation: '--resume' }, { id } = core.create({ ...c, title: 'coder' }).agent
  core.event({ agent: id }); assert.deepEqual(core.chats(), [])
})
test('a notice goes first, and names its site', t => {
  const { core, dir } = setup(t), c = chat(dir), { id } = core.create({ ...c, title: 'coder' }).agent
  core.state.agents[id].sites = { 'https://a.example': { on: true, account: 'x', wait: [{ id: 'i1', at: 5 }], more: 0, woken: [], last: null } }
  core.state.agents[id].notices = [{ site: 'https://a.example', kind: 'refused' }]
  assert.deepEqual(core.chats().map(q => [q.type, q.site]), [['notice', 'https://a.example']])
  queue(core); assert.equal(core.prompt({ ...c, queued: TEXT }).ping.kind, 'refused'); core.turnEnd(c)
  assert.deepEqual(core.chats().map(q => [q.type, q.site]), [['ping', 'https://a.example']])
  queue(core); const { ping } = core.prompt({ ...c, queued: TEXT }); assert.equal(ping.site, 'https://a.example'); assert.equal(ping.count, 1)
  core.turnEnd(c); assert.deepEqual(core.chats(), [])
})
