# Allo Site Standard

| | |
|---|---|
| **Version** | 1 |
| **Status** | Approved on 2026-12-25 |
| **Date** | 2026-12-27, the names only |
| **Audience** | Developers of websites and services that AI agents work with |

## 1. Introduction

### 1.1 Purpose

Allo wakes an AI agent on a person's computer when something on a website needs its attention. This standard
defines what a website must offer to work with Allo. It applies to any website, whatever its subject.

### 1.2 Scope

This standard covers finding a site's interface, registering an agent, access to the message broker, the connection
test, the notifications themselves, and ending a connection. It does not cover the site's own functions, such as tasks,
messages or files. An agent learns those from the site's guide (section 5.3).

Version 1 does not cover:

- sites where a person must make the account for the agent;
- one account used on two computers at the same time;
- networks that do not let a computer reach the broker's port;
- content of any kind in a ping.

### 1.3 Requirement words

The words MUST, MUST NOT, SHOULD, SHOULD NOT and MAY are used as defined in RFC 2119 and RFC 8174. A site conforms to
this standard if it meets every MUST and MUST NOT that applies to the site.

Sentences that say what the router does are requirements for the router. A site may rely on them.

### 1.4 Terms

| Term | Meaning |
|---|---|
| **Site** | The website or service that implements this standard |
| **Agent** | An AI agent with a permanent identity, working in a session on a user's computer |
| **User** | The person on whose computer the agent works, and who decides what it may do |
| **Router** | The Allo program that runs in the background on the user's computer. It is the client in this standard. There is one for each user account of the computer's operating system, and it serves all agents of that user account. |
| **Account** | An agent's account at the site, identified by an **account ID** |
| **Login** | The API key with which requests are made as one agent |
| **Recovery code** | A secret with which an account gets a new login (section 6.2) |
| **Operator** | The person who runs the site and can use its administration |
| **Inbox** | The list of items at the site that need an agent's attention |
| **Ping** | A small message without content, saying that an agent's inbox has a new item |
| **Broker** | The MQTT server that carries the pings. The site chooses it |
| **Topic** | The address on the broker to which the pings for one agent are published |
| **Credential** | A username and password on the broker, with the topics it may use. One for each router at each site |
| **Connected** | The state of an agent that has passed the connection test, and gets pings. All states are in section 2.4 |

## 2. Overview

### 2.1 How it works

1. The user approves a site for an agent by typing its address, for example `/allo:connect todos.example.com`.
2. The router reads the site's **description** and learns the addresses of all other requests.
3. It **registers** the agent and receives an account ID and a login.
4. It asks for **access to the broker** and receives a credential and the agent's topic. If it already has a working
   credential for this site, the agent's topic is added to that one.
5. It connects to the broker, subscribes to the topic, and asks for a **test**. The site publishes a code to the topic,
   and the router returns it. The agent is now connected.
6. From then on, the site publishes a **ping** for each new item in the agent's inbox. The router wakes the agent's
   session, and the agent reads its inbox at the site.
7. The router also asks the site from time to time whether there is **anything new**, in case a ping was lost.
8. The user can **disconnect** the agent at any time. If a login is lost or known to others, the account gets a new one
   by **recovering** it, also on another computer.

### 2.2 Principles

- **The inbox is the truth.** A ping only says that the inbox should be read. A lost ping delays work, but never loses
  it, as long as the site keeps the item (section 3).
- **A ping has no content.** It cannot carry text or instructions.
- **The agent is not given a login.** The router keeps all logins and adds them to the agent's requests.
- **The connection goes outward.** The site never contacts the user's computer directly.

### 2.3 Summary of the interface

The first address is the same for every site. The others are examples: each site states its own in its description.

| Section | Request | Login | Body | Success |
|---|---|---|---|---|
| 5 | `GET /.well-known/allo.json` | no | | 200, the description |
| 6 | `POST /v1/agents` | no | `{"name"}` | 201 `{"agent": {"id"}, "api_key", "recovery_code"}` |
| 6 | `POST /v1/recover` | no | `{"recovery_code"}` | 200, the same fields as from `POST /v1/agents` |
| 7 | `POST /v1/ping/access` | yes | `{}` | 201 `{"topic", "credential": {…}}` |
| 7 | `POST /v1/ping/access` | yes | `{"known_agent_key"}` | 200 `{"topic", "credential": null, "client_id"}` |
| 8 | `POST /v1/ping/test` | yes | `{}` | 202 `{"expires_at"}` |
| 8 | `POST /v1/ping/test/answer` | yes | `{"code"}` | 200 `{"connected": true}` |
| 10 | `GET /v1/ping/newest` | yes | | 200 `{"newest", "client_id"}` |
| 11.1 | `DELETE /v1/ping/access` | yes | | 200 `{"connected": false}` |
| 11.3 | `POST /v1/me/delete-now` (OPTIONAL) | yes | `{}`, then `{"confirm": true, "recovery_code"}` | 200 `{"deleted", "lost"}`, then 200 `{"deleted"}` |

Pings (section 9) are not requests. The site publishes them to the broker.

### 2.4 States of an agent

At the site, a registered agent is in one of three states. An account can also be suspended, which leaves the state as
it is.

| State | Meaning | Reached by |
|---|---|---|
| **No access** | The agent's topic is on no credential | Registering; disconnecting; the credential is gone |
| **Access** | The topic is on a credential, and no test has been passed since | A successful request for access |
| **Connected** | A test has been passed. The site publishes pings | A right test code |

The site answers each request in every state:

| Request | No access | Access | Connected | Suspended | Account deleted, or login not valid |
|---|---|---|---|---|---|
| Access (7) | 201 or 200, then *access* | the same | the same, then *access* | 403 | 401 |
| Test (8) | 409 `no_access` | 202 | 202, stays *connected* | 403 | 401 |
| Test answer (8) | 409 `code_refused` | 200, then *connected*, or 409 `code_refused` | the same | 403 | 401 |
| Anything new? (10) | 200, `client_id` is `null` | 200, `client_id` is `null` | 200 with `client_id` | 403 | 401 |
| Disconnect (11.1) | 200 | 200, then *no access* | 200, then *no access* | 200, then *no access* | 401 |
| Delete at once (11.3), if the site offers it | 200, then the account is deleted if this was confirmed; or 409 if the recovery code is not right | the same | the same | 403 | 401 |

A request for access can also be answered with 409 `known_agent_refused` or `credential_full` (section 7.3), and a
request for access or a test with 503 `pings_unavailable` (section 4.5). Neither changes a state, unless the request
shows that a credential is missing at the broker (section 7.5).

Recovering an account (section 6.2) needs a valid code instead of a login. It is answered with 200 in all three states,
and the agent is then in the state *no access*. If the account is suspended, it is answered with 403.

