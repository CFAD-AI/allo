// Developer command, used by pack-mqtt.sh: prints the licences of all packages that esbuild put into the file.
import fs from 'node:fs'
import path from 'node:path'
const { outputs } = JSON.parse(fs.readFileSync(process.argv[2], 'utf8')), found = new Map()
for (const f of Object.keys(Object.values(outputs)[0].inputs)) {
  const i = f.lastIndexOf('node_modules/')
  if (i < 0) continue
  const [a, b] = f.slice(i + 13).split('/'), name = a.startsWith('@') ? `${a}/${b}` : a
  found.set(f.slice(0, i + 13) + name, name)
}
console.log('mqtt.mjs is MQTT.js 5.16.1 with the packages it needs, packed into one file by tools/pack-mqtt.sh.\nTheir licences:')
for (const [dir, name] of [...found].sort((a, b) => a[1] < b[1] ? -1 : 1)) {
  const d = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')), l = fs.readdirSync(dir).find(f => /^licen[sc]e/i.test(f))
  console.log(`\n${'='.repeat(80)}\n${name} ${d.version} (${d.license})\n\n${l ? fs.readFileSync(path.join(dir, l), 'utf8').trim() : `The package has no licence file. Its package.json says: ${d.license}, ${JSON.stringify(d.author ?? '')}`}`)
}
