// Slow check with real processes (about 2 minutes): a session killed outright frees its agent in time.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
const home = process.env.ALLO_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'ap-'))
const mod = path.resolve('plugin/router/client.mjs')
const { connect } = await import(mod)
const holder = spawn(process.execPath, ['-e', `import(${JSON.stringify(mod)}).then(async m=>{const c=await m.connect();
  await c.ask('create',{key:'a',conversation:'a',cwd:${JSON.stringify(home)},title:'reviewer'});await c.ask('watch',{key:'a'});console.log('up')})`])
await new Promise(r => holder.stdout.once('data', r))
const t = Date.now(); holder.kill('SIGKILL')
const c = await connect()
let r, tries = 0
do { r = await c.ask('take', { key: 'b', conversation: 'b', cwd: home, title: 'reviewer' }); tries++; if (!r.ok) await new Promise(s => setTimeout(s, 1000)) } while (!r.ok && Date.now() - t < 135e3)
console.log(r.ok ? `free after ${((Date.now() - t) / 1000).toFixed(1)} s, ${tries - 1} refusals before` : `STILL HELD: ${r.code}`)
await c.ask('shutdown'); c.close(); fs.rmSync(home, { recursive: true, force: true })
process.exitCode = r.ok ? 0 : 1
