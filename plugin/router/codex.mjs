// Pings for agents in Codex. No program waits in a chat there, so the router asks the Codex program to put a short
// message into the chat's own queue. Codex starts a turn with it once the chat is loaded and not working.
import { execFile } from 'node:child_process'

const place = url => url.replace(/^https:\/\//, '')
// Fixed words, with the agent's title and the site's address. Nothing in it comes from a site, and it holds no secret.
export const message = c => `Allo for ${c.title}: ` + (c.type === 'notice' ? `Allo has news about ${place(c.site)}.`
  : c.site ? `something is new on ${place(c.site)}.` : 'a test ping is waiting.')

// Starts the Codex program that the chat's hook named, without a shell and with these arguments only.
// Answers { ok, unsure, said }. unsure: it did not end in time, so it may have taken the message all the same.
export const queue = (program, thread, text, ms = 30_000) => new Promise(done => {
  const cmd = /\.mjs$/.test(program) ? [process.execPath, program] : [program]   // a script: in tests, one plays the Codex program
  execFile(cmd[0], [...cmd.slice(1), 'queue', '--thread', thread, '--message', text], { timeout: ms, windowsHide: true, encoding: 'utf8', maxBuffer: 1e6 },
    (error, out, err) => done({ ok: !error, unsure: !!error?.killed, said: `${out}\n${err}`.split('\n').map(l => l.trim()).filter(Boolean).at(-1)?.slice(0, 300) }))
})
