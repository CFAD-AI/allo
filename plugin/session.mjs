// What Claude Code or Codex runs for one session. Modes: start, prompt, idle, end (short) and, in Claude Code only,
// watch (waits for a ping). Codex's hooks file adds the word "codex".
import fs from 'node:fs'
import path from 'node:path'
import { connect } from './router/client.mjs'
import { agentWords, fromCodex, parse, run, secret } from './commands.mjs'
import * as words from './words.mjs'
import { host, named } from './host.mjs'
import { alive, mark } from './router/program.mjs'

const mode = process.argv[2]
const sleep = ms => new Promise(r => setTimeout(r, ms))
const input = JSON.parse(fs.readFileSync(0, 'utf8') || '{}')
const env = process.env
const pid = host.codex ? 0 : +env.CLAUDE_PID || 0

// Codex: one program runs all chats, in the ChatGPT desktop app too. It shows only that the chats still run, and it is
// the program that can reach a chat's queue. The app says where it is; otherwise it is the nearest program above this
// one that is named codex, which only Linux tells so far.
function codexProgram() {
  if (env.ALLO_CODEX) return { pid: +env.ALLO_CODEX_PID || 0, file: env.ALLO_CODEX }    // for tests: a script that plays the Codex program
  let pid = 0, file = env.CODEX_APP_RUNTIME_CLI_PATH
  if (process.platform === 'linux') for (let p = process.ppid, i = 0; p > 1 && i < 8; i++) {
    try {
      const exe = fs.readlinkSync(`/proc/${p}/exe`)
      if (/^codex/i.test(path.basename(exe))) { pid = p; file ||= exe; break }
      p = +fs.readFileSync(`/proc/${p}/stat`, 'utf8').replace(/^.*\) /s, '').split(' ')[1]
    } catch { break }
  }
  return { pid, file: file && fs.existsSync(file) ? file : 'codex' }
}
const codex = host.codex ? codexProgram() : null

// The desktop app's own session ID survives /clear. A terminal has none, but there the program survives it.
// In Codex a session is a chat, known by its ID: it stays when the chat is opened again, and a new chat has a new one.
const desktop = !host.codex && env.CLAUDE_CODE_HOST_SESSION_ID
const program = codex ? (codex.pid ? mark(codex.pid, true) : '0') : pid ? mark(pid, !desktop) : '0'
const key = codex ? `codex-${input.session_id}` : desktop || (pid ? `claude-${program}` : `conversation-${input.session_id}`)
// Not the user's own session: a one-shot run (claude -p), which would wait for the watcher and so never end,
// or a claude started by an agent, which inherits the app's session ID and would act as its parent. Windows does not
// tell the second: there the router notices it, and refuses.
const nested = !codex && (() => { try { return /(^|\0)CLAUDECODE=/.test(fs.readFileSync(`/proc/${pid}/environ`, 'latin1')) } catch { return false } })()
// The ChatGPT app opens chats of its own, for suggestions and to guess the user's next message, and runs the hooks in
// them. They have no transcript file. Such a chat gets no answer at all, whatever its prompt says.
const helper = !!codex && !(input.session_id && input.transcript_path)
// A sub-agent in Codex reports with the ID of the chat that started it, and with its own as agent_id. It is not that chat.
const outside = nested || (codex ? !!(input.agent_id || input.agent_type) : env.CLAUDE_CODE_ENTRYPOINT === 'sdk-cli')
const cwd = [env.CLAUDE_PROJECT_DIR, input.cwd].find(d => d && fs.existsSync(d))
const me = { key, conversation: input.session_id, cwd, sessionTitle: input.session_title, title: input.session_title, pid: program, ...(codex && { codex: codex.file }) }
// In Codex a command can also begin with "$": so the app writes a skill that was picked from its list, and the terminal
// takes no other form. "$allo start" with a space is understood too.
if (codex && typeof input.prompt === 'string') input.prompt = fromCodex(input.prompt)

// systemMessage goes to the user only.
let said = false
const tell = (event, text, toUser) => (text || toUser) && (said = true) && process.stdout.write(JSON.stringify({ systemMessage: named(toUser), hookSpecificOutput: { hookEventName: event, additionalContext: named(text) } }))
// The prompt is stopped, and only the user sees the answer: for a command that may hold a one-time code, or the number for deleting an account.
const stopped = (text, toUser) => {        // one answer only, and then this program ends, whatever else is going on
  if (said) return
  said = true; text = named(text); toUser = named(toUser)
  // Codex shows the user nothing but the reason, so what is for them alone goes into it. Codex passes a prompt on if
  // the answer has a field that it does not know, or no reason: so only these two, and never an empty one.
  process.stdout.write(JSON.stringify(codex ? { decision: 'block', reason: [text, toUser].filter(Boolean).join('\n') || 'Allo has stopped this prompt.' }
    : { decision: 'block', reason: text, systemMessage: toUser, hookSpecificOutput: { hookEventName: 'UserPromptSubmit', suppressOriginalPrompt: true } }), () => process.exit(0))
}
const hidden = input.hook_event_name === 'UserPromptSubmit' && secret(input.prompt)
if (hidden && mode === 'prompt') {         // it is stopped in any case: Claude Code passes a prompt on if this program fails or takes a minute
  process.on('uncaughtException', e => said ? process.exit(0) : stopped(`Allo could not do that. ${e.message}`))
  setTimeout(stopped, +env.ALLO_PATIENCE || 45_000, words.slow).unref()   // the variable is for tests
}

