// The /allo: commands. Gets the exact text the user typed; returns the words to show.
import { siteAddress } from './router/web.mjs'
import * as words from './words.mjs'
import { update } from './update.mjs'

const { intro, line, refusal } = words

const USAGE = {
  start: '/allo:start, /allo:start <title>, /allo:start <title> new, or /allo:start <title> takeover',
  status: '/allo:status', stop: '/allo:stop', update: '/allo:update', rename: '/allo:rename <title> <new title>',
  delete: '/allo:delete <title>, or /allo:delete <title> undo', project: '/allo:project moved, same or new',
  connect: '/allo:connect <site>. If the site refuses the login: /allo:connect <site> code <one-time code>, or /allo:connect <site> new-account. For a new login: /allo:connect <site> new-login',
  disconnect: '/allo:disconnect <site>, or /allo:disconnect <site> forget. To delete the account at the site at once: /allo:disconnect <site> delete-now, and then the same with the number that Allo shows you', instruct: '/allo:instruct <what it may do>, or /allo:instruct off. If the agent is connected to several sites: /allo:instruct <site> <what it may do>, or /allo:instruct <site> off'
}
const OPTIONS = ['new', 'takeover', 'undo', 'forget', 'delete-now', 'code', 'new-login', 'new-account', 'moved', 'same']
export const parse = prompt => {
  const m = /^\s*\/allo:([a-z]+)(?:\s+([\s\S]*))?$/i.exec(prompt ?? ''), name = m?.[1].toLowerCase()
  return m && Object.hasOwn(USAGE, name) ? { name, args: (m[2] ?? '').split(/\s+/).filter(Boolean).map((a, i) => i === (name === 'project' ? 0 : 1) && OPTIONS.includes(a.toLowerCase()) ? a.toLowerCase() : a), rest: (m[2] ?? '').replace(/[\s\p{Cc}]+/gu, ' ').trim() } : null
}
// Codex: a command may begin with "$", and may have a space where the colon belongs: "$allo start editor new". Without
// this, such a line gets no answer at all, as in the first real try in Codex's terminal. Only a command's name counts.
export const fromCodex = prompt => {
  const t = prompt.replace(/^(\s*)\$(?=[a-z])/i, '$1/'), m = /^(\s*)\/allo\s+([a-z]+)(?=\s|$)/i.exec(t)
  return m && Object.hasOwn(USAGE, m[2].toLowerCase()) ? `${m[1]}/allo:${m[2]}${t.slice(m[0].length)}` : t
}
// Text that may hold a one-time code. Claude Code then stops the prompt, so that the agent never sees it. Also for a
// mistyped command, as far as it can be recognised: a short text with "/allo:", or that begins like "/allo", "allo:",
// "/connect" or "connect <site> code". Also with "ping", the name of the commands until version 0.5.4.
const likeCode = a => /^[A-Za-z0-9_-]{22,64}$/.test(a), bare = a => a.replace(/^[^A-Za-z0-9_-]+|[^A-Za-z0-9_-]+$/g, '')   // without quotes or a full stop
const codes = t => t.match(/[A-Za-z0-9_-]{22,}(?![A-Za-z0-9_/-]|\.[a-z0-9])/gi) ?? []                       // not a part of a file name or address
const command = /\/(allo|ping)\s*[:;]|^\s*(\/\s*(allo|ping)(\s|$)|(allo|ping)\s*[:;]|(allo|ping)\s+con|\/\s*\S*con[ne]\w*|con[ne]\w*\s+\S+\s+code\W+[A-Za-z0-9_-]{22})/i
const mixed = a => [/[a-z]/, /[A-Z]/, /\d/].filter(k => k.test(a)).length > 1
export const secret = prompt => {
  const c = parse(prompt), t = prompt ?? ''
  // The number for deleting an account, and what is lost with it, are for the user only as well.
  if (c?.name === 'disconnect' && c.args.slice(1).some(a => /^(delete-?now|\d{4})$/i.test(bare(a)))) return true
  if (c?.name === 'connect') return codes(t).length > 0 || (c.args.length > 1 && !(c.args.length === 2 && ['new-login', 'new-account'].includes(c.args[1])))
  if (c && c.name !== 'disconnect') return false
  return t.length <= 400 && command.test(t) && codes(t).some(mixed)
}
const likeAddress = a => /^(https?:\/\/|localhost([:/]|$))/i.test(a) || /^[a-z0-9-]+(\.[a-z0-9-]+)+([:/].*)?$/i.test(a), off = a => /^off[.!]?$/i.test(a)
const waiting = a => a.waiting ? ` ${a.waiting} waiting ${a.waiting === 1 ? 'change arrives' : 'changes arrive'} in a moment.` : ''

