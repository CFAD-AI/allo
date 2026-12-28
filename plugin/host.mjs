// Which program runs the plugin: Claude Code, or Codex. The ChatGPT desktop app runs its chats with Codex too.
// Codex's own files (hooks/codex.json and codex-tools.json) start the plugin's programs with "codex" as their last word.
const codex = process.argv.length > 2 && process.argv.at(-1) === 'codex'
// Codex's terminal program refuses a line that begins with "/allo" itself, so there a command can only begin with "$".
// The ChatGPT app takes both. It tells its hooks where its Codex program is, and the terminal does not: that is how a
// hook knows the app. The tool program is told nothing, so in Codex it uses "$", which works in both places.
export const host = { codex, dollar: codex && !process.env.CODEX_APP_RUNTIME_CLI_PATH }
// Allo's own words name the commands as the user can type them here.
export const named = text => host.dollar && text ? text.replace(/(^|[^\w/$])\/allo:(?=[a-z])/g, '$1$$allo:') : text
