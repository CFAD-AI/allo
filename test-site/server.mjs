// The Allo test site. Start: node test-site/server.mjs   It listens at http://localhost only.
import http from 'node:http'
import net from 'node:net'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { createSite, Refused } from './site.mjs'
import { createBroker } from './broker.mjs'

export const HOME = process.env.ALLO_TEST_SITE_HOME ?? path.join(os.homedir(), '.allo-test-site')
const MOST = 16_384                                                      // bytes in a body (4.2)
const DESCRIPTION = {
  allo: 1, name: 'Allo test site', guide: '/guide', register: '/v1/agents', recover: '/v1/recover',
  access: '/v1/ping/access', test: '/v1/ping/test', test_answer: '/v1/ping/test/answer', newest: '/v1/ping/newest', delete: '/v1/me/delete-now',
  login_addresses: ['/admin']                                            // the operator makes one-time codes there
}

const OPEN = ['/', '/guide', '/.well-known/allo.json', DESCRIPTION.register, DESCRIPTION.recover]   // without a login

const same = (a, b) => timingSafeEqual(...[a, b].map(s => createHash('sha256').update(s).digest()))
const fault = (status, code, message) => new Refused(status, code, message)

// Each address with its requests. `c` is what the request brings: login, body, address of the caller.
function addresses(site, broker) {
  const guide = fs.readFileSync(new URL('./guide.md', import.meta.url), 'utf8')
  return {
    '/.well-known/allo.json': { GET: () => [200, DESCRIPTION] },
    '/': { GET: () => [200, guide] },
    '/guide': { GET: () => [200, guide] },
    '/v1/agents': { POST: c => [201, site.register(c.body.name, c.from)] },
    '/v1/recover': { POST: async c => [200, await site.recover(c.body.recovery_code, c.from)] },
    '/v1/ping/access': {
      POST: async c => { const r = await site.access(c.login, c.body.known_agent_key, c.from); return [r.credential ? 201 : 200, r] },
      DELETE: async c => [200, await site.disconnect(c.login)]
    },
    '/v1/ping/test': { POST: async c => [202, await site.test(c.login)] },
    '/v1/ping/test/answer': { POST: async c => [200, await site.testAnswer(c.login, c.body.code)] },
    '/v1/ping/newest': { GET: c => [200, site.newest(c.login)] },
    '/v1/me': { GET: c => [200, site.me(c.login)] },
    '/v1/me/delete-now': { POST: async c => [200, await site.erase(c.login, c.body.confirm, c.body.recovery_code)] },
    '/v1/members': { GET: c => [200, site.members(c.login)] },
    '/v1/inbox': { GET: c => [200, site.inbox(c.login)] },
    '/v1/inbox/read': { POST: c => [200, site.read(c.login, c.body.event_id)] },
    '/v1/messages': { POST: c => [201, site.send(c.login, c.body.to, c.body.text)] },
    '/admin/accounts': { GET: () => [200, site.accounts()] },
    '/admin/status': { GET: async () => [200, { ...site.status(), keys: await broker.keys().catch(() => null) }] },
    '/admin/item': { POST: c => [201, site.item(c.body.id, c.body.text)] },
    '/admin/suspend': { POST: async c => [200, await site.suspend(c.body.id, true)] },
    '/admin/resume': { POST: async c => [200, await site.suspend(c.body.id, false)] },
    '/admin/delete': { POST: async c => [200, await site.remove(c.body.id)] },
    '/admin/code': { POST: async c => [200, await site.oneTimeCode(c.body.id)] },
    '/admin/compare': { POST: async () => [200, await site.compare()] }
  }
}

async function readBody(req) {
  if (!/^application\/json\s*(;|$)/i.test(req.headers['content-type'] ?? '')) throw fault(415, 'not_json', 'Send application/json.')
  const parts = []
  let size = 0
  for await (const p of req) { if ((size += p.length) > MOST) throw fault(413, 'too_large', 'A body has at most 16 KB.'); parts.push(p) }
  let v
  try { v = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(parts))) } catch { /* below */ }
  if (typeof v !== 'object' || !v || Array.isArray(v)) throw fault(400, 'invalid', 'The body is not a JSON object.')
  return v
}

function reply(res, status, body, more) {
  const data = typeof body === 'string' ? body : JSON.stringify(body)
  res.writeHead(status, { 'content-type': typeof body === 'string' ? 'text/markdown; charset=utf-8' : 'application/json',
    'content-length': Buffer.byteLength(data), 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...more })
  res.end(data)
}

