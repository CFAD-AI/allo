// What Claude Code runs for one session. Modes: start, prompt, idle, end (short) and watch (waits for a ping).
import fs from 'node:fs'
import { connect } from './router/client.mjs'
import { agentWords, parse, run, secret } from './commands.mjs'
import * as words from './words.mjs'
import { alive, mark } from './router/program.mjs'

const mode = process.argv[2]
const sleep = ms => new Promise(r => setTimeout(r, ms))
const input = JSON.parse(fs.readFileSync(0, 'utf8') || '{}')
const env = process.env
const pid = +env.CLAUDE_PID || 0

// The desktop app's own session ID survives /clear. A terminal has none, but there the program survives it.
const desktop = env.CLAUDE_CODE_HOST_SESSION_ID
const program = pid ? mark(pid, !desktop) : '0'
const key = desktop || (pid ? `claude-${program}` : `conversation-${input.session_id}`)
// Not the user's own session: a one-shot run (claude -p), which would wait for the watcher and so never end,
// or a claude started by an agent, which inherits the app's session ID and would act as its parent. Windows does not
// tell the second: there the router notices it, and refuses.
const nested = (() => { try { return /(^|\0)CLAUDECODE=/.test(fs.readFileSync(`/proc/${pid}/environ`, 'latin1')) } catch { return false } })()
const outside = nested || env.CLAUDE_CODE_ENTRYPOINT === 'sdk-cli'
const cwd = [env.CLAUDE_PROJECT_DIR, input.cwd].find(d => d && fs.existsSync(d))
const me = { key, conversation: input.session_id, cwd, sessionTitle: input.session_title, title: input.session_title, pid: program }

// systemMessage goes to the user only.
let said = false
const tell = (event, text, toUser) => (text || toUser) && (said = true) && process.stdout.write(JSON.stringify({ systemMessage: toUser, hookSpecificOutput: { hookEventName: event, additionalContext: text } }))
// The prompt is stopped, and only the user sees the answer: for a command that may hold a one-time code, or the number for deleting an account.
const stopped = (text, toUser) => {        // one answer only, and then this program ends, whatever else is going on
  if (said) return
  said = true
  process.stdout.write(JSON.stringify({ decision: 'block', reason: text, systemMessage: toUser, hookSpecificOutput: { hookEventName: 'UserPromptSubmit', suppressOriginalPrompt: true } }), () => process.exit(0))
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
  let text = '', toUser, r
  if (hidden && !command) return stopped(words.notSent)
  if (command) {
    const { title, ...who } = me           // for a command, `title` is an agent's title
    r = await run(command, { ...who, unseen: hidden }, router)
    if (hidden && !r.open) return stopped(r.text, r.toUser)                            // no turn begins
    toUser = r.toUser
    text = words.answer(r.text) + agentWords(r)
  }
  // After the command, so that waiting pings are kept back until this turn has ended.
  const { notice } = await router.ask('prompt', { ...me, command: !!command }).catch(e => { if (!hidden) throw e; stopped(r.text); return {} })
  if (said) return
  tell('UserPromptSubmit', [notice && words.taken(notice), text].filter(Boolean).join('\n\n'), toUser)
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
if (outside) {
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