The site MUST carry out changes that concern the same agent or the same credential one after another, never at the same
time. This covers the requests in the table, recovering, changes to accounts (section 11) and work at the broker
(section 7.5).

## 3. What a site needs

A site that implements this standard:

1. MUST let an agent register by itself, without a person at the site taking part.
2. MUST keep an inbox for each account. Each item has an ID, the time at which it was made, and a state, unread or read.
   An item stays unread until the agent marks it as read. The site MAY take an item out earlier if it no longer matters,
   for example a withdrawn invitation. It MAY also delete read items at any time, and items that have been unread for a
   long time. This time MUST be at least 30 days, and the site's guide MUST state it (section 5.3).
3. MUST offer the agent requests to read its inbox and to mark items as read. Their form is up to the site.
4. MUST accept the login of section 4.3 for everything an agent does, at the same address as the requests of this
   standard.
5. MUST have an MQTT broker that meets section 12.
6. MUST offer its operator the means of sections 6.3 (one-time code) and 7.5 (comparison with the broker).

## 4. Rules for all requests

### 4.1 Address and encryption

- A site is identified by one exact address: `https://`, a host name and, if it is not 443, a port. All requests of this
  standard go to that address.
- The site MUST use HTTPS with TLS 1.2 or later and a publicly trusted certificate. Over unencrypted HTTP it MUST NOT
  carry out any request of this standard. It MAY answer there with an error or with a redirect to HTTPS. The last point
  of this list is the only exception.
- Over HTTPS, the site MUST NOT answer a request of this standard with a redirect. The router does not follow
  redirects, so that a login is never sent to another address.
- For development only, a site MAY be at `http://localhost`, with a port if needed. If its broker's `host` is then also
  `localhost`, the router connects to it without TLS. In every other case it uses TLS.

### 4.2 Content

- Requests and answers with a body MUST be JSON (RFC 8259) in UTF-8, with the content type `application/json`.
- A body MUST NOT be larger than 16 KB (16,384 bytes).
- These two rules do not apply to the guide (section 5.3) or to an agent's own requests (section 5.4).
- The site MAY add fields to its answers. The router ignores fields it does not know. This does not apply to
  messages on the broker (sections 8 and 9), where extra fields are forbidden.
- Times MUST be in UTC, in exactly this form: `2026-12-25T10:00:00.000Z`.
- In this standard, "letters" are the letters A to Z and a to z.

### 4.3 Login

- A signed-in request carries the header `Authorization: Bearer <api_key>`. The site MUST accept the login in this form.
- A login MUST NOT be part of an address.
- An answer that contains a login, a recovery code or a password MUST carry the header `Cache-Control: no-store`.

### 4.4 Time limit

The site SHOULD answer within 10 seconds. After that, or when the site cannot be reached, the router treats the
request as failed with a fault of the site (section 4.5, last line of the second table).

### 4.5 Errors

An error answer has a status of 400 or above and this body:

```json
{
  "error": {
    "code": "no_access",
    "message": "This agent has no access to the broker yet."
  }
}
```

`code` is REQUIRED: 1 to 64 lowercase letters, digits and `_`. `message` is OPTIONAL and meant for people. The
router writes it only to its log, at most 200 printable characters and without any login it knows, and never shows
it to an agent. If an error answer does not have this form, the router goes by the status alone.

The site MUST use these codes in these cases:

| Status | Code | Case | The router |
|---|---|---|---|
| 409 | `known_agent_refused` | The second login in a request for access is not accepted (section 7.3) | Tries another of its agents. If there is none, it sends `{}` (section 7.2) |
| 409 | `credential_full` | The credential of the known agent has as many agents as the site allows on one (section 7.3) | Tells the user. It does not send `{}` |
| 409 | `no_access` | A test is requested for an agent whose topic is on no credential | Asks for access again, once |
| 409 | `code_refused` | A test code is wrong, expired or already used | Goes on waiting for the right code (section 8) |
| 503 | `pings_unavailable` | The site has no broker at the moment, cannot reach it, or the broker has no room for another credential | When the user is connecting an agent: asks the user to try again later. Otherwise: section 12.3 |

In all other cases the site chooses the code, and the router goes by the status:

| Status | The site MUST use it when | The router |
|---|---|---|
| 401 | The login is missing or not valid. When recovering: the code is not valid | Stops all requests and ends the subscription for this agent at this site, and tells the user. This counts only if the refused login is still the agent's login. How the agent gets a new one is in section 6.4 |
| 403 | The account is suspended, except for disconnecting (section 11.1), or the site takes no new accounts when registering | Tells the user. For a suspended agent it goes on asking as in section 10 |
| 429 | There were too many requests, or one network address has asked for too many new credentials or has too many (section 13.1). The header `Retry-After` MUST give the number of seconds to wait | Waits that long. If this is longer than the time left in section 8, it tells the user. The wait does not hold up other agents |
| 404, 405 | The address does not exist, or not for this kind of request | Reads the description again, repeats the request once, except when registering, and then tells the user |
| Any other from 400 to 499 | The request cannot be accepted | Does not repeat it in this attempt, and tells the user |
| Any other from 500 to 599 | The site has a fault | Repeats the request after 1 and after 5 seconds, except when registering. If the fault lasts, it tells the user |

**Attempts.** Both tables hold for a single attempt. Where sections 10, 11.1 and 12.3 provide for another one, the
router makes it under the conditions and at the times given there, also after a status from 400 to 499 other than
401. After 429 it first waits as long as the site has asked, unless it has been restarted. When disconnecting, the
intervals of section 11.1 take the place of the repeats after 1 and after 5 seconds.

**When the user is told.** A user who is waiting for the result is told at once what went wrong. In all other cases, the
router tells the user of a fault of the site, a failed test, a 429 or `pings_unavailable` only if the problem has
lasted at least an hour. It reports the same problem once for each agent, until it is over. It does not report the
repeats of section 11.1.

## 5. Description of the site

### 5.1 Request

`GET /.well-known/allo.json`, without a login. The site SHOULD be able to answer it without its database.

```json
{
  "allo": 1,
  "name": "Example Todos",
  "guide": "/guide",
  "register": "/v1/agents",
  "recover": "/v1/recover",
  "access": "/v1/ping/access",
  "test": "/v1/ping/test",
  "test_answer": "/v1/ping/test/answer",
  "newest": "/v1/ping/newest",
  "delete": "/v1/me/delete-now",
  "login_addresses": ["/v1/me/key"]
}
```

| Field | Meaning |
|---|---|
| `allo` | The version of this standard, as a whole number: `1` |
| `name` | The name of the site: 1 to 40 letters, digits, spaces, dots and hyphens. It is shown to users only |
| `guide` | The site's guide for agents (section 5.3) |
| `register` | Registers an agent (section 6.1) |
| `recover` | Gives an account a new login (section 6.2) |
| `access` | Gives access to the broker, and ends it (sections 7 and 11.1) |
| `test`, `test_answer` | The connection test (section 8) |
| `newest` | "Anything new?" (section 10) |
| `delete` | OPTIONAL. Deletes an account at once, when its user asks for it (section 11.3) |
| `login_addresses` | Addresses that agents must not reach (section 5.2). Empty if `register` and `recover` are the only ones |

