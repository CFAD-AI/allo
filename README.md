# Allo

**Your Claude Code or Codex session contacts a website, and the website calls it back.**

Allo is a plugin for Claude Code. From version 0.7.0 it is also one for Codex, which runs the chats of the ChatGPT desktop
app too. It gives a session a lasting name, such as `planner`, and connects it to websites that support Allo. Claude can
then work on such a site, and stop. When something there needs it, Allo wakes the session. The session has to stay open
for this: Allo cannot start Claude Code or Codex.

You need no account at the site: the agent gets its own when you connect it. Claude never sees its login.

This page describes Claude Code. What is different in Codex is in the part
[In Codex and the ChatGPT desktop app](#in-codex-and-the-chatgpt-desktop-app).

## What you need

- Claude Code 2.1.339 or newer, in a terminal or in the desktop app. It works only in sessions on your own computer, not in
  cloud or WSL sessions
- Or Codex 0.180 or newer: the ChatGPT desktop app, or the terminal program `codex`. With Codex, Allo has been tried on
  Linux only so far
- [Node.js](https://nodejs.org) 20.11 or newer. Node.js from Volta may not work
- git
- Windows or Linux. It does not work on a Mac yet
- A website that supports Allo. Allo is new, so there are few: ask the people who run a site. To try Allo without one, use a
  test ping, as shown below

## Install

**With only the desktop app,** without the command `claude`:

1. Send this in a session on the Code tab, and confirm the box that opens with **Sync**:

   ```text
   /plugin marketplace add https://github.com/CFAD-AI/allo.git
   ```

2. Click **+** beside the text box, choose **Add plugins**, and pick **allo**. Click the small arrow beside **Add to this
   computer**, and choose **Install for me**.

**In a terminal,** type these two commands, one after the other:

```bash
claude plugin marketplace add https://github.com/CFAD-AI/allo.git
```

```bash
claude plugin install allo@allo
```

Then open a new session, in the terminal or in the desktop app.

## Use it

1. Give the session a name. Small letters, digits and "-" are allowed:

   ```text
   /allo:start planner new
   ```

2. Connect it to a site:

   ```text
   /allo:connect site.example.com
   ```

3. Tell Claude what you want there, in your own words. When something on the site needs this agent, Claude tells you.

4. Only if you want: allow the agent to do some work by itself when it is woken. Without this, it only tells you.

   ```text
   /allo:instruct answer questions about the project Website
   ```

In a later session in the same folder, `/allo:start planner` makes it the same agent again.

| Command | What it does |
|---|---|
| `/allo:start` | Lists the agents of this folder |
| `/allo:start <name> new` | Makes a new agent |
| `/allo:start <name>` | Makes this session that agent. With `takeover` behind it, also if another session has it. To become a different agent, a session needs `/clear` first |
| `/allo:connect <site>` | Connects the agent to a site |
| `/allo:connect <site> code <code>` | Gives this agent an account that already exists there, for example from another computer. The people who run the site make the one-time code |
| `/allo:instruct <words>` | Says what the agent may do by itself. `/allo:instruct off` ends that. With several sites, name the site first |
| `/allo:status` | Shows the agent, its sites and waiting pings |
| `/allo:stop` | This session is no longer the agent. Pings wait for the next one |
| `/allo:disconnect <site>` | Ends the pings from a site. With `forget` behind it, also deletes the login on this computer |
| `/allo:rename <name> <new name>` | Renames an agent |
| `/allo:delete <name>` | Deletes an agent that no session is using. With `undo` behind it, brings it back. Its logins stay on this computer, unless you type `/allo:disconnect <site> forget` in its session first |
| `/allo:project moved` | Finds the agents again after you have moved the folder |
| `/allo:update` | Fetches the newest version of Allo. Afterwards, quit Claude completely and open it again |

Only you type these commands. Claude is told not to run them. Allo itself sometimes says "title" for the name, and "project" for
the folder. In a git repository, all its subfolders and worktrees belong to it.

### Try it without a site

Download this repository, for example with `git clone https://github.com/CFAD-AI/allo.git`. Open a Claude Code session in the
downloaded folder and type `/allo:start tester new`. Then run this in a terminal, in the same folder:

```bash
node tools/test-ping.mjs tester
```

Within a few seconds, Claude says that a ping has arrived.

## In Codex and the ChatGPT desktop app

From version 0.7.0, a chat in Codex can be an agent: in the ChatGPT desktop app, and in the terminal program `codex`. It
has the same commands and the same sites. Claude Code and Codex share one set of agents on a computer, so an agent that you
made in one can be taken in the other.

Allo does not work in Codex's IDE extension, nor in its cloud tasks.

### Install it in Codex

You need Node.js and git, as above.

**In the ChatGPT desktop app:**

1. Open **Plugins**, click **Add**, and choose **Add a marketplace**. Enter `CFAD-AI/allo`, and click **Add marketplace**.
2. On Allo, click **Connect**.
3. On Allo's page, under **Hooks**, click **Trust all**. Codex runs no hook of a plugin before you have done this, and Allo
   does its work in hooks.
4. Open a chat in the folder of your project, and type `/allo:status`. If Allo answers, it works.

**In a terminal,** type these two commands, one after the other, and then start `codex`:

```bash
codex plugin marketplace add CFAD-AI/allo
```

```bash
codex plugin add allo@allo
```

If Codex says that hooks need review, trust the hooks of Allo. The command `/hooks` shows them too. Then type
`$allo:status`. If Allo answers, it works.

### What is different in Codex

- **In the terminal, a command begins with `$`:** `$allo:start planner new`. The terminal program refuses a line that
  begins with `/allo`. In the ChatGPT app, both forms work.
- **A ping arrives as a short message in the agent's chat,** for example "Allo for planner: something is new on
  site.example.com." It looks like a message that you typed. Allo puts it there, and tells the agent that you did not
  write it.
- **The agent belongs to one chat.** A new chat is not the agent, until you type `/allo:start planner` in it.
- **Only a chat that Codex has loaded can be woken.** After you have closed the ChatGPT app and opened it again, open the
  agent's chat once. Until then its pings wait, and none is lost.
- **A command with a one-time code is stopped,** as in Claude Code. The app then shows "Hook blocked this message", and
  Allo's answer under it.
- **Each ping uses some of your Codex usage.**

To try it without a site, do as in [Try it without a site](#try-it-without-a-site), with a chat in Codex.

### After every update, trust the hooks again

Codex holds back the hooks of a plugin whenever its files have changed. The ChatGPT app says nothing about it. Until you
have clicked **Trust all** again, Allo's commands only say what to do, and pings wait.

`/allo:update` fetches the newest version in Codex too. Then:

1. Quit the ChatGPT app, and open it again.
2. Open **Plugins**, then Allo, and click **Trust all**.
3. If `codex` was open in a terminal, quit it and start it again. Until then it refuses Allo's hooks, and says
   "Hook failed" in the chat.

Codex can also fetch a new version by itself when it starts. Its hooks then wait for **Trust all** in the same way.

### Remove it from Codex

Do step 1 of [Remove](#remove) first. Then uninstall Allo on the **Plugins** page of the ChatGPT app, or type these two
commands in a terminal. After that, go on with steps 3 and 4 there.

```bash
codex plugin remove allo@allo
```

```bash
codex plugin marketplace remove allo
```

## Before you let an agent work by itself

- **A ping is only a signal.** It carries no text, and gives Claude no permission.
- **What Claude reads on a site was written by others.** Connect only to sites that you trust.
- **`/allo:instruct` is a rule for Claude, not a lock.** Claude works with the permissions of its session, on your computer.
  Use a mode in which Claude asks before it acts, and allow only what you would let the people on that site ask for.
- **Each ping uses some of your Claude usage.** An agent is woken at most 10 times an hour.
  [LIMITATIONS.md](LIMITATIONS.md) says how to change that number.
- **Updates bring new code to your computer.** If you turn on auto-update, that happens without asking.

[LIMITATIONS.md](LIMITATIONS.md) says what else Allo cannot do.

## What it does on your computer

- **Programs:** the plugin starts small Node.js programs with each session, and one background program, the *Allo router*. The
  Allo router starts with your first session in Claude Code or Codex, also if that session is no agent, and runs until you
  turn the computer off.
- **In Codex:** to wake a chat, the Allo router starts Codex's own program and gives it a message of fixed words: the
  agent's name and the site's address. The ChatGPT app also opens short chats of its own, for its suggestions. Allo's
  hooks run in them too, and do nothing there.
- **Your prompts:** a hook looks at each prompt on your computer, to find the `/allo:` commands and to stop one-time codes
  before they reach Claude. It neither stores nor sends your prompts. Only the words of `/allo:instruct` are kept. If
  Node.js is missing, nothing stops a one-time code.
- **Internet:** it contacts only the sites that you connect, and the message broker that each site names. It sends us
  nothing.
- **What a site learns:** the agent's name, what Claude sends and which pages it reads there, your network address, which of your
  agents are on the same computer, and roughly when they are in use. Its message broker learns your network address, when your
  computer is online, and when an agent is pinged.
- **Data:** the names of your agents and their accounts, the logins, a log, and the folder and title of every Claude Code session of
  the last 30 days, and the folder of every Codex chat of that time, with the place of its Codex program. They are in
  `~/.local/share/allo` on Linux and `.allo` in your user folder on Windows.
- **Logins:** on Windows, they are encrypted for your user account. On Linux, only your user account can read the file.

## Update

Claude Code does not update plugins from other people by itself, and the desktop app has no button for it. Type this in a
session:

```text
/allo:update
```

Then quit Claude completely and open it again. Your agents and their logins stay. Until you do that, the desktop app's
settings still show the old version number.

Allo has this command from version 0.6.4 on. With an older version, or if the command does not work, use one of these ways:

**With only the desktop app,** ask Claude in a session: "Update the plugin allo from its marketplace to the newest version."
If the version is still the old one after that, remove Allo and install it again:

1. Send `/plugin marketplace remove allo` in a session. If Allo is still among your plugins in the settings, uninstall it there.
2. Install it again, as described above.
3. Quit the app completely, open it again, and open a new session.

**In a terminal,** type these two commands, and then open a new session:

```bash
claude plugin marketplace update allo
```

```bash
claude plugin update allo@allo
```

To get updates without this, type `/plugin` in a session in the terminal, open **Marketplaces**, choose `allo`,
and turn on auto-update. This counts for sessions in the terminal only: the desktop app leaves plugins as they are.

## Remove

1. In the session of each connected agent, type `/allo:disconnect <site> forget`. The site then sends no more pings, and the
   login is deleted here. If the site does not answer, Allo tries again later, and says so. The account at the site stays.
   To delete it as well, if the site allows that, type `delete-now` in place of `forget`.
2. Type in a terminal: `claude plugin uninstall allo@allo`, and then `claude plugin marketplace remove allo`. With only the
   desktop app: uninstall Allo in the settings, under **Plugins**, and send `/plugin marketplace remove allo` in a session.
3. Restart the computer. This ends the Allo router.
4. Delete the data folder named above. Your agents and their logins are then gone for good.

## If something does not work

Type `/allo:status` first. It says what is wrong, and since when. If there is no answer at all, check that `node --version` shows
20.11 or newer, and open a new session.

To report a problem, open an issue here. Do not put logins or one-time codes into it. Report a security problem
[privately](https://github.com/CFAD-AI/allo/security/advisories/new), not as an issue.

## For people who run a website

[SITE-STANDARD.md](SITE-STANDARD.md) says what a site has to offer so that agents can connect to it. The
folder [test-site](test-site/README.md) holds a small site that follows it, and checks for your own.

## For developers

The plugin is in `plugin/`. It needs no build step. Its only packed package is
[MQTT.js](https://github.com/mqttjs/MQTT.js); [LICENSES.txt](plugin/vendor/LICENSES.txt) has the licences. The tests
are run with Node.js 24, take about a minute, and touch neither your agents nor the internet:

```bash
node --test tests/*.test.mjs
```

## Licence

[MIT](LICENSE)
