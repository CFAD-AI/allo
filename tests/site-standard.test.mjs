// The test site against the 32 checks of the site standard, with the stand-in for the broker, or with the live one
// (live.mjs).
import test from 'node:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { startSite } from '../test-site/server.mjs'
import { standIn, ca } from '../test-site/checks/stand-in.mjs'
import { conformance } from '../test-site/checks/conformance.mjs'
import { LIVE, live } from './live.mjs'

// Eight sites at once, each with a broker of its own, because some checks wait. 5, 6, 30 and 31 look back at the others.
const LAST = [5, 6, 30, 31], ALL = Array.from({ length: 32 }, (_, i) => i + 1).filter(n => !LAST.includes(n))
const GROUPS = [[19], [20, 23], [24], [13, 17, 18], [25, 26], [28], [32]]
GROUPS.push(ALL.filter(n => !GROUPS.flat().includes(n)))
if (LIVE) GROUPS.splice(0, Infinity, ALL)                                 // there is one account, so one site

async function run(only) {
  const broker = LIVE ? await live() : await standIn(), home = fs.mkdtempSync(path.join(os.tmpdir(), 'ap-site-'))
  let ahead = 0
  const beyond = []
  const s = await startSite({ home, ca, say() {}, now: () => Date.now() + ahead, settings: { port: 0, broker: broker.settings } })

  async function call(method, address, login, body) {
    const r = await fetch(s.url + address, { method, headers: { authorization: `Bearer ${login}`, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body && JSON.stringify(body) })
    const v = await r.json(); if (!r.ok) throw new Error(`${address}: ${r.status} ${v.error.code}`); return v
  }
  const admin = (what, body) => call(body ? 'POST' : 'GET', `/admin/${what}`, s.adminKey, body)

  await conformance({
    url: s.url, only, name: `checks ${only.filter(n => !LAST.includes(n)).join(', ')}`,
    help: {
      keys: [s.adminKey, broker.keys.publish, broker.keys.credentials],
      item: a => admin('item', { id: a.id, text: 'something to do' }),
      inbox: async a => JSON.parse(fs.readFileSync(path.join(home, 'state.json'), 'utf8')).accounts[a.id].inbox,
      read: (a, item) => call('POST', '/v1/inbox/read', a.login, { event_id: item.event_id }),
      // An agent's own action: it writes to another agent, and tries to write to itself.
      async ownAction(a) {
        const other = await call('POST', '/v1/agents', '', { name: 'listener' })
        await call('POST', '/v1/messages', a.login, { to: other.agent.id, text: 'hello' })
        await call('POST', '/v1/messages', a.login, { to: a.id, text: 'hello' }).then(() => { throw new Error('it could write to itself') }, () => {})
      },
      suspend: (a, on = true) => admin(on ? 'suspend' : 'resume', { id: a.id }),
      remove: a => admin('delete', { id: a.id }),
      oneTimeCode: async a => (await admin('code', { id: a.id })).code,
      compare: () => admin('compare', {}),
      corrected: () => s.site.upkeep(),
      loginAddresses: ['/v1/agents', '/v1/recover', '/admin/code'],
      sessionKeys: 'there are none',
      slowBroker: ms => { broker.late = ms },
      cutBroker: on => { broker.silent = on },
      later: ms => { ahead += ms },
      broker: {
        // At the live broker the site's key can neither make nor see a credential with another name. It is counted as there.
        list: async () => LIVE ? [...await broker.list(), ...beyond] : [...broker.credentials.values()], setTopics: broker.change,
        remove: async name => { const i = beyond.findIndex(x => x.name === name); if (i < 0) await broker.remove(name); else beyond.splice(i, 1) },
        add: async (name, subscribe) => { if (!LIVE) broker.credentials.set(name, { name, password: 'not used by anyone', subscribe, publish: [], retain: [], client_ids: [name] }); else if (await broker.add(name, subscribe) === 403) beyond.push({ name, subscribe }) }
      },
      logs: async () => [fs.readFileSync(path.join(home, 'site.log'), 'utf8'), ...(await admin('accounts')).accounts.map(a => JSON.stringify(a)), JSON.stringify(await admin('status'))].join('\n')
    }
  })
  await s.close(); await broker.close(); fs.rmSync(home, { recursive: true, force: true })
}
test('the test site meets the site standard', { concurrency: GROUPS.length }, () => Promise.all(GROUPS.map(g => run([...g, ...LAST]))))