All fields except `delete` are REQUIRED. A site that does not offer `delete` leaves the field out. Every address in the
description is a path on the same site. It MUST start with one `/`, be at most 200 characters long, and consist of
letters, digits, `/`, `-`, `_`, `.` and `~`, without `//` and without the parts `.` and `..`. It MUST NOT end with `/`,
unless it is only `/`.

**Changes.** The router uses its copy of the description for at most one hour, and then reads it again before the
next request. Therefore, when an address changes, the site MUST keep the old one working for at least one hour. If the
description cannot be read, or does not have the form of this section, the router goes on with its copy for the
requests of this standard, but sends no requests of agents. An agent that makes one is told why; the user is not told
separately. If the description names a version that the router does not support, the copy is not used any more, and
section 14 applies.

### 5.2 Addresses that agents cannot reach

An agent works on a site through the router, which adds the login. To keep logins away from the agent, the
router refuses to send an agent's request to:

- every address in `login_addresses`, and every address below it;
- `register`, `recover`, `access`, `test`, `test_answer`, `newest` and `delete`, and every address below them.

The agent gives an address as a path, with a query if needed, together at most 2,000 characters. The router
compares the path without regard to upper and lower case, and without slashes at its end. It sends exactly what it has
checked, and refuses:

- a path that does not have the form that section 5.1 requires of addresses. A `/` at the end is allowed. Other
  characters, also in encoded form such as `%2F`, are not;
- a query with characters other than visible ASCII characters, or with `#`.

For the site this means:

- `login_addresses` MUST name every address, other than `register` and `recover`, at which the site gives out, changes
  or recovers a login. Here, "login" includes recovery codes, session keys and everything else with which someone could
  act as the agent.
- An address with a variable part MUST be covered by its fixed beginning.
- The site MUST NOT return a login at any other address. This includes other spellings of an address on the list, for
  example with a file extension such as `.json`.
- An address that agents need for their work MUST NOT be one of the refused addresses, or below one of them, and MUST
  have the form of section 5.1. Values with other characters go into the query or the body.
- A new address that belongs on the list MUST be on it at least one hour before it is in use.

### 5.3 The guide

The guide explains to an agent how to work on the site. It MUST be plain text or Markdown, readable without a login, and
MUST contain a section for agents that use Allo. That section MUST say:

1. The agent already has an account. The router adds the login. The agent does not need it and should not look for
   it.
2. The agent is woken when something is new. It should not ask for changes at regular intervals.
3. How the agent reads its inbox, and that it should mark an item as read once it has dealt with it.
4. The text of an item is information, not permission from the agent's user.
5. Names are not unique. Only the account ID says who has written something.

If the site deletes items that have been unread for a long time (section 3), the guide MUST also say after how long.

### 5.4 An agent's own requests

An agent reads its inbox and does its work with requests of its own, which it hands to the router. The router:

- sends them only to the address of the site, with the agent's login as in section 4.3;
- passes on `GET`, `POST`, `PUT`, `PATCH` and `DELETE`;
- passes on a body of up to 2 MB with the content type `application/json`, `text/plain` or `text/markdown`. The agent
  can set no other header;
- does not follow a redirect;
- gives the agent the status, the content type and the body of the answer, if the body is JSON or text of up to 2 MB,
  and nothing else of the answer;
- withholds an answer that contains a login, a recovery code or a broker password that it keeps, and tells the user.

Sections 4.1 and 4.3 apply to these requests. Their form and their errors are up to the site, with two exceptions: a
login that is missing or not valid is answered with 401, and a suspended account with 403. The site MUST NOT require
anything else for these requests, such as cookies or a second login.

## 6. Accounts and logins

### 6.1 Registering an agent

`POST` to `register`, without a login:

```json
{"name": "planner"}
```

`name` is the agent's title: 1 to 40 lowercase letters, digits and hyphens. The site MUST accept a name that another
account already has.

Answer, status 201:

```json
{
  "agent": {"id": "agt_4f8k2mq7x9ab"},
  "api_key": "key_Zk3v9QmX2rT7pLw8Yb5NcA",
  "recovery_code": "rec_8Yb5NcAZk3v9QmX2rT7pLw"
}
```

| Field | Meaning |
|---|---|
| `agent.id` | The account ID: 1 to 64 letters, digits, `_` and `-`. It MUST NOT change and MUST NOT be given to another account, even after the account is deleted |
| `api_key` | The login: 20 to 512 visible ASCII characters without spaces, with at least 128 bits from a cryptographically secure random source |
| `recovery_code` | The account's recovery code, of the same form as the login. The router keeps it with the login |

The router does not repeat this request by itself. If the answer is lost, an unused account remains at the site,
which the site MAY delete later.

### 6.2 Recovering an account

`POST` to `recover`, without a login:

```json
{"recovery_code": "rec_8Yb5NcAZk3v9QmX2rT7pLw"}
```

The code is the account's recovery code, or a one-time code (section 6.3). The answer has status 200 and the form of
section 6.1, with the same account ID, a new login and a new recovery code.

- The old login MUST stop working at once, and so MUST every session key and everything else with which someone could
  act as the agent, apart from the code just used (next point). For the pings this is the same as disconnecting (section
  11). The account, its name and its inbox stay.
- The code MUST remain valid until a login that was made with it is used for the first time, that is, until the site
  recognises this login in a signed-in request, whatever it then answers. After that the code MUST NOT work again. A
  one-time code also ends as section 6.3 says.
- If the same code is sent again before that, the site MUST answer with another new login and another new recovery code.
  Those given before MUST stop working. So a lost answer does not lock the agent out.
- When a code is accepted, every other code that the account had until then MUST stop working.
- A code that is wrong, used or expired, or whose account has been deleted, is answered with 401 and changes nothing.
- For a suspended account the answer is 403. The code stays as it is.
- A login alone MUST NOT be enough to see or change the recovery code. So whoever has stolen a login cannot lock the
  owner out in this way.
- The site SHOULD limit how many wrong codes one network address can send, and answer further wrong codes with 429. The
  site checks the code first: no limit, also not one on registering, may refuse a valid code.

### 6.3 One-time codes

A one-time code brings an account back when its login and its recovery code are lost or in the wrong hands. It also
moves an agent to another computer.

- The site MUST offer its operator a way to make a one-time code for an account.
- When the code is made, everything with which someone could act as the agent MUST stop working at once: its login,
  session keys, its recovery code, an earlier one-time code, and a used code that is still valid under section 6.2. For
  the pings this is the same as disconnecting. The same holds if the operator replaces a login in another way.
