// Developer command: sends test pings. node tools/test-ping.mjs <agent title or ID> [how many]
import { connect } from '../plugin/router/client.mjs'
const [who, n = '1'] = process.argv.slice(2)
if (!who || !/^\d{1,4}$/.test(n)) { console.error('usage: node tools/test-ping.mjs <agent title or ID> [how many]'); process.exit(1) }
const c = await connect()
const { agents = [] } = who.startsWith('aid_') ? {} : await c.ask('list', { cwd: process.cwd() })
const agent = who.startsWith('aid_') ? who : agents.find(a => a.title === who)?.id
let r = { ok: false, message: `This project has no agent "${who}".` }
for (let i = 0; agent && i < +n; i++) r = await c.ask('event', { agent })
console.log(r.ok ? `Sent ${n} at ${new Date().toISOString().slice(11, 23)} UTC.` : r.message)
c.close()
process.exitCode = r.ok ? 0 : 1