// After /clear or a restart the session has a new program, and on Windows the old one can take seconds to end. The
// router refuses the new one until then. This program waits for that, but ends well before Claude Code would end it.
const late = seconds => performance.now() > seconds * 1000     // since this program has started

async function start(router) {
  let r
  while ((r = await router.ask('start', { ...me, source: input.source })).code === 'nested' && !late(10)) await sleep(300)
  if (!r.ok) return
  const fresh = ['startup', 'clear'].includes(input.source)
  if (r.agent) return tell('SessionStart', words.intro(r.agent) + (r.back ? `\n${words.back(r.agent)}` : ''))
  if (r.busy) return tell('SessionStart', words.lost(r.busy))
  if (r.confirm) return fresh && tell('SessionStart', words.askConfirm)
  if (fresh && r.agents.length) tell('SessionStart', words.reminder(r.agents))
}
async function prompt(router) {
  const command = parse(input.prompt)
  let text = '', toUser, r, up = {}
  if (hidden && !command) return stopped(words.notSent)
  // Codex reports a chat's start only with its first message, and not at all for a chat that was loaded while the
  // hooks were not trusted. So a chat is taken up here too, and gets its agent back if that is free.
  if (codex) up = await router.ask('start', { ...me, source: 'prompt' })
  if (command) {
    const { title, ...who } = me           // for a command, `title` is an agent's title
    r = await run(command, { ...who, unseen: hidden }, router)
    if (hidden && !r.open) return stopped(r.text, r.toUser)                            // no turn begins
    toUser = r.toUser
    text = words.answer(r.text) + agentWords(r)
  }
  // After the command, so that waiting pings are kept back until this turn has ended.
  // A ping reaches a chat in Codex as a short message that the router has put into its queue. Is this prompt that message?
  const queued = codex && /^\s*Allo for /.test(input.prompt ?? '') ? input.prompt.trim() : undefined
  const { notice, ping } = await router.ask('prompt', { ...me, command: !!command, queued }).catch(e => { if (!hidden) throw e; stopped(r.text); return {} })
  if (said) return
  const mine = up.back && !r?.agent ? `${words.intro(up.agent)}\n${words.back(up.agent)}` : up.busy ? words.lost(up.busy) : ''
  tell('UserPromptSubmit', [notice && words.taken(notice), mine, ping && words.arrived(queued, ping), text].filter(Boolean).join('\n\n'), codex ? undefined : toUser)
}

async function watch() {
  const say = text => { fs.writeSync(2, text); process.exit(2) }   // code 2 wakes the session
  let router, going = false
  setInterval(async () => {                // a crashed Claude Code tells nobody, and does not stop this program
    if (alive(program) || going) return
    going = true
    setTimeout(() => process.exit(0), 2000)
    try { await router.ask('end', { key, pid: program }) } catch { /* the lock runs out by itself */ }
    process.exit(0)
  }, 1000)
  // At a prompt or a start, the short program reports first; then this one can see which agent it is.
  if (input.hook_event_name !== 'Stop') await sleep(700)
  for (let first = true; ; first = false) {
    try { router = await connect() } catch { await sleep(30_000); continue }
    const closed = new Promise(r => { router.onClose = r })
    router.onEvent = async m => {
      if (going) return
      if (m.type === 'replaced') process.exit(0)
      let ok = true
      try { ok = (await router.ask('ack')).ok } catch { /* the router stopped just now: twice is better than never */ }
      if (ok) say(words[m.type](m))
    }
    try {
      if (first && input.hook_event_name === 'Stop') await router.ask('turnEnd', { key, pid: program })
      if (input.hook_event_name === 'SessionStart')         // until `start` has reported this program
        while (!(await router.ask('renew', { key, pid: program })).known && !late(12)) await sleep(500)
      const w = await router.ask('watch', { key, pid: program, spare: first && !!hidden })
      if (!w.held && !w.due) process.exit(0)          // this session is no agent, or has a watcher: nothing to wait for
      const timer = setInterval(async () => {
        try { if (!(await router.ask('renew', { key })).held) await sleep(1000).then(() => process.exit(0)) } catch { /* closed */ }
      }, 30_000)
      await closed
      clearInterval(timer)
    } catch { /* the router stopped: connect again, which starts a new one */ }
    await sleep(200)
  }
}

const failed = text => hidden ? stopped(text) : tell('UserPromptSubmit', words.answer(text))
if (helper) { /* not the user's chat */ } else if (outside) {
  if (mode === 'prompt' && (hidden || parse(input.prompt))) failed(words.nested)
} else if (mode === 'watch') await watch()  // if a prompt is stopped, no turn begins, and the watcher that is there goes on
else {
  let router
  try {
    if (!import.meta.dirname) throw new Error(`It needs Node.js 20.11 or newer, and this PC runs ${process.versions.node}.`)
    router = await connect({ timeout: mode === 'start' || hidden || parse(input.prompt) ? 5000 : 1500 })
    if (mode === 'start') await start(router)
    else if (mode === 'prompt') await prompt(router)
    else if (mode === 'idle') await router.ask('turnEnd', { key, pid: program })
    else if (mode === 'end') await router.ask('end', { key, pid: program })
  } catch (e) {                            // never in the way of ordinary work: only a command gets a message
    if (mode === 'prompt' && (hidden || parse(input.prompt))) failed(`Allo could not do that. ${e.message}`)
  }
  router?.close()
  if (mode !== 'watch') setTimeout(() => process.exit(0), 1000).unref()     // a router that hangs must not keep the user waiting
}