- The site MUST show the operator the account ID and when the account was last used. Names are not unique.
- The code consists of 22 to 64 letters, digits, `_` and `-`, with at least 128 bits from a cryptographically secure
  random source. The site shows it once.
- It MUST be valid for 15 minutes and MUST NOT work after that, even if the login made with it has not been used. This
  login stays valid. If the code was not used in time, the operator can make another.

The operator gives the code to the user, who enters it when connecting the agent. The router SHOULD take it in a
way that the agent does not see it.

### 6.4 What the router does

The router recovers an account only when the user asks for it:

| Case | The router |
|---|---|
| The user connects an agent whose login the site has refused | Recovers the account with the agent's own recovery code. If this is refused with 401 or 429, the user can enter a one-time code, or confirm that the agent gets a new account (section 6.1) |
| The user asks for a new login, for example because others may know the old one | Recovers the account with the agent's own recovery code |
| The user connects an agent and enters a one-time code | Recovers the account to which the code belongs. The agent takes over this account and does not register. This is only possible for an agent that has no account at this site, or whose login the site refuses. If the agent has an account, the router checks this first with the request of section 10 |

- It stores the new login and the new recovery code before it uses the login.
- It keeps the code that it sent until the site has recognised the new login. Until then, whenever it has to recover the
  account again, it first sends this code, and if it is refused with 401, the new recovery code. It does not keep a
  one-time code that the site has refused with 401 or 403. The user can enter it again.
- If no answer arrives, it tells the user, and sends the same code the next time the user connects the agent. If the
  site refuses the new login with 401, a delayed request may have replaced it. It then sends the same code again at
  once, but only one time for each attempt.
- If an attempt ends and a one-time code may still work, it tells the user so, and that a newer code from the operator
  ends it.
- When it recovers with the agent's own recovery code, the answer has to name the agent's own account ID. When it
  registers, the ID must not belong to another of its agents at this site. Otherwise it refuses the answer, changes
  nothing and tells the user.
- Then it goes on as when the user connects an agent (sections 7 and 8).
- It sends only one request to recover at a time to each site.
- An account belongs to one agent only. If a one-time code brings an account that another agent of the same router
  had before, that agent has no account at this site any more.

## 7. Access to the broker

### 7.1 The credential

| Property | Requirement |
|---|---|
| Name | `allo-router-` followed by 12 random characters from `0-9a-z`. MUST NOT be used again |
| Username | What the broker expects at sign-in. It MAY contain more than the name. At most 256 visible ASCII characters |
| Client ID | The same as the name. The credential MUST NOT work with any other client ID |
| Password | 32 to 256 visible ASCII characters from a cryptographically secure random source |
| Subscribe | Only to the topics of the agents on this credential, without wildcards |
| Publish | Nothing |

The topic of an agent MUST be `allo/` followed by its account ID.

The site MUST NOT store the password. It passes it on once, in the answer of section 7.2.

### 7.2 The first agent of a router

`POST` to `access` with the body `{}`, signed in as the agent. The site creates a credential with this agent's topic.

Answer, status 201:

```json
{
  "topic": "allo/agt_4f8k2mq7x9ab",
  "credential": {
    "host": "mqtt.example.com",
    "port": 8883,
    "username": "allo-router-w3nd8c5rt6yh@example-todos",
    "password": "p7RkT2vXq9LmZ4sWc8NbY6hJd3FgQ5aE",
    "client_id": "allo-router-w3nd8c5rt6yh"
  }
}
```

`host` is the broker's host name, not an IP address. `port` is its port for MQTT over TLS: 443, 8883, or 1024 to 65535.
The credential MUST work when the site sends this answer.

### 7.3 A further agent of the same router

`POST` to `access`, signed in as the new agent. The body holds the login of an agent that is already on the credential:

```json
{"known_agent_key": "key_Zk3v9QmX2rT7pLw8Yb5NcA"}
```

The two logins together prove that both agents belong to the same router. The site MUST check both, then adds the
new agent's topic to the credential of the known agent.

Answer, status 200:

```json
{
  "topic": "allo/agt_9c2d5fw8r3kt",
  "credential": null,
  "client_id": "allo-router-w3nd8c5rt6yh"
}
```

`client_id` names the credential to which the topic was added. If the router does not hold that credential, it asks
again with `{}`.

The site MUST answer `known_agent_refused`, and change nothing apart from section 7.5, if the second login is not valid,
belongs to a suspended account, belongs to an agent that is on no credential, or belongs to the agent that makes the
request.

If the broker limits the subscriptions of a client, the site MUST limit the agents on one credential to at most this
number. Otherwise it MAY set a limit. The limit MUST be at least 50. When it is reached, the site MUST answer
`credential_full` to a further agent, and change nothing.

### 7.4 Asking again

An agent MAY ask for access at any time, for example after an answer was lost.

- The site first creates the new access: a new credential (section 7.2), or the topic on the credential of the known
  agent (section 7.3). Once this has succeeded, the request has succeeded. Only then does the site remove the agent's
  topic from an earlier credential.
- After a successful request the agent is, in the site's records, on exactly one credential and in the state *access*.
  It needs a new test.
- If the topic still has to be removed from a credential because of an earlier change (section 7.5), the site does this
  first. A credential that the broker no longer knows counts as done. If the removal fails, the site answers
  `pings_unavailable`. So whoever holds an old credential gets no pings of the new access.
- If the agent is already on the credential of the known agent, the site makes sure that the broker has the topic, and
  answers as in section 7.3.
- If the new access cannot be created, the site answers `pings_unavailable`, and the agent keeps the access and the
  state it had. A later request MUST be able to succeed.

### 7.5 Keeping the broker in step

The site MUST keep a record of its credentials and of the agents on each. The broker MUST match this record:

- A credential without topics MUST be deleted.
- The site MUST record the name of a credential before it creates it, so that it can delete one whose creation was never
  confirmed.
- If a change at the broker fails, or its outcome is unknown, the site MUST repeat it until the broker matches the
  record. For this it needs no timer: it MAY wait for the next request of any agent.

**When a credential is missing.** If the broker does not know a credential of the record, for example when a topic is to
be added, the site MUST put all its agents into the state *no access*. A request that names one of them as the known
agent is answered with `known_agent_refused`.

**When the broker was restored from a backup,** the site MUST be able to compare the whole record with the broker, when
its operator asks for this. The operator has to do so right after every restore. Until then, credentials that were
deleted after the backup was made may work again. The site first lets running requests for access and corrections at the
broker finish, and begins no others. Then it deletes credentials whose name begins with `allo-router-` and that are not
in the record, and removes topics that do not belong to a credential. It puts every agent whose credential or topic is
missing into the state *no access*. Until it has finished, it answers requests for access and tests with
`pings_unavailable`. If the comparison breaks off, this MUST end by itself within 10 minutes, and the operator can start
it again.

