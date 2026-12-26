// How the plugin and the router talk: one JSON object per line.
export const LONGEST = 16 * 1024 * 1024    // characters: an agent's request of 2 MB, however JSON has to write it

export function lines(conn, on) {
  let parts = [], size = 0
  conn.setEncoding('utf8')
  conn.on('data', d => {
    const all = d.split('\n')
    for (const [i, x] of all.entries()) {
      parts.push(x); size += x.length
      if (size > LONGEST) return conn.destroy()
      if (i === all.length - 1) return
      const line = parts.join('')
      parts = []; size = 0
      on(line)
    }
  })
}
