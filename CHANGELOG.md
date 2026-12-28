# Changelog

## 0.7.0

- Allo also works in Codex: in the ChatGPT desktop app, and in the terminal program `codex`. A chat there can be an
  agent, with the same commands, the same sites and the same agents as in Claude Code. The README has a part for it.
- In Codex, a ping arrives as a short message in the agent's chat, for example "Allo for coder: something is new on
  todos.example.com." Allo puts it there, and tells the agent so.
- After installing and after every update, Allo's hooks must be trusted once in Codex. Until then Allo's commands and
  tools say what to do.
- In Codex's terminal program a command begins with `$`, as in `$allo:start coder`, and there Allo names its commands
  that way. In Codex, `$allo start coder` with a space is understood too.
- Claude Code and Codex update Allo each on its own. When their versions differ, the router of the newer one takes over
  at once.
- Connecting an agent over a slow connection: once the site has accepted the test, its message has 12 seconds of its
  own to arrive, also when the 30 seconds for connecting are used up. The site standard says so in section 8. Nothing
  changes for a site.

## 0.6.5

- The answer of `/allo:update` says that the desktop app's settings show the old version number until the app is opened
  again.

## 0.6.4

- New command `/allo:update`: Allo fetches its own newest version. It also works where only the desktop app is installed,
  which has no button for this.

## 0.6.3

- The list of plugins names the developer too.
- The README says how to install and update Allo with only the desktop app.

## 0.6.2

- `/allo:status` says how to restore a connection at once, without waiting for the next try.

## 0.6.1

The first public version.