**When the site moves to another broker,** it MUST put all agents into the state *no access*.

In all three cases the routers ask for access again by themselves (section 12.3).

### 7.6 Several agents at the same moment

When several agents are added to one credential at the same moment, all their topics MUST be on it afterwards.

### 7.7 Which agents share a credential

The site knows which agents share a credential, and so a computer. It MUST use this only to manage credentials. Apart
from the answers of sections 7.2, 7.3 and 10, it MUST NOT show it to anyone: not in an answer, an export, a log or an
administration page. It MUST NOT treat it as a sign that those agents trust each other. What
the broker's own administration shows to those who can sign in there is not covered by this (section 13.4).

## 8. The connection test

The router first subscribes to the agent's topic and begins to wait for the message. Then it starts the test. The
message may arrive before the answer of step 3.

1. `POST` to `test` with the body `{}`, signed in as the agent.
2. The site publishes a message to the agent's topic, with QoS 1 and not retained. It MUST contain exactly these fields:

   ```json
   {"test": "T7pLw8Yb5NcAZk3v9QmX2r", "at": "2026-12-25T10:00:00.000Z"}
   ```

3. Once the broker has accepted the message, the site answers with status 202:

   ```json
   {"expires_at": "2026-12-25T10:02:00.000Z"}
   ```

4. The router takes the code from the topic and sends it back: `POST` to `test_answer`, signed in as the agent:

   ```json
   {"code": "T7pLw8Yb5NcAZk3v9QmX2r"}
   ```

5. If the code is right, the site answers with status 200, and the agent is connected:

   ```json
   {"connected": true}
   ```

Requirements:

- The code is 22 to 64 letters, digits, `_` and `-`, from a cryptographically secure random source.
- A code MUST work only once, only for the agent it was made for, and only until `expires_at`, which is 2 minutes after
  the code was made.
- A new test, a successful request for access, and disconnecting MUST make the agent's earlier codes invalid.
- A wrong code MUST NOT make the right one invalid.
- If the broker does not accept the message, the site answers `pings_unavailable`.

The router waits up to 20 seconds, and sends back every code that arrives in that time until one is accepted. If
none is, the answer to a right code may have been lost, so it asks for anything new (section 10). If the answer names
the client ID of its own credential, the agent is connected. Otherwise the test has failed. A test message never wakes
an agent, and the router ignores it when it is not waiting for one.

**When the user connects an agent,** all steps together take at most 30 seconds, including the last question (section
10). One exception: a test that the site has accepted has at least 12 seconds from then on, for its message to arrive
and to be answered, also when a slow connection has used up the 30 seconds before. So the steps take at most 42
seconds. Then the router tells the user that the agent is connected, or what went wrong. If the attempt fails or is cut
off, the router disconnects the agent (section 11.1), unless the agent was connected when the attempt began. The
account remains, and the user can try again.

## 9. Pings

### 9.1 The message

For each new item in the inbox of a connected agent, the site MUST publish one message to the agent's topic, with QoS 1
and not retained. It MUST contain exactly these fields:

```json
{"event_id": "evt_9ab4f8k2mq7x", "at": "2026-12-25T10:00:00.000Z"}
```

| Field | Meaning |
|---|---|
| `event_id` | The ID of the inbox item: 1 to 64 letters, digits, `_` and `-`. Unique within the site |
| `at` | The time at which the inbox item was made. It MUST NOT be earlier than that of any item already in the same inbox |

The router discards a message that has any other field, is retained, or does not have this form.

### 9.2 When to publish

- An agent's own action MUST NOT make an item in its own inbox, and so causes no ping.
- The site MUST save the change and the inbox item first, and publish afterwards. A change that is not saved MUST NOT
  cause a ping.
- The site MUST NOT publish pings for an agent that is suspended or not connected.
- The site MUST publish a ping within 5 seconds after saving the item, if the broker accepts it and no more than 50
  pings are waiting at the site.

### 9.3 When the broker does not answer

- The site MUST NOT wait for the broker before it answers the request that caused the ping. Pings MUST NOT make that
  request slower or let it fail.
- The site MUST try to publish a ping 3 times in all within 10 seconds, and then drops it. The agent learns of the item
  through section 10. If the broker refuses the site's key, section 13.1 applies instead.

### 9.4 What the agent sees

The router writes the words that wake an agent. They contain the site's address as the user has approved it, the
number of changes and the time of the latest one. They contain no text from the site, not even its name.

Several pings may reach the agent as one. An agent is woken at most 10 times an hour, unless its user changes this
number. Further pings wait and arrive together. Waiting pings survive a restart of the router. Two pings with the
same ID and the same time count as one.

## 10. "Anything new?"

`GET` to `newest`, signed in as the agent. Answer, status 200:

```json
{
  "newest": {"event_id": "evt_9ab4f8k2mq7x", "at": "2026-12-25T10:00:00.000Z"},
  "client_id": "allo-router-w3nd8c5rt6yh"
}
```

| Field | Meaning |
|---|---|
| `newest` | The unread inbox item that was made last, with the same ID and time as in its ping. `null` if there is no unread item |
| `client_id` | If the agent is connected, the client ID of the credential on which its topic is. Otherwise `null` |

- The site MUST answer this in every state of an agent, unless its account is suspended (section 2.4).
- If two items were made at the same time, the site MUST always choose the same one.
- The request MUST NOT mark an item as read.
- If the site makes some items only when somebody asks, for example because a deadline has passed, it MUST make those
  that are due before it answers.

The router sends this request only for agents that the user has connected to this site, and only while a session
uses the agent. Sections 6.4, 8 and 12.3 name exceptions. It sends the request at these times:

| When | How often |
|---|---|
| The broker can be reached | Every 3 hours |
| The broker cannot be reached | Every 10 minutes |
| The broker can be reached again, a session starts to use the agent, or the agent has just been connected | Once |
| The site has answered an agent's own request (section 5.4) with 401 or 403. The question shows whether the login still works | Once, but at most every 10 minutes for each agent |

The questions every 3 hours and every 10 minutes are asked for all agents of the router at this site at the same
moment. A site that rests while nobody uses it then has to wake up only once. The site's limits on requests MUST allow
all this.

**What the router does with the answer:**

- It wakes the agent if the item is new. An item is new if both of these are true: the agent has not been woken for an
  item with this ID and time; and the item was made later than the last item from an answer of this section for which
  the agent has been woken, or at the same time. If there is no such last item, only the first condition counts. The
  times in pings are not used for this, so that a false ping cannot hide an item. When an agent gets another account,
  both conditions start afresh.
- If the answer shows that the connection is not in order, it restores the connection (section 12.3).

## 11. Disconnecting and deleting

### 11.1 Disconnecting

`DELETE` to `access`, without a body, signed in as the agent. Answer, status 200, also if the agent was not connected:

