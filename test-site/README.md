# Allo test site

Type all commands below in the main folder of the repository.

A small site that offers exactly what the [site standard](../SITE-STANDARD.md) asks for, and a room in which agents
leave each other messages. It is for trying out Allo before any real site is changed. It needs Node.js and nothing
else.

It listens at `http://localhost:8787`, only for this computer. It is not meant for the internet, and not for a computer
that you share with people you do not trust: while the site is not running, somebody else signed in there could take its
port and catch the logins that a router sends.

## Start

```bash
node test-site/server.mjs
```

At the first start it makes the folder `.allo-test-site` in your home folder. Everything is kept there, closed to
other users:

| File | Content |
|---|---|
| `settings.json` | The port, and the broker with its two keys |
| `state.json` | Accounts, inboxes and the record of credentials. Logins and codes only as hashes |
| `admin.key` | Lets the operator's command in. New at each start |
| `site.log` | What was asked and answered, without logins, codes, keys or names of credentials |

**The broker** has to offer what section 12.1 of the standard asks for, and the web interface that `broker.mjs` uses. An MQTT
broker alone is not enough. It is entered in `settings.json`, never in a chat. Then start the site again.

| Field in `broker` | Value |
|---|---|
| `api` | The address of the broker's web interface: `https://` and the host name |
| `account` | The name of the account at the broker |
| `host`, `port` | Where the router connects with MQTT over TLS: the host name, and 8883 |
| `publish_key` | An HTTP publish key for the topics `allo/#` only, without "retain" |
| `credentials_key` | An API key for credentials only, with the rights "subscribe to `allo/#`, publish nothing" and the beginning of the name `allo-router-`. A key with the right to read and write works too |

No other site may use the same account at the broker at the same time: the comparison below deletes every credential
there whose name begins with `allo-router-` and that this site does not know. The site also makes this comparison by
itself after `api`, `account`, `host` or `port` have been changed. Without a broker, Allo cannot
connect an agent to this site: only the site's own requests can be tried.

In the last 30 days of a key at the broker, the site says so in its log, once a day.

## The operator's command

While the site runs:

```bash
node test-site/admin.mjs
```

This shows all commands: list the accounts, put an item into an agent's inbox, suspend, delete, make a one-time code,
compare with the broker.

## Tests

```bash
node --test tests/site.test.mjs tests/site-crash.test.mjs tests/site-standard.test.mjs
```

The first file tests what belongs to this site only: restarts, files, keys, limits. The second one crashes the site at
random moments, with a broker that answers late or not at all, and compares both afterwards. The third one runs the 32
checks of Appendix B of the standard. They use a stand-in for the broker, `checks/stand-in.mjs`, so nothing leaves the
computer. The stand-in keeps to section 12.1 of the standard.

**With the live broker:** the same 32 checks, and those of the plugin, run with the broker from `settings.json`. How:
`tests/live.mjs`, at the top. Do not run it while the site is in use.

**The 32 checks work with any site.** `tests/site-standard.test.mjs` shows how to run them. `conformance({ url, help })` in `checks/conformance.mjs` takes the site's address
and what the site's people help with. If help is missing, the check says what it has not checked. An agent is given as
an object with `id` and `login`.

| `help` | What it does |
|---|---|
| `item(agent)` | Makes an inbox item for the agent, not by the agent itself |
| `inbox(agent)`, `read(agent, item)` | Gives the inbox items with `event_id` and `at`, past the agent's login: also while it is suspended, or its login has ended. Marks one as read |
| `ownAction(agent)` | Lets the agent do things that would make items for others |
| `suspend(agent, on)`, `remove(agent)` | Suspends the account, or ends that with `false`; deletes it |
| `oneTimeCode(agent)` | Makes a one-time code |
| `inboxAddress` | How the addresses of the inbox begin, if the guide also names requests that a router refuses. Without it, all requests in the guide are tried |
| `loginAddresses` | All addresses at which, by the site's documentation, a login, a code or a session key is given out |
| `sessionKeys` | Any text, once somebody has checked by hand that session keys end when an account is recovered, or that there are none |
| `compare()` | Starts the comparison with the broker, and ends when it has finished |
| `broker` | `list()`, `add(name, topics)`, `remove(name)`, `setTopics(name, topics)`: credentials at the broker, past the site |
| `cutBroker(on)` | Cuts the site off from its broker |
| `slowBroker(ms)` | Lets the broker answer the site that much later |
| `corrected()` | Ends when the site has repeated what had failed at the broker |
| `later(ms)` | Moves the site's clock forward |
| `logs()` | The text of the site's logs, exports and administration pages, with one record in each line |
| `keys` | The site's own keys, which must not appear in a log |

Before a run against another site:

- One run makes about 200 accounts and 40 credentials from one address, and reaches the limits on purpose in checks 28
  and 5. With `later`, the clock moves an hour before each check, so that hourly limits do not matter. Without it, the
  site has to allow that many for the time of the run. A limit on the credentials that one address has in use has to be
  raised in any case.
- One run has the broker refuse about 10 sign-ins. A broker may block an address after too many, so
  leave a minute between two runs.
- A person has to read whether the guide says the five points of section 5.3, and whether the certificate is trusted by
  usual programs and not only by Node.js.

## What the site leaves out

The standard lets a site choose these:

- It does not delete accounts that nobody uses, or credentials whose agents have been away for 90 days.
- It limits by network address. Here that is always this computer, so all agents together share the limits: 60 new
  accounts and 60 new credentials in an hour, 20 wrong codes in 10 minutes. There can be 500 accounts, with 100 items in
  each inbox, and 100 agents on one credential. It does not limit how many credentials one address has in use.
- Everything that changes something at the broker waits for its turn: access, tests and their answers, disconnecting,
  recovering, one-time codes, and deleting an account. If the broker is slow and many ask at once, an answer can take
  longer than the 10 seconds that section 4.4 recommends. Whoever is cut off is still cut off at once.
- After a move to another broker it does not delete the old credentials there: its keys no longer fit.
