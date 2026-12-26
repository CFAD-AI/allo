// Requests to a site, and what may be sent where. Numbers in comments are sections of SITE-STANDARD.md.
import http from 'node:http'
import https from 'node:https'
import dns from 'node:dns'
import net from 'node:net'

export const SMALL = 16_384, LARGE = 2 * 1024 * 1024                      // 4.2, 5.4

// ---- the address of a site, as the user types it (4.1)
export function siteAddress(text) {
  let t = String(text ?? '').trim().replace(/\.$/, '')
  if (!/^[a-z]+:\/\//i.test(t)) t = (/^localhost(:\d+)?\/?$/i.test(t) ? 'http://' : 'https://') + t
  let u
  try { u = new URL(t) } catch { return null }
  if (u.username || u.password || u.search || u.hash || u.pathname !== '/' || /[?#@\\]/.test(t) || !u.hostname || u.hostname.endsWith('.')) return null
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && u.hostname === 'localhost')) return null
  return u.origin
}
export const isLocal = site => site.startsWith('http:')

// ---- network addresses (12.2)
const PRIVATE = new net.BlockList(), LOOP = new net.BlockList()
for (const [a, n] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24],
  ['192.0.2.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4]]) PRIVATE.addSubnet(a, n, 'ipv4')
for (const [a, n] of [['::', 128], ['::1', 128], ['64:ff9b:1::', 48], ['100::', 64], ['2001:db8::', 32], ['fc00::', 7], ['fe80::', 10], ['fec0::', 10], ['ff00::', 8]]) PRIVATE.addSubnet(a, n, 'ipv6')
LOOP.addSubnet('127.0.0.0', 8, 'ipv4'); LOOP.addAddress('::1', 'ipv6')
// The IPv4 address that an IPv6 address stands for, or null: ::ffff:a.b.c.d, ::a.b.c.d, 64:ff9b::a.b.c.d and 2002:a.b.c.d::
const inside = a => {
  const [l, r] = new URL(`http://[${a}]`).hostname.slice(1, -1).split('::'), n = t => t ? t.split(':').map(x => parseInt(x, 16)) : []
  const w = r === undefined ? n(l) : [...n(l), ...Array(8 - n(l).length - n(r).length).fill(0), ...n(r)], v4 = (x, y) => [x >> 8, x & 255, y >> 8, y & 255].join('.')
  if (w[0] === 0x2002) return v4(w[1], w[2])
  return (w.slice(0, 5).every(x => !x) && (w[5] === 0xffff || (!w[5] && (w[6] || w[7] > 1)))) || (w[0] === 0x64 && w[1] === 0xff9b && w.slice(2, 6).every(x => !x)) ? v4(w[6], w[7]) : null
}
const within = (list, address) => {
  const a = address.split('%')[0]
  if (!net.isIPv6(a)) return list.check(a, 'ipv4')
  const v4 = inside(a)
  return v4 ? list.check(v4, 'ipv4') : list.check(a, 'ipv6')
}
export const isPrivate = a => within(PRIVATE, a)
const allowed = { any: () => true, public: a => !isPrivate(a), loop: a => within(LOOP, a) }
// For connections: finds the address of a name, and gives only those that are allowed.
export const lookup = (which, find = dns.lookup) => (name, options, done) => find(name, { ...options, all: true }, (e, list) => {
  const good = e ? [] : list.filter(x => allowed[which](x.address))
  if (!good.length) return done(e ?? Object.assign(new Error('The address is not allowed.'), { code: 'NOT_ALLOWED' }))
  return options.all ? done(null, good) : done(null, good[0].address, good[0].family)
})
export async function isPrivateSite(site, find = dns.lookup) {
  const name = new URL(site).hostname.replace(/^\[|\]$/g, '')
  if (net.isIP(name)) return isPrivate(name)
  const list = await new Promise(r => find(name, { all: true }, (e, l) => r(e ? [] : l)))
  return list.length > 0 && list.every(x => isPrivate(x.address))
}

export const badCertificate = code => /^(?!ERR_SSL_).*(CERT|SELF_SIGNED|ISSUER|UNABLE_TO)/.test(code ?? '')

// ---- one request. Never throws, never follows a redirect, and always checks the certificate, whatever the
// surroundings of this program say. Gives { status, type, after, bytes }, or { status: 0, why }.
export function send({ site, path, method = 'GET', login, type, body, accept = 'application/json', most = SMALL, time = 10_000 }) {
  return new Promise(done => {
    const local = isLocal(site), u = new URL(site), headers = { accept, 'accept-encoding': 'identity', 'user-agent': 'allo' }
    const data = body === undefined ? null : Buffer.from(body, 'utf8')
    if (login) headers.authorization = `Bearer ${login}`
    if (data) { headers['content-type'] = type; headers['content-length'] = data.length }
    let there = false                      // connected: from then on, the request may have been carried out
    const end = r => { clearTimeout(timer); done(r.status || there ? r : { ...r, unsent: true }); req.destroy() }
    const timer = setTimeout(() => end({ status: 0, why: 'time' }), time)
    const req = (local ? http : https).request({ host: u.hostname.replace(/^\[|\]$/g, ''), port: u.port || (local ? 80 : 443), path, method, headers,
      agent: false, rejectUnauthorized: true, minVersion: 'TLSv1.2', lookup: lookup(local ? 'loop' : 'any') })
    req.on('socket', s => s.once(local ? 'connect' : 'secureConnect', () => { there = true }))
    req.on('error', e => end({ status: 0, why: badCertificate(e.code) ? 'certificate' : 'unreachable', code: e.code }))
    req.on('response', res => {
      const parts = [], h = res.headers, kind = String(h['content-type'] ?? '').split(';')[0].trim().toLowerCase()
      const r = { status: res.statusCode, type: /^[\w.+-]+\/[\w.+-]+$/.test(kind) && kind.length <= 100 ? kind : '',
        after: /^\d{1,9}$/.test(h['retry-after'] ?? '') ? +h['retry-after'] : 60, inside: isPrivate(res.socket.remoteAddress ?? '8.8.8.8') }
      let size = 0
      if (h['content-encoding'] && h['content-encoding'] !== 'identity') return end({ ...r, status: r.status < 400 ? 0 : r.status, why: 'answer' })
      res.on('data', d => { if ((size += d.length) > most) end({ ...r, large: true }); else parts.push(d) })
      res.on('end', () => end({ ...r, bytes: Buffer.concat(parts) }))
      res.on('aborted', () => end({ status: 0, why: 'unreachable' }))
    })
    req.end(data ?? undefined)
  })
}

// Is the site inside a private network? Then its broker may be there as well. Only if it answers from there, with its own
// certificate: what the name leads to is in the hands of whoever owns the name.
export const isInside = async (site, find, ask = send) => await isPrivateSite(site, find) && (await ask({ site, path: WELL_KNOWN })).inside === true

// ---- the requests of the standard: what a good answer looks like
const text = (v, re) => typeof v === 'string' && re.test(v), object = v => typeof v === 'object' && v !== null && !Array.isArray(v)
const ID = /^[A-Za-z0-9_-]{1,64}$/, SECRET = /^[!-~]{20,512}$/   // 128 random bits need 20 characters
const CLIENT = /^allo-router-[0-9a-z]{12}$/
const HOST = /^(?=.{1,253}$)[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/i
const PATH = /^\/([A-Za-z0-9._~-]+(\/[A-Za-z0-9._~-]+)*)?$/
const goodPath = p => typeof p === 'string' && p.length <= 200 && PATH.test(p) && !p.split('/').some(x => x === '.' || x === '..')
export const AT = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/
export const isItem = v => object(v) && text(v.event_id, ID) && text(v.at, AT) && !Number.isNaN(Date.parse(v.at))
const account = v => object(v.agent) && text(v.agent.id, ID) && text(v.api_key, SECRET) && text(v.recovery_code, SECRET)
const credential = c => object(c) && text(c.host, HOST) && !net.isIP(c.host) && Number.isInteger(c.port) && (c.port === 443 || (c.port >= 1024 && c.port <= 65535)) &&
  text(c.username, /^[!-~]{1,256}$/) && text(c.password, /^[!-~]{32,256}$/) && text(c.client_id, CLIENT)
const isLost = x => object(x) && text(x.name, /^[A-Za-z0-9 -]{1,40}$/) && Number.isInteger(x.count) && x.count >= 0 && x.count <= 1e9
export const REQUESTS = {                  // field of the description, method, status, form of the answer
  register: { at: 'register', method: 'POST', status: [201], good: account, open: true },
  recover: { at: 'recover', method: 'POST', status: [200], good: account, open: true },
  access: { at: 'access', method: 'POST', status: [200, 201], good: (v, s) => typeof v.topic === 'string' && (s === 201 ? credential(v.credential) : v.credential === null && text(v.client_id, CLIENT)) },
  disconnect: { at: 'access', method: 'DELETE', status: [200], good: v => v.connected === false },
  test: { at: 'test', method: 'POST', status: [202], good: () => true },
  answer: { at: 'test_answer', method: 'POST', status: [200], good: v => v.connected === true },
  erase: { at: 'delete', method: 'POST', status: [200], good: v => v.deleted === true || (v.deleted === false && Array.isArray(v.lost) && v.lost.length <= 20 && v.lost.every(isLost)) },
  newest: { at: 'newest', method: 'GET', status: [200], good: v => (v.newest === null || isItem(v.newest)) && (v.client_id === null || typeof v.client_id === 'string') }
}
export const parse = r => {
  try { return r.bytes && /^application\/json\b/.test(r.type) ? JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(r.bytes)) : undefined } catch { return undefined }
}
// Turns an answer into what the router goes by: { status, body } or { status, code, message, after }, with status 0
// for everything that counts as a fault of the site.
export function judge(r, { status, good }) {
  if (!r.status) return r
  const body = parse(r)
  if (r.status >= 400) {
    const e = object(body) && object(body.error) && text(body.error.code, /^[a-z0-9_]{1,64}$/) ? body.error : {}
    return { status: r.status, code: e.code ?? null, message: typeof e.message === 'string' ? e.message : '', after: r.after }
  }
  if (r.status >= 300) return { status: r.status, code: null, message: '' }
  return status.includes(r.status) && object(body) && good(body, r.status) ? { status: r.status, body } : { status: 0, why: 'answer' }
}

// ---- the description (5.1)
const PATHS = ['guide', 'register', 'recover', 'access', 'test', 'test_answer', 'newest']
export const WELL_KNOWN = '/.well-known/allo.json'
export function readDescription(v) {       // gives { description } or { wrong }
  if (!object(v)) return { wrong: 'form' }
  if (v.allo !== 1) return { wrong: Number.isInteger(v.allo) ? 'version' : 'form' }
  if (!text(v.name, /^[A-Za-z0-9 .-]{1,40}$/) || !PATHS.every(p => goodPath(v[p])) || (v.delete !== undefined && !goodPath(v.delete)) || !Array.isArray(v.login_addresses) || !v.login_addresses.every(goodPath)) return { wrong: 'form' }
  return { description: Object.fromEntries(['name', ...PATHS, 'login_addresses', ...v.delete === undefined ? [] : ['delete']].map(k => [k, v[k]])) }
}

// ---- an agent's own requests (5.2, 5.4)
export function refusedAddress(d, address) {   // gives the reason, or null if the agent may go there
  if (typeof address !== 'string' || address.length > 2000) return 'form'
  const i = address.indexOf('?'), path = i < 0 ? address : address.slice(0, i), query = i < 0 ? '' : address.slice(i + 1)
  if (path.length > 200 || !/^\/([A-Za-z0-9._~-]+\/)*[A-Za-z0-9._~-]*$/.test(path) || path.split('/').some(x => x === '.' || x === '..') || !/^[!-"$-~]*$/.test(query)) return 'form'
  const own = [...d.login_addresses, d.register, d.recover, d.access, d.test, d.test_answer, d.newest, ...d.delete ? [d.delete] : []].map(p => p.toLowerCase()), p = path.toLowerCase()
  return own.some(x => p === x || p.startsWith(x === '/' ? '/' : x + '/')) ? 'login' : null
}
export const readable = type => /^(application\/(json|[\w.-]+\+json)|text\/[\w.+-]+)(\s*;|$)/.test(type)
export const plain = t => { try { return decodeURIComponent(t) } catch { return t } }
// Does a text hold one of the secrets? Also in the ways in which JSON can write the same characters.
export function holds(secrets, t) {
  const all = [t]
  const walk = v => { if (typeof v === 'string') all.push(v); else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { all.push(k); walk(x) } }
  try { walk(JSON.parse(t)) } catch { /* not JSON */ }
  const whole = all.join('\n')
  return secrets.some(s => whole.includes(s))
}