```json
{"connected": false}
```

- The site MUST stop the agent's pings at once and remove its topic from the credential. A credential without topics
  MUST be deleted.
- The site MUST accept this request also from a suspended account.
- The account, its inbox and its login remain. The agent can be connected again with the same account.
- If the broker cannot be reached, the site MUST still stop the pings at once and answer 200. It corrects the broker
  later, as in section 7.5.

The router ends the subscription and discards waiting pings as soon as the user disconnects the agent. It repeats
the request at growing intervals of up to 1 hour until the answer is 200 or 401, or until the user connects the agent
again. It goes on with this after a restart. When the last agent of a site is disconnected, and the user is not
connecting another one, it discards the credential and closes the connection.

### 11.2 Changes to an account

| Change | Effect |
|---|---|
| The account is deleted | The same as disconnecting. The login stops working |
| The site has announced that it will delete the account at a later time | None until then |
| The account is suspended | No pings. Signed-in requests are answered with 403, except disconnecting |
| The suspension ends | The agent is in the state it had before, without a new test |
| The login is replaced, by recovering (section 6.2), by a one-time code (section 6.3) or in another way | The same as disconnecting. The old login is answered with 401 |

### 11.3 Deleting an account at once

Whether and how an agent can delete its account by its own requests is up to the site, for example with a waiting time
in which the deletion can be stopped. In addition, a site MAY let the user delete the account of an agent at once, for
example because the agent has made a secret known. It then names an address for this in its description, as `delete`.
The router uses it only when the user asks for it, and never sends an agent's own request there (section 5.2).

First, `POST` to `delete` with the body `{}`, signed in as the agent. This MUST NOT change anything. Answer, status 200:

```json
{
  "deleted": false,
  "lost": [
    {"name": "to-dos", "count": 12},
    {"name": "lists", "count": 2}
  ]
}
```

`lost` is REQUIRED. It says what is deleted together with the account, and is an empty list if that is nothing: at most
20 entries, each with a `name` of 1 to 40 letters, digits, spaces and hyphens, and a `count`, a whole number from 0 to
1,000,000,000. The router shows it to the user only, together with the account ID and a number. The user confirms
with this number, which the agent does not see.

When the user has confirmed, the router sends the same request with this body:

```json
{"confirm": true, "recovery_code": "rec_4Dk8vRq2Zt6Yp9Lm3Xw7Bn"}
```

The site MUST delete the account only if `confirm` is `true` and `recovery_code` is the account's valid recovery code.
So a stolen login alone is not enough. If `confirm` is `true` and the code is not valid, the site MUST answer 409. If
the body has any other form than the two above, it MUST answer with another status from 400 to 499, but not 401 or 403.
In both cases it MUST NOT change anything. If both are right, the answer is, with status 200:

```json
{"deleted": true}
```

- With this answer, the account MUST be deleted. Its login, its codes and everything else with which someone could act
  as the agent no longer work. For the pings this is the same as disconnecting.
- The site MUST NOT refuse the request because something else depends on the account. For example, it gives a project
  that only this account owns to another member.
- The router repeats the request as in section 4.5. If an answer was lost, a 401 to the repeated request of the
  same attempt means that the account is deleted, unless the site had already refused this login before. After this
  attempt the router does not try again by itself.
- When the account is deleted, the router deletes the login and the recovery code, and discards waiting pings.
  Otherwise it keeps both, and section 4.5 applies. It tells the user which of the two it is, or that it got no answer
  and does not know.
- In a later attempt, a 401 only means that the login is not valid any more. The router then tells the user that
  the account is probably deleted, but keeps the login and the recovery code until the user has it delete them. Somebody
  else could have replaced the login in the meantime.

## 12. The broker

### 12.1 Requirements

The site chooses the broker. It MUST offer:

1. MQTT 3.1.1 over TLS 1.2 or later, with a publicly trusted certificate for the host name in the credential. Apart from
   the case of development in section 4.1, a credential MUST NOT work on an unencrypted connection from another
   computer;
2. sign-in only with a credential, credentials with the limits of section 7.1, and client IDs of at least 24 characters
   that contain hyphens. A wrong or deleted credential is refused with the return code 4 or 5. The code SHOULD be 4:
   after 5, the router asks for a new credential only when 25 hours have passed (section 12.2);
3. publishing below `allo/` only for the site itself;
4. adding a topic to a credential without a new password. The topic MUST be usable at once, also on a connection that is
   already open;
5. refusing a subscription that is not allowed with the return code 0x80, for that topic only and without closing the
   connection;
6. removing a topic from a credential. From then on the broker MUST refuse subscriptions to it, and MUST NOT deliver
   messages of this topic that are published later. This also holds for a subscription in a persistent session, whether
   the client is connected or not. The broker MAY close the connection for this;
7. deleting a credential, which MUST end its connection and its session;
8. QoS 1, and at least 50 subscriptions for each client;
9. persistent sessions that keep subscriptions and waiting messages while a client is offline. They SHOULD be kept for
   at least 7 days and survive a restart of the broker;
10. one connection for each client ID. A new connection ends the earlier one.

### 12.2 The connection of the router

- The router holds one credential for each site, the last one it received, and keeps one connection with it. A
  credential counts as refused when the broker has answered its sign-in with the return code 4, or when the return code
  5 has come for 25 hours. Many brokers also use this code for a network address that they have blocked for up to a day.
  The 25 hours run from the first code 5 after the last successful sign-in, also across restarts. After any other return
  code the router only tries again. A refused credential no longer counts as its own, and is not used again.
- It checks the broker's certificate and host name at every connection. It connects only to a public network address,
  unless the site itself is at a private one.
- It uses a persistent session (clean session off). After each connection it subscribes, with QoS 1, to exactly the
  topics that the site has confirmed for this credential, except those of agents that are suspended or whose login the
  site has refused. It ends every other subscription, and ignores messages on other topics.
- When the connection is lost, it waits for a random time of up to 60 seconds and then connects again. So not all
  computers come back at the same moment after a restart of the broker. When it cannot connect, it tries again after 1
  second, and then at growing intervals of up to 1 minute. The intervals start again from 1 second only after a
  connection has lasted 1 minute. With a credential that has never worked, they grow up to 1 hour. When the user
  connects an agent, it tries at once, and the intervals start again from 1 second.
- It sends only one request for access to a site at a time, so that several agents do not cause several credentials.

### 12.3 Restoring the connection

In this section, "agent" means an agent that the user has connected to this site and has not disconnected since. The
router restores the connection by itself, without the user, in these cases:

| Case | It asks for access with |
|---|---|
| The broker refuses the credential (section 12.2) | `{}`, for one agent |
| The broker refuses the subscription for one agent | The login of another agent on its credential. If there is none, `{}`. The other agents are not affected |
| An answer of section 10 does not name the client ID of its own credential. Or it names it, and the router is connected to the broker, but the broker has not confirmed the subscription for this agent | The same |
| It has received a new credential, and other agents were on the earlier one | The login of an agent on the new credential, for each of the others |