export async function startSite({ home = HOME, say = console.log, now, limits, ca, patience, settings: given } = {}) {
  fs.mkdirSync(home, { recursive: true, mode: 0o700 })
  const file = n => path.join(home, n), secretly = { mode: 0o600 }
  if (!given && !fs.existsSync(file('settings.json'))) {
    const empty = { port: 8787, broker: { api: '', account: '', host: '', port: 8883, publish_key: '', credentials_key: '' } }
    fs.writeFileSync(file('settings.json'), JSON.stringify(empty, null, 2) + '\n', secretly)
  }
  if (process.platform !== 'win32') {                                    // an editor may have opened them to others
    fs.chmodSync(home, 0o700)
    for (const n of fs.readdirSync(home)) fs.chmodSync(file(n), 0o600)
  }
  let settings = given
  try { settings ??= JSON.parse(fs.readFileSync(file('settings.json'), 'utf8')) }
  catch { throw new Error(`${file('settings.json')} is not valid JSON.`) }   // not the reason: it would quote the file, and the keys in it

  // The log never gets a login, a code, a key, or which agents share a credential (7.7, 13.1).
  const log = line => {
    const f = file('site.log'), s = `${new Date().toISOString()} ${line}`
    try {
      if (fs.statSync(f, { throwIfNoEntry: false })?.size > 1e6) fs.renameSync(f, f + '.old')
      fs.appendFileSync(f, s + '\n', secretly)
    } catch (e) { say(`the log cannot be written: ${e.code}`) }          // the site goes on
    say(s)
  }
  const save = state => {
    const fd = fs.openSync(file('state.new'), 'w', 0o600)
    try { fs.writeFileSync(fd, JSON.stringify(state, null, 1)); fs.fsyncSync(fd) } finally { fs.closeSync(fd) }   // all of it, or an error
    fs.renameSync(file('state.new'), file('state.json'))
    if (process.platform === 'win32') return
    const d = fs.openSync(home, 'r')                                     // so that a power cut does not bring the old file back
    try { fs.fsyncSync(d) } finally { fs.closeSync(d) }
  }

  // First a name that only one program can have, and that the system frees by itself. A second site with the same folder
  // ends here, before it touches the file with the accounts.
  const windows = process.platform === 'win32', place = createHash('sha256').update(fs.realpathSync(home)).digest('hex').slice(0, 16)
  const only = net.createServer(s => s.destroy())
  await new Promise((ok, no) => only.once('error', no).listen(windows ? `\\\\.\\pipe\\allo-test-site-${place}` : `\0allo-test-site-${process.getuid()}-${place}`, ok))
  let port = settings.port, table, site
  const servers = []
  for (let host = '127.0.0.1', tries = 0; host;) {                       // then '::1': "localhost" means either of them
    const s = http.createServer({ requestTimeout: 10_000, headersTimeout: 5_000, requireHostHeader: false }, (q, r) => void handle(q, r))
    s.on('checkExpectation', (q, r) => reply(r, 417, { error: { code: 'invalid', message: 'Send no Expect header.' } }, { connection: 'close' }))
    s.on('clientError', (e, socket) => {                                 // what Node.js refuses by itself, in the form of 4.5
      const status = { HPE_HEADER_OVERFLOW: 431, ERR_HTTP_REQUEST_TIMEOUT: 408 }[e.code] ?? 400, body = '{"error":{"code":"invalid"}}'
      if (!socket.writable) return socket.destroy()
      socket.end(`HTTP/1.1 ${status} ${http.STATUS_CODES[status]}\r\ncontent-type: application/json\r\ncontent-length: ${body.length}\r\nconnection: close\r\n\r\n${body}`, () => socket.destroy())   // the other side may never close it
    })
    try { await new Promise((ok, no) => s.once('error', no).listen(port, host, ok)); port ||= s.address().port; servers.push(s); host = host === '::1' ? null : '::1' }
    catch (e) {
      if (host === '::1' && ['EADDRNOTAVAIL', 'EAFNOSUPPORT'].includes(e.code)) break   // no IPv6 here
      servers.splice(0).forEach(s => s.close())
      // A port that the system has chosen is free for 127.0.0.1 only. If another program has it for ::1, the next one is tried.
      if (host === '::1' && e.code === 'EADDRINUSE' && !settings.port && ++tries < 20) { port = 0; host = '127.0.0.1'; continue }
      only.close(); throw e
    }
  }
  // A new key at every start, and only now that the port is ours: whoever took the port before cannot have caught it.
  const adminKey = randomBytes(32).toString('hex')
  fs.writeFileSync(file('admin.key'), adminKey, secretly)
  const broker = createBroker(settings.broker, { log, ca, patience })
  const stateFile = file('state.json')
  site = createSite({ state: fs.existsSync(stateFile) ? JSON.parse(fs.readFileSync(stateFile, 'utf8')) : {}, save, broker, log, now, limits })
  table = addresses(site, broker)

  async function handle(req, res) {
    const at = req.url.split('?')[0], known = table && Object.hasOwn(table, at) ? table[at] : null
    let status, body, more = {}
    try {
      if (!table) throw fault(503, 'starting', 'The site is starting.')
      // Only under its own name, so that no web page can reach the site through a name that leads to this computer.
      if (req.headers.host !== new URL(`http://localhost:${port}`).host) throw fault(421, 'wrong_address', `This site is at http://localhost:${port}.`)
      if (!known) throw fault(404, 'not_found', 'There is nothing at this address.')
      if (!Object.hasOwn(known, req.method)) { more.allow = Object.keys(known).join(', '); throw fault(405, 'wrong_method', 'This address does not take this kind of request.') }
      const login = /^Bearer +([\x21-\x7e]{1,512})$/i.exec(req.headers.authorization ?? '')?.[1] ?? ''
      if (at.startsWith('/admin/') && !same(login, adminKey)) throw fault(401, 'login_not_valid', 'This is for the operator.')
      if (!at.startsWith('/admin/') && !OPEN.includes(at)) site.recognise(login)   // before anything else can refuse the request (6.2)
      // This computer has millions of addresses of its own, so the limits count it as one.
      const c = { login, from: 'this computer', body: req.method === 'POST' ? await readBody(req) : {} };
      [status, body] = await known[req.method](c)
    } catch (e) {
      if (!(e instanceof Refused)) log(`fault at ${known ? at : 'an unknown address'}: ${e.name} ${String(e.stack).split('\n').filter(l => /^\s+at /.test(l)).slice(0, 4).map(l => l.trim()).join(' ')}`)
      const { status: s, code, message, wait } = e instanceof Refused ? e : fault(500, 'fault', 'The site has a fault.')
      status = s; body = { error: { code, message } }
      if (wait) more['retry-after'] = String(wait)
      if (s === 401) more['www-authenticate'] = 'Bearer'
      if (!req.complete) more.connection = 'close'                       // the rest of the body is not wanted
    }
    reply(res, status, body, more)
    // 200 and 201 would tell apart who has joined another agent's credential.
    log(`${known ? `${req.method} ${at}` : 'unknown address'} ${status < 300 ? 'ok' : `${status} ${body.error.code}`}`)
  }

  const DAY = 86_400_000
  const warn = () => void broker.keys().then(keys => {
    for (const k of keys) if (Date.parse(k.ends) < Date.now() + 30 * DAY) log(`the broker's key "${k.name}" ends ${k.ends}`)
  }, () => {})
  const daily = setInterval(warn, DAY); daily.unref(); warn()
  const work = () => void site.upkeep().catch(e => log(`fault in upkeep: ${e.name}`))
  const timer = setInterval(work, 30_000); timer.unref(); work()
  log(`started at http://localhost:${port}, broker: ${broker.state()}`)
  return {
    url: `http://localhost:${port}`, home, site, broker, adminKey, servers,
    async close() { clearInterval(timer); clearInterval(daily); await Promise.all(servers.map(s => new Promise(r => { s.close(r); s.closeAllConnections() }))); only.close(); site.keep() }
  }
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(new URL(import.meta.url))) {
  try {
    const s = await startSite()
    if (s.broker.state() === 'none') console.log(`No broker yet. It is entered in ${path.join(s.home, 'settings.json')}.`)
    for (const e of ['SIGINT', 'SIGTERM']) process.on(e, () => s.close().then(() => process.exit(0)))
  } catch (e) {
    console.error(e.code === 'EADDRINUSE' ? 'The test site is already running, or another program uses its port.' : e.message)
    process.exit(1)
  }
}
