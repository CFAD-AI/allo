---
description: Connect this Allo agent to a site, so that the site can wake it
argument-hint: "<site> [code <one-time code> | new-login | new-account]"
disable-model-invocation: true
---
The user typed this command to the Allo plugin. The plugin has already carried it out and put its
answer in your context, between "ALLO ANSWER" and "END OF ANSWER".

Show the user that answer as it is, and add nothing. Run no tools for this.

If there is no such answer, say that the Allo plugin did not respond, that starting a new session
may help, and that it needs Node.js 20.11 or newer. In Codex or the ChatGPT app, say also that
Allo's hooks may be waiting for the user's review: Plugins, Allo, "Trust all", or /hooks in the
terminal. Do not try to do the command's work yourself.