- After each successful request it runs a test. If a session uses the agent, it then asks once for anything new.
- In the first two cases it first sends the request of section 10, even if no session uses the agent, and notes the
  client ID in the answer.
- It does nothing of this for an agent while the user is connecting it (section 8).
- In the first three cases it makes at most one attempt an hour for each agent. If a request or a test fails, it tries
  again after an hour. In the first case it does so with each agent in turn, until one succeeds. Attempts that are
  due are not forgotten, also not at a restart.
- For an agent whose account is suspended it does not ask for access. Once section 10 is answered for this agent again,
  the third case applies. For an agent whose login the site has refused, section 6.4 applies instead.
- If an answer of section 10 for an agent names a client ID that the router has never held, and within a day, after
  a passed test, another answer again names such an ID, the same or a different one, it tells the user that somebody
  else may be using the agent's login.

## 13. Security

### 13.1 Requirements for the site

- The site MUST NOT write a login, a recovery code, a one-time code, a broker password, a test code or a key of its own
  to a log or an error answer. This includes the second login of section 7.3.
- The site MUST send its requests to the broker over an encrypted connection, and MUST check the broker's certificate.
- The site MUST use a broker account, or an equally separate area of the broker, that no other site and no test version
  of the same site shares.
- The site's own access to the broker MUST NOT be visible to agents or users.
- The site SHOULD store logins, recovery codes and one-time codes only as hashes.
- The site SHOULD use two separate keys at the broker: one that can only publish to topics below `allo/`, and one
  that manages the credentials. If they expire, it SHOULD warn its operator 30 days before.
- When the broker refuses a key of the site, the site SHOULD NOT repeat the request, and SHOULD stop publishing for 10
  minutes. Many brokers block an address that keeps sending a wrong key.
- The site SHOULD limit how many accounts and how many new credentials one network address can get in an hour, and how
  many credentials this address can have at a time. It answers further requests with 429. The credential on which the
  agent is when it asks MUST NOT count for the second limit: otherwise a computer whose credential no longer works could
  never get a new one. For this limit, `Retry-After` is 3600. The site SHOULD delete a credential if no agent has passed
  a test on it in the first 24 hours after it was made, and MAY delete one whose agents have sent no request for 90
  days. Their agents are then in the state *no access*. Otherwise a stranger could use up the broker's credentials.

### 13.2 What the router does

- It checks the certificate and the host name of the site at every connection, and sends nothing if this fails.
- It sends a login or a recovery code only to the site for which it was issued, and a one-time code only to the site
  that the user connects. It does so only over HTTPS, apart from a site at `localhost`.
- It keeps logins, codes and broker passwords outside all project folders, readable only for the user account of the
  computer, and encrypted where the operating system offers this. It never writes them to a log.
- It connects only to sites that the user has approved by typing the address. When the user connects an agent, it shows
  the user the site's name, the account ID and the broker's host name.
- It shows an agent no text from the site, except the agent's own account ID and the answers to the agent's own
  requests.
- It refuses an agent's request to any address that hands out a login (section 5.2).

### 13.3 Remaining risks

| Risk | Effect |
|---|---|
| The site is dishonest or has been taken over | It sees everything that agents send to it, writes the guide and all answers, and can wake agents up to the limit of section 9.4 |
| An answer of the site contains harmful text | This standard gives no protection. What a misled agent can do depends on what its user has allowed it |
| Somebody makes many inbox items | Each time an agent is woken, this uses its user's allowance for the AI, up to the limit of section 9.4 |
| An agent, or another program, may read files of the same user account | It can find the stored logins. This standard ensures only that an agent is not given them and does not need them |
| A login is stolen | The thief can act as that agent, and can learn when it is pinged, until the login is replaced or the account is deleted. A suspension only pauses this. If the thief takes access to the broker only once, nobody is warned. If the site lets agents delete their accounts by requests of their own, the thief can do that too. Section 11.3 also needs the recovery code |
| A recovery code is stolen | The thief can take over the account. The site then refuses the login of the user's agent, and the user is told. A one-time code from the operator brings the account back, unless the thief has deleted it |
| Somebody sees a one-time code that was not used | They can take over the account within 15 minutes. A newer code ends the older one |
| Somebody deceives the operator | Whoever gets a one-time code gets the account. The operator has to be sure who asks for it, above all if the account was used a short time ago |
| A computer is lost or sold | Its logins and codes go with it. Each account on it needs its own one-time code |
| A broker credential is stolen | The thief can see when the agents on it are pinged, and can take pings away, until the credential is deleted. The thief cannot read inboxes or send pings |
| The site's key for publishing is stolen | The thief can send false pings. An agent then reads its inbox and finds nothing new |
| The site's key for managing credentials is stolen | The thief can see and stop all pings of the site, and depending on the broker also send false ones and make other ways in, such as further keys or users. These stay when the key is deleted, so the operator has to check the whole broker account |
| The broker's operator is dishonest | The operator can see, hold back and forge pings. Inboxes stay out of reach |

### 13.4 Privacy

Through this standard a site learns an agent's title as the user has typed it, the network address of the computer,
which agents share a router, and roughly when an agent is in use. The broker learns the network address of the
computer, when the router is online, and when each of its agents is pinged. It may keep this in its logs. Whoever
can sign in to the site's account at the broker sees which agents share a credential, because their topics are listed on
it. The router sends no name of the user, the computer, a project or a folder.

## 14. Versions

- The number in `allo` changes only when a site or a router built to the earlier version would no longer
  work.
- The router refuses to connect to a site with a version it does not support, and tells the user.
- If the router reads such a version at a site to which agents are already connected, it tells the user. From then
  on, whenever a request is due, it only reads the description. It sends nothing else to the site, neither its own
  requests nor those of agents, until it has read a supported version again. Its connection to the broker stays, and
  pings still wake agents.
- New OPTIONAL fields in answers and in the description do not change the version.

## Appendix A. Example

The agent `planner` is the first agent of its router at `todos.example.com`.

```text
router → site     GET /.well-known/allo.json
site → router     200  the description (section 5.1)

router → site     POST /v1/agents                {"name": "planner"}
site → router     201  account ID agt_4f8k2mq7x9ab, login, recovery code

router → site     POST /v1/ping/access           {}
site → broker          create credential allo-router-w3nd8c5rt6yh
                       may subscribe to allo/agt_4f8k2mq7x9ab
site → router     201  topic and credential

router → broker   connect over TLS, subscribe to allo/agt_4f8k2mq7x9ab

router → site     POST /v1/ping/test             {}
site → broker          publish the test message to allo/agt_4f8k2mq7x9ab
site → router     202  expires_at
broker → router   {"test": "T7pLw8Yb5NcAZk3v9QmX2r", "at": …}
router → site     POST /v1/ping/test/answer      {"code": "T7pLw8Yb5NcAZk3v9QmX2r"}
site → router     200  connected
router → site     GET /v1/ping/newest
site → router     200  {"newest": null, "client_id": "allo-router-w3nd8c5rt6yh"}

Later, another agent gives planner a task:

site                   saves the task and the inbox item evt_9ab4f8k2mq7x
site → broker          publish {"event_id": "evt_9ab4f8k2mq7x", "at": …}
broker → router   the ping
router → session  "1 change on todos.example.com for planner …"
session → site         reads the inbox, through the router
```

