# pageportal-mcp

An MCP server that lets any agent harness browse the web with the user's
Firefox through Pageportal. It speaks MCP over stdio to the harness and
WebDriver BiDi to Firefox.

## Install

Needs Node.js 20 or newer.

```sh
cd tools/pageportal-mcp
npm install
npm link   # optional: puts `pageportal-mcp` on your PATH
```

The snippets below run `node /path/to/firefox/tools/pageportal-mcp/src/server.js`;
after `npm link` you can use `pageportal-mcp` as the command instead.

## Turn on remote control in Firefox

1. In `about:config`, set `remote.experimental.dynamicstart.enabled` to `true`.
2. Open the **Remote control** toolbar button and click **Turn on**.
3. On the first tool call Firefox asks "Allow remote control?". Click Allow.

Only one app can control Firefox at a time. If another remote control client
is connected, the first tool call fails with `session not created`.

## Finding Firefox

The server connects on the first tool call and tries, in order:

1. `FIREFOX_BIDI_URL`, e.g. `ws://127.0.0.1:9222/session`. Nothing else is tried.
2. `WebDriverBiDiServer.json`, which Firefox writes into its profile directory
   while remote control is on. `FIREFOX_PROFILE` points at a profile directory
   to check first; the default profile folders for your OS are scanned too.
3. `ws://127.0.0.1:9222/session`, Firefox's default port.

## Harness configuration

### Claude Code

```sh
claude mcp add pageportal -- node /path/to/firefox/tools/pageportal-mcp/src/server.js
```

### opencode

`opencode.json`:

```json
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "pageportal": {
      "type": "local",
      "command": ["node", "/path/to/firefox/tools/pageportal-mcp/src/server.js"],
      "enabled": true
    }
  }
}
```

### Codex

`~/.codex/config.toml`:

```toml
[mcp_servers.pageportal]
command = "node"
args = ["/path/to/firefox/tools/pageportal-mcp/src/server.js"]
```

### Cursor

`~/.cursor/mcp.json` or `.cursor/mcp.json` in a project:

```json
{
  "mcpServers": {
    "pageportal": {
      "command": "node",
      "args": ["/path/to/firefox/tools/pageportal-mcp/src/server.js"]
    }
  }
}
```

To set `FIREFOX_BIDI_URL` or `FIREFOX_PROFILE`, use your harness's `env` option
for the server.

## Tools

| Tool | Does |
| --- | --- |
| `browser_open` | Open a URL, get a session id |
| `browser_read` | Readable text of a session or of a URL |
| `browser_snapshot` | Page text plus interactive elements as `e12` refs |
| `browser_find` | Interactive elements matching some text |
| `browser_plan` | Run up to five ordered steps and return the final observation |
| `browser_act` | click, fill, select, check, press, scroll |
| `browser_wait` | Wait for the page to settle |
| `browser_tabs` | List sessions |
| `browser_navigate` | Load a URL in a session |
| `browser_screenshot` | PNG of the page or one element |
| `browser_close` | Close a session |

## Identity

`browser_open` and `browser_read` take an `identity`:

- `isolated` (default): the page gets none of the user's cookies or logins.
- `user`: the page sees the user's cookies and logins, as if the user had opened
  it. Firefox asks the user to allow this before the page loads, so the call
  waits until they answer and fails with `denied` if they refuse.

## Development

```sh
npm test
```

The test runs the server over stdio against a fake WebDriver BiDi endpoint. The
Pageportal command names live in `src/pageportal.js` only.

## Local plans

Use `brief: true` on `browser_open` for a preview. Use `browser_plan` to
combine related operations. For example, after checking that `e12` loads a
report and is safe to retry, send the following arguments.

```json
{
  "sessionId": "s1",
  "concise": true,
  "steps": [
    {"click": "e12"},
    {"retry": "Retry", "until": "Total revenue"},
    {"verify": "Total revenue"},
    {"extract": "Total revenue"}
  ]
}
```

A failed step stops the plan. Earlier actions are not rolled back. Inspect
the new document before clicking again after navigation. The executor checks
a 15-second deadline between commands and allows up to 32 commands.

- `inspect` previews the page. `collect` filters controls in the snapshot by role.
- `extract` returns nearby text. `verify` refreshes the snapshot and checks for
  literal text. After a click, verification fails if the text was already
  present. This does not prove a backend transaction completed.
- `lines` matches extracted lines. Numeric reductions require one decimal
  amount per matching line. A line may differ from a table row.

See [Zoo evaluation](zoo/README.md) for the local benchmark.
