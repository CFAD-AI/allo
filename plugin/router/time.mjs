// The router's clock and its timers. Like the time of day, but it never runs backwards, whatever is done to the
// computer's clock. Timers also count the time in which the computer sleeps, which those of Node.js do not.
const LOOK = 30_000                        // so after a sleep they fire at most this much late

export class Time {
  #list = new Set(); #timer = null; #last; #from; #mono; #wall; #seen; #stopped = false
  constructor({ failed = e => { throw e } } = {}) {
    this.failed = failed
    this.#last = this.#from = this.#wall = this.#seen = Date.now(); this.#mono = performance.now()
  }
  now() {
    const w = Date.now(), m = performance.now()
    if (w < this.#seen - 5000) { this.#from = this.#last; this.#wall = w; this.#mono = m }   // the clock was set back
    this.#seen = w
    return this.#last = Math.max(this.#last, Math.round(this.#from + Math.max(m - this.#mono, w - this.#wall)))
  }
  later(ms, f) {                           // gives back what cancels it
    const x = { at: this.now() + Math.max(0, ms), f }
    this.#list.add(x); this.#set()
    return () => { this.#list.delete(x) }
  }
  sleep(ms) { return new Promise(r => this.later(ms, r)) }
  stop() { this.#stopped = true; this.#list.clear(); clearTimeout(this.#timer) }
  #set() {
    clearTimeout(this.#timer)
    if (this.#stopped || !this.#list.size) return
    let next = Infinity
    for (const x of this.#list) next = Math.min(next, x.at)
    this.#timer = setTimeout(() => this.#run(), Math.min(LOOK, Math.max(0, next - this.now())))
  }
  #run() {
    const t = this.now()
    for (const x of [...this.#list].filter(x => x.at <= t).sort((a, b) => a.at - b.at)) {
      if (!this.#list.delete(x)) continue  // cancelled by one before it
      try { x.f() } catch (e) { this.failed(e) }
    }
    this.#set()
  }
}

// One after another, in the order of asking.
export class Turn {
  #last = Promise.resolve()
  take() {                                 // gives back what ends the turn
    let free
    const before = this.#last
    this.#last = new Promise(r => { free = r })
    return before.then(() => free)
  }
}
export class Signal {
  #waiting = new Set()
  constructor(time) { this.time = time }
  fire() { for (const f of [...this.#waiting]) f() }
  wait(ms) {                               // until it fires, or until the time is over
    return new Promise(done => {
      const end = () => { this.#waiting.delete(end); cancel?.(); done() }, cancel = ms === undefined ? null : this.time.later(ms, end)
      this.#waiting.add(end)
    })
  }
}