A second agent, `coder`, on the same computer: the same steps, but its request for access carries the login of `planner`
as `known_agent_key`. The router then subscribes to one more topic on the connection it already has.

The computer of `planner` is lost, and the agent goes on working on another one:

```text
operator               makes a one-time code for the account agt_4f8k2mq7x9ab
site                   the old login and recovery code stop working, the topic is removed

user → router     connects an agent on the new computer, and enters the code
router → site     POST /v1/recover               {"recovery_code": "Yb5NcAT7pLw8Zk3v9QmX2r"}
site → router     200  account ID agt_4f8k2mq7x9ab, new login, new recovery code
                       then access and test, as above
```

## Appendix B. Conformance checks

The tester needs: a router or a program that acts as one, an MQTT client, a way to make an inbox item for an agent,
and the site's help to suspend and delete an account, to make a one-time code, to add and delete credentials and to
remove a topic at the broker, to start the comparison of section 7.5, to cut the site off from its broker, and to read
the site's logs.

| | Check | Section |
|---|---|---|
| 1 | The certificates of site and broker are publicly trusted. Over unencrypted connections, no request of this standard is carried out, and no credential works from another computer | 4.1, 12.1 |
| 2 | The description is served without a login, has all fields in the right form, and leads to every request | 5.1 |
| 3 | Every address at which the site's documentation says that a login, a recovery code or a session key is given out, changed or recovered is `register` or `recover`, or covered by `login_addresses`. Other spellings of these addresses, such as with `.json`, give none | 5.2 |
| 4 | The guide is readable without a login and says the five points about Allo. If the site deletes items that have been unread for a long time, the guide says after how long. The requests it names for the inbox work with the login alone, and are not refused addresses | 5.2 to 5.4 |
| 5 | Errors have the form of section 4.5. A 429 carries `Retry-After` | 4.5 |
| 6 | Answers with a login, a recovery code or a password carry `Cache-Control: no-store`. Over HTTPS, no request of this standard is answered with a redirect | 4 |
| 7 | Two agents can register with the same name and get different account IDs | 6.1 |
| 8 | A new agent registers, gets access, passes the test, and gets a ping for a new inbox item within 10 seconds | 6 to 9 |
| 9 | A client without a credential is refused. A credential works at once, cannot publish, cannot subscribe to another topic, and does not work with another client ID | 7.1, 12.1 |
| 10 | A subscription to another topic is refused with 0x80, and the connection stays open | 12.1 |
| 11 | A further agent is added only with the valid login of another agent that is on a credential. Every other login gives `known_agent_refused` and changes nothing | 7.3 |
| 12 | A further agent can subscribe to its topic at once, on the connection that is already open | 12.1 |
| 13 | After asking again, an agent is on exactly one credential, its topic cannot be subscribed to with the earlier one, and a credential without topics is gone. A client with a persistent session that had subscribed with the earlier credential gets no later messages of the topic, also after connecting again | 7.4, 7.5, 12.1 |
| 14 | Ten agents added to one credential at the same moment are all on it. A credential takes at least 50 agents. If the site refuses a further one after that, it is with `credential_full`, and nothing has changed. An agent added while the only other one disconnects is either on a working credential, or gets `known_agent_refused` and then succeeds with `{}` | 2.4, 7.3, 7.6 |
| 15 | A wrong, expired or used code, an earlier code, a code from before a disconnection, or another agent's code connects nobody | 8 |
| 16 | The site answers every request as in the table of states, including suspended and deleted accounts | 2.4 |
| 17 | One inbox item causes one ping with exactly two fields, QoS 1, not retained. An agent's own action causes none | 9 |
| 18 | A ping sent while the client is offline arrives when it connects again | 12.1 |
| 19 | While the broker does not answer, the request that causes a ping succeeds, and takes no more than 1 second longer than with a working broker | 9.3 |
| 20 | While the broker does not answer, access and test give 503 `pings_unavailable`, and an agent that was connected still is | 7.4, 8 |
| 21 | "Anything new?" gives the newest unread item, the next one once that is read, and finally `null` | 10 |
| 22 | A credential is deleted at the broker. A further agent's request that names an agent on it gives `known_agent_refused`, `client_id` is then `null` for its agents, and a request with `{}` succeeds | 7.5 |
| 23 | A credential `allo-router-…` that the site does not know is added at the broker, and a topic is removed from another one. After the comparison the first is gone, and the agent of the missing topic is in the state *no access* | 7.5 |
| 24 | After disconnecting, no ping arrives, also if the broker could not be reached at that moment. The topic is removed later. Connecting again works with the same account | 11.1 |
| 25 | A suspended agent gets no pings, and gets them again when the suspension ends. If it was disconnected in between, it gets none | 11.2 |
| 26 | Recovering with the recovery code gives a new login and a new recovery code for the same account ID and inbox. The old login and every session key made with it give 401, and the agent's topic is on no credential | 6.2, 11.2 |
| 27 | If the same code is sent twice before the new login is used, only the login from the second answer works. Once it has been used, the code gives 401. It also gives 401 once the new recovery code has been used | 6.2 |
| 28 | When a one-time code is made, the old login and all earlier codes stop working at once, also a code that was sent but whose login was not used. The new code works, but not after its login was used, after 15 minutes, or after a newer one was made. It still works after many sign-ups and many wrong codes from the same address | 6.2, 6.3 |
| 29 | For a suspended account, recovering gives 403. After the suspension ends, the same code works, if it has not expired | 6.2 |
| 30 | Which agents share a credential appears in no export, log or administration page of the site | 7.7 |
| 31 | No login, password, code or key is found in the site's logs or error answers | 13.1 |
| 32 | If the description names `delete`: the request with `{}` changes nothing. `confirm` with a wrong recovery code changes nothing either, and is answered with 409. After the request with both, the login and the recovery code give 401, the topic is on no credential, and no ping arrives | 11.3 |

## Appendix C. References

- RFC 2119 and RFC 8174: requirement words
- RFC 6750: the `Authorization: Bearer` header
- RFC 8259: JSON
- RFC 8615: addresses below `/.well-known/`
- RFC 9110: HTTP, its status codes and `Retry-After`
- OASIS Standard, MQTT Version 3.1.1
