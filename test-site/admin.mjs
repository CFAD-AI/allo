// For the operator of the test site, while it runs. Without a command it shows what there is.
import fs from 'node:fs'
import path from 'node:path'
import { HOME } from './server.mjs'

const HELP = `node test-site/admin.mjs <command>
  list                     all accounts: ID, name, state, last use
  status                   the broker, and when its keys end
  item <who> <text>        put an item into an agent's inbox, which pings it
  suspend <who>            no pings and no requests, until: resume <who>
  delete <who>             delete an account for good
  code <account ID>        make a one-time code. It ends the agent's login and pings at once
  compare                  compare with the broker, after the broker was restored from a backup
<who> is an account ID, or a name that only one account has.`

const [command = 'help', who, ...rest] = process.argv.slice(2)
const read = n => fs.readFileSync(path.join(HOME, n), 'utf8')
const stop = text => { console.error(text); process.exit(1) }

async function ask(method, address, body) {
  let r
  try {
    r = await fetch(`http://localhost:${JSON.parse(read('settings.json')).port}/admin/${address}`, {
      method, headers: { authorization: `Bearer ${read('admin.key')}`, 'content-type': 'application/json' }, body: body && JSON.stringify(body) })
  } catch { stop('The test site does not answer. Start it with: node test-site/server.mjs') }
  const v = await r.json()
  return r.ok ? v : stop(v.error.message)
}
const list = async () => (await ask('GET', 'accounts')).accounts
const short = a => `${a.id}  ${a.name}  ${a.suspended ? 'suspended, ' : ''}${a.state}  unread: ${a.unread}  last used: ${a.last_used ?? 'never'}`
async function account() {
  const found = (await list()).filter(a => a.id === who || (a.name === who && command !== 'code'))
  if (found.length === 1) return found[0]
  stop(found.length ? `Several accounts have this name:\n${found.map(short).join('\n')}` : command === 'code' ? 'Give the account ID. Names are not unique. See: list' : 'There is no such account. See: list')
}

if (command === 'list') console.log((await list()).map(short).join('\n') || 'No accounts yet.')
else if (command === 'status') {
  const s = await ask('GET', 'status')
  console.log(`accounts: ${s.accounts}\nbroker: ${s.broker}\ncorrections waiting: ${s.corrections_waiting}`)
  for (const k of s.keys ?? []) console.log(`key ${k.name} ends ${k.ends}${Date.parse(k.ends) < Date.now() + 30 * 86400_000 ? '  (within 30 days)' : ''}`)
} else if (command === 'item') console.log(`Item ${(await ask('POST', 'item', { id: (await account()).id, text: rest.join(' ') })).event_id} is in the inbox.`)
else if (['suspend', 'resume', 'delete'].includes(command)) { const a = await account(); await ask('POST', command, { id: a.id }); console.log(`Done: ${command} ${a.id} ${a.name}`) }
else if (command === 'compare') console.log(await ask('POST', 'compare', {}))
else if (command === 'code') {
  const a = await account()
  if (rest[0] !== 'yes') stop(`${short(a)}\nWhoever gets the code gets this account. Its present login and pings end at once.\nTo make the code: node test-site/admin.mjs code ${a.id} yes`)
  const c = await ask('POST', 'code', { id: a.id })
  console.log(`One-time code for ${c.id} ${c.name}, valid until ${c.expires_at}:\n${c.code}`)
} else console.log(HELP)