// me: { key, conversation, cwd, sessionTitle, pid }. Returns { text, agent?, open? }; agent when this session just took one, open when the agent may see the answer to a prompt that is stopped otherwise.
export async function run({ name, args, rest }, me, router) {
  const { key, cwd } = me, [title, word] = args
  const ask = async (op, more, info = {}) => {
    const r = await router.ask(op, { ...me, ...more })
    if (!r.ok) throw Object.assign(new Error(r.message), { said: refusal({ title, ...r, ...info }) })
    return r
  }
  const usage = { text: `I did not understand that. Type ${USAGE[name]}` }
  try {
    switch (name) {
      case 'start': {
        if (args.length > 2 || (word && !['new', 'takeover'].includes(word))) return usage
        if (!title) {
          const { agents } = await ask('list')
          return { text: agents.length
            ? `Agents in this project:\n${agents.map(a => line(a, key)).join('\n')}\n\nTake one with /allo:start <title>, or create one with /allo:start <title> new`
            : 'This project has no agents yet. Create one with a title you choose, for example: /allo:start reviewer new' }
        }
        if (word === 'new') {
          const { agent } = await ask('create', { title })
          return { agent, text: `Created "${agent.title}". This session is now ${agent.title}.` }
        }
        const r = await ask('take', { title, takeover: word === 'takeover' }), a = r.agent
        return { agent: a, text: (r.already ? `This session already is "${a.title}".`
          : `This session is now "${a.title}"${r.from?.codex ? ', taken from the other chat, which is told with its next message' : r.from ? ', taken from the other session, which is told' : ''}.`) + waiting(a) }
      }
      case 'status': {
        if (args.length) return usage
        const { agent, agents, sites, vault, behind } = await ask('status'), others = agents.filter(a => a.id !== agent?.id)
        return { text: [
          agent ? `This session is "${agent.title}" (${agent.id}). Changes waiting: ${agent.waiting}.${agent.waiting && agent.later ? ` It has been woken as often as is allowed within an hour, so they wait until ${words.when(agent.later)}.` : ''}` : 'This session is not an agent.',
          !vault ? refusal({ code: 'no-vault' }) : sites.length ? `Sites:\n${sites.map(words.siteStatus).join('\n')}` : agent ? 'It is not connected to a site. Type /allo:connect <site> to do that.' : '',
          agent?.chat?.failed ? `Since ${words.when(agent.chat.failed)}, Allo cannot put a ping into the queue of this chat. It goes on trying, at intervals of up to 10 minutes.` : '',
          agent?.chat?.lost ? `A ping that Allo had put into this chat did not arrive (${words.when(agent.chat.lost)}). Allo has sent it again.` : '',
          others.length ? `${agent ? 'Other agents' : 'Agents'} in this project:\n${others.map(a => line(a, key)).join('\n')}` : '',
          behind ? words.behind : ''
        ].filter(Boolean).join('\n') }
      }
      case 'stop': {
        if (args.length) return usage
        const { agent } = await ask('release')
        return { stopped: !!agent, text: agent
          ? `Stopped. This session is no longer "${agent.title}". Its pings wait until you type /allo:start ${agent.title}`
          : 'This session is not an agent, so there is nothing to stop.' }
      }
      case 'rename': {
        if (args.length !== 2) return usage
        const { agent } = await ask('rename', { title, to: word })
        return { text: `"${title}" is now "${agent.title}". Everything else stays the same.`,
          agent: agent.held?.session === key ? agent : undefined }
      }
      case 'delete': {
        if (args.length < 1 || args.length > 2 || (word && word !== 'undo')) return usage
        if (word) {
          const { agent } = await ask('restore', { title }, { undo: true })
          return { text: `"${agent.title}" is back.${agent.known ? ' Its accounts at sites are kept: connect them again with /allo:connect <site>' : ''}` }
        }
        await ask('remove', { title }, { remove: true })
        return { text: `Deleted "${title}". Its title is free again, and it is disconnected from its sites. To bring it back, type /allo:delete ${title} undo` }
      }
      case 'connect': {
        if (!title || args.length > 3 || (word && !(word === 'code' ? args[2] : ['new-login', 'new-account'].includes(word) && !args[2]))) return usage
        if (likeCode(bare(title))) return { text: refusal({ code: 'no-address' }) }
        const r = await ask('connect', { site: title, code: args[2] && (bare(args[2]) || args[2]), fresh: word === 'new-login', renew: word === 'new-account' })
        return { toUser: words.siteName(r), ...r.connected ? { text: words.connected(r), sites: (await ask('status')).agent } : { text: words.notConnected(r) } }
      }
      case 'disconnect': {
        const now = word === 'delete-now', number = /^\d{4}$/.test(args[2] ?? '') ? args[2] : undefined
        if (!title || args.length > (now && number ? 3 : 2) || (word && word !== 'forget' && !now)) return usage
        if (now) {
          const r = await ask('erase', { site: title, number }).catch(e => { if (number && !e.said) e.said = words.cutOff; throw e })
          const { agent, behind } = await ask('status').catch(() => ({}))     // the first answer counts, also if the router ends now
          return { open: r.code === 'deleted', text: words.erased(r) + (behind ? `\n${words.behind}` : ''), sites: agent }
        }
        const r = await ask('disconnect', { site: title, forget: !!word }), at = words.place(r.site), { agent, behind } = await ask('status')
        return { sites: agent, text: [
          r.was ? `"${r.title}" is disconnected from ${at}.` : `"${r.title}" was not connected to ${at}.`,
          !r.account ? '' : word ? `Its saved login is deleted${r.told ? '' : ' as soon as the site has confirmed'}. ${r.gone ? `The account (${r.account}) may still exist at the site: the answer to its deletion was lost.` : `The account (${r.account}) stays at the site.`}`
            : `Its account (${r.account}) and the saved login are kept for the next time.`,
          r.words ? 'What you had allowed it there is deleted too.' : '',
          r.told ? '' : 'The site has not confirmed it yet. Allo goes on asking.',
          word && behind ? words.behind : ''].filter(Boolean).join('\n') }
      }
      case 'instruct': {
        if (!title) return usage
        // A first word that looks like an address is one, so that a mistyped site never becomes part of a permission.
        const { agent } = await ask('status'), known = a => agent?.sites.some(s => s.site === siteAddress(a))
        const site = likeAddress(title) || known(title) ? title : off(title) && args.length === 2 && (likeAddress(word) || known(word)) ? word : undefined
        const said = site === title ? rest.slice(title.length).trim() : site ? 'off' : rest
        if (!said) return usage
        if (said.length > 1000) return { text: 'That is too long. Say it in at most 1000 characters.' }
        const r = await ask('instruct', { site, words: off(said) ? null : said }), at = words.place(r.site)
        return { sites: (await ask('status')).agent, text: r.words
          ? `On ${at}, "${r.title}" may do this by itself: "${r.words}"\nTo end it, type /allo:instruct ${at} off`
          : r.had ? `"${r.title}" no longer works by itself on ${at}. It only tells you what is waiting.` : `"${r.title}" was not allowed to do anything by itself on ${at}.` }
      }
      case 'update': return args.length ? usage : { text: words.updated(await update(me)) }
      case 'project': {
        if (['same', 'new'].includes(title) && !word) {
          const { agents } = await ask('confirmProject', { same: title === 'same' })
          return { text: title === 'same' ? `Confirmed. This project has: ${agents.map(a => a.title).join(', ') || 'no agents'}.`
            : 'This folder now counts as a new project, with no agents. The old ones can still be found with /allo:project moved' }
        }
        if (title !== 'moved' || args.length > 2) return usage
        const { projects } = await ask('lostProjects')
        if (!projects.length) return { text: 'No project is missing its folder, so there is nothing to reconnect.' }
        if (!word) return { text: `Projects whose folder is gone:\n${projects.map((p, i) => `${i + 1}. ${p.path ?? '(folder replaced)'}: ${p.agents.join(', ')}`).join('\n')}\n\nTo connect one to this folder, type /allo:project moved and its number, for example /allo:project moved 1` }
        const p = /^\d{1,4}$/.test(word) && projects[word - 1]
        if (!p) return { text: refusal({ code: 'no-project' }) }
        const { agents } = await ask('reconnect', { project: p.id })
        return { text: `Connected. This project has: ${agents.map(a => a.title).join(', ')}.` }
      }
    }
  } catch (e) {
    if (e.said) return { text: e.said }
    throw e
  }
}
export const agentWords = r => r.agent ? `\n\n${intro(r.agent)}` : r.stopped ? '\n\nFor you: stop acting as that agent.' : r.sites ? `\n\nFor you, as it is now:\n${words.sites(r.sites)}` : ''
