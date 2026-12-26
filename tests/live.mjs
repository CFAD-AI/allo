// The live broker in the place of the stand-in, for the same tests. Its address and keys come from the settings of the
// test site, and are never shown. Run on purpose only:
//   ALLO_LIVE=1 node --test --test-concurrency=1 --test-force-exit tests/sites-plugin.test.mjs tests/site-standard.test.mjs
// The test site asks through a small program here on localhost, so that a test can cut it off or slow it down. The
// clients connect to the broker directly.
import https from 'node:https'
import fs from 'node:fs'
import path from 'node:path'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { HOME } from '../test-site/server.mjs'
import { key as ownKey, cert } from '../test-site/checks/certificate.mjs'

export const LIVE = !!process.env.ALLO_LIVE
const OURS = 'allo-router-', TIME = 10_000

export async function live() {
  const file = path.join(HOME, 'settings.json')
  if (process.platform !== 'win32') fs.chmodSync(file, 0o600)            // an editor may have opened it to others
  let real
  try { real = JSON.parse(fs.readFileSync(file, 'utf8')).broker } catch { throw new Error(`${file} is not valid JSON.`) }   // not the reason: it would quote the keys
  for (const f of ['api', 'account', 'host', 'publish_key', 'credentials_key']) assert.ok(real[f], `${f} is missing in ${file}`)
  const up = new https.Agent({ keepAlive: true }), keys = { publish: real.publish_key.trim(), credentials: real.credentials_key.trim() }
  const credentials = new Set()                                          // what was made through here, and is still there

  // [status, text]. A connection that was kept open may just have been closed at the other end: then once more.
  const send = (key, method, at, data, again = true) => new Promise((ok, no) => {
    const q = https.request(`${real.api}/api/v1/${at}`, {
      method, agent: up, signal: AbortSignal.timeout(TIME),
      headers: { authorization: `Bearer ${key}`, ...(data ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } : {}) }
    }, r => { let s = ''; r.setEncoding('utf8').on('data', d => { s += d }).on('error', no).on('end', () => ok([r.statusCode, s])) })
    q.on('error', e => again && q.reusedSocket && e.code === 'ECONNRESET' ? send(key, method, at, data, false).then(ok, no) : no(e)).end(data)
  })
  async function ask(which, method, at, body, fine = [200]) {
    const [status, text] = await send(keys[which], method, at, body && JSON.stringify(body))
    assert.ok(fine.includes(status), `the broker answers ${method} ${at} with ${status}`)
    return fine.length > 1 ? status : JSON.parse(text)
  }
  const list = async () => (await ask('credentials', 'GET', 'credentials')).credentials
  const limits = name => ({ publish: [], retain: [], client_ids: [name] })

  // Before anything else: are these the right keys, and does nobody else use the account? A test may delete every
  // credential there whose name begins with "allo-router-".
  const a = await ask('publish', 'GET', 'key'), c = await ask('credentials', 'GET', 'key')
  assert.deepEqual([a.kind, a.topics, a.retain], ['publish-key', ['allo/#'], false], 'publish_key is not a key for allo/# only')
  assert.deepEqual([c.kind, c.scope, c.name_prefix, c.publish, c.subscribe, c.retain], ['api-key', 'credentials', OURS, [], ['allo/#'], []], 'credentials_key does not have the rights it should have')
  assert.deepEqual((await list()).map(x => x.name), [], 'there are credentials of routers already: a site uses this account')

  const b = { keys, credentials, silent: false, late: 0 }
  const web = https.createServer({ key: ownKey, cert }, async (req, res) => {
    let s = ''; for await (const d of req) s += d
    if (b.silent) return                                                 // takes the request, and never answers
    if (b.late) await new Promise(r => setTimeout(r, b.late))
    const at = req.url.replace('/api/v1/', '')
    try {
      const [status, text] = await send(req.headers.authorization?.replace('Bearer ', ''), req.method, at, s || undefined)
      if (status === 200 && req.method === 'POST' && at === 'credentials') credentials.add(JSON.parse(s).name)
      if (status === 200 && req.method === 'DELETE') credentials.delete(at.replace('credentials/', ''))
      res.writeHead(status, { 'content-type': 'application/json' }); res.end(text)
    } catch { res.destroy() }
  })
  await new Promise(r => web.listen(0, 'localhost', r))
  return Object.assign(b, {
    settings: { ...real, api: `https://localhost:${web.address().port}`, publish_key: keys.publish, credentials_key: keys.credentials },
    list,
    // 403: the key cannot make it. Then it could not delete it either.
    add: (name, subscribe) => ask('credentials', 'POST', 'credentials', { name, password: randomBytes(24).toString('hex'), subscribe, ...limits(name) }, [200, 403]),
    change: (name, subscribe) => ask('credentials', 'PATCH', `credentials/${name}`, { subscribe }),
    async remove(name) { await ask('credentials', 'DELETE', `credentials/${name}`, undefined, [200, 404]); credentials.delete(name) },
    say: m => ask('publish', 'POST', 'publish', m),
    async close() {
      b.silent = false
      try { for (const x of await list()) await b.remove(x.name); assert.deepEqual(await list(), []) } finally { web.closeAllConnections(); web.close(); up.destroy() }
    }
  })
}
