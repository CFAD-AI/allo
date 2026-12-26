// The test site's way to its broker: the web interface of mqtt-broker. One key only publishes, the other one only
// manages the credentials (13.1). For another kind of broker, this is the only file to replace.
import https from 'node:https'
import net from 'node:net'
import { unavailable } from './site.mjs'

const TIME = 3000, PAUSE = 10 * 60_000                                   // for one request; after a refused key
const AT_ONCE = 15, HALF_A_SECOND = 500                                  // fewer than the wrong keys for which the broker blocks an address
const LONGEST = 4_000_000                                                // of an answer, in characters

export function createBroker(settings, { log = () => {}, ca, patience = HALF_A_SECOND } = {}) {
  const { api, account, host, port = 8883, publish_key, credentials_key } = settings ?? {}
  const ready = !!(api && account && host && publish_key && credentials_key)
  if (ready && !/^https:\/\/[^/]+$/.test(api)) throw new Error('broker.api must be https:// and a host name, without anything after it.')
  if (ready && net.isIP(host)) throw new Error('broker.host must be a host name, not an IP address.')
  if (ready && !(port === 443 || port === 8883 || (Number.isInteger(port) && port >= 1024 && port <= 65535))) throw new Error('broker.port must be 443, 8883, or 1024 to 65535.')
  const agent = new https.Agent({ rejectUnauthorized: true, ...(ca ? { ca } : {}) })
  const pause = { publish: 0, credentials: 0 }
  const waiting = []
  let silent = 0, running = 0

  function send(key, method, path, body) {
    return new Promise((done, failed) => {
      const data = body && JSON.stringify(body)
      const q = https.request(`${api}/api/v1/${path}`, {
        method, agent, signal: AbortSignal.timeout(TIME),
        headers: { authorization: `Bearer ${key}`, ...(data ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } : {}) }
      }, r => {
        let s = ''
        r.setEncoding('utf8').on('data', d => { s += d; if (s.length > LONGEST) q.destroy(new Error('too long')) }).on('error', failed)
          .on('end', () => { let v = null; try { v = JSON.parse(s) } catch { /* the status says enough */ } done([r.statusCode, v]) })
      })
      q.on('error', failed).on('close', () => failed(new Error('closed'))).end(data)   // after an answer this does nothing
    })
  }

  // A 404 is answered with null: the broker does not know this credential.
  // If 15 are under way, the next ones wait until one is answered, but not long: a refused key then costs only 15 tries.
  // While the broker is silent they do not wait: that would take the time for the third try of a ping.
  // `wanted` is asked after that: a ping may have become too late, or its agent may have been cut off.
  async function ask(which, method, path, body, wanted = () => true) {
    if (!ready) throw unavailable('The site has no broker yet.')
    const refused = () => Object.assign(unavailable(`The broker refuses the site's key for ${which}.`), { keyRefused: true })
    const noAnswer = why => Object.assign(unavailable(`The broker does not answer (${why}).`), { noAnswer: true })
    if (running >= AT_ONCE && silent < Date.now() - 2 * TIME) await new Promise(r => { waiting.push(r); setTimeout(r, patience) })
    if (!wanted()) throw unavailable('It is too late, or not wanted any more.')
    if (pause[which] > Date.now()) throw refused()
    let status, answer
    running++
    try { [status, answer] = await send(which === 'publish' ? publish_key : credentials_key, method, path, body) }
    catch (e) { silent = Date.now(); throw noAnswer(e.code ?? e.name) }
    finally { running--; queueMicrotask(() => { for (const go of waiting.splice(0)) go() }) }   // after the lines below have looked at the answer
    if (status >= 200 && status < 300) return answer ?? {}
    const code = typeof answer?.error === 'string' && /^[a-z_]{1,40}$/.test(answer.error) ? answer.error : ''
    if (status === 404 && code === 'not_found' && which === 'credentials') return null   // not any other 404, such as one of a proxy
    // Only the question about the key itself, asked once a day, stops nothing: a broker may not offer it to every kind of key.
    // 429: the broker has blocked this address. To go on with a wrong key would only make that longer.
    if (path !== 'key' && (status === 401 || status === 429 || (status === 403 && code !== 'quota_exceeded'))) {
      pause[which] = Date.now() + PAUSE
      log(`the broker refuses the key for ${which} (${status} ${code}): stopped for 10 minutes`)
      throw refused()
    }
    throw unavailable(`The broker answers ${status} ${code}`.trim() + '.')
  }

  const limits = name => ({ publish: [], retain: [], client_ids: [name] })

  return {
    host, port, address: ready ? `${api} ${account} ${host}:${port}` : null,
    silentAt: () => silent,
    state: () => !ready ? 'none' : Object.keys(pause).filter(k => pause[k] > Date.now()).map(k => `the key for ${k} is refused`).join(', ') || 'in order',

    publish: (topic, message, wanted) => ask('publish', 'POST', 'publish', { topic, payload: JSON.stringify(message), qos: 1, retain: false }, wanted),
    async create(name, password, topic) {
      const r = await ask('credentials', 'POST', 'credentials', { name, password, subscribe: [topic], ...limits(name) })
      if (typeof r?.username !== 'string') throw unavailable('The broker gave no username.')
      return r.username
    },
    change: async (name, topics) => await ask('credentials', 'PATCH', `credentials/${name}`, { subscribe: topics, ...limits(name) }) !== null,
    remove: name => ask('credentials', 'DELETE', `credentials/${name}`),
    async list() {
      const r = await ask('credentials', 'GET', 'credentials')
      if (!Array.isArray(r?.credentials)) throw unavailable('The broker gave no list.')
      return r.credentials.map(c => ({
        name: c.name, subscribe: c.subscribe,
        limited: !c.publish.length && !c.retain.length && c.client_ids.length === 1 && c.client_ids[0] === c.name
      }))
    },
    // When the two keys end, for the operator (13.1). Each key asks about itself.
    async keys() {
      const all = await Promise.allSettled(['publish', 'credentials'].map(which => ask(which, 'GET', 'key')))
      return all.map(k => k.value).filter(k => Number.isFinite(k?.expires_at_ms)).map(k => ({ name: k.name, ends: new Date(k.expires_at_ms).toISOString() }))
    }
  }
}
