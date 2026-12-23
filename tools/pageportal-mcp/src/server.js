#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { BidiClient } from "./bidi.js";
import { pageportal } from "./pageportal.js";
import { registerTools } from "./tools.js";

const client = new BidiClient();
const INSTRUCTIONS = `Drive the user's Firefox: open web pages, read them, and click, type and submit forms on them. Use these browser_* tools for any web browsing, reading a URL, testing a local web app (localhost is allowed), or completing a task on a website.

Workflow:
- To only read a page, call browser_read with a url; it is the cheapest.
- To interact, call browser_open; it returns a session id, the page text and elements as [e12] refs. Act with browser_act using those refs. Each act returns only what changed, or the new page after a navigation; earlier refs stay valid until the page navigates.
- On big pages, use browser_find to get refs instead of a new browser_snapshot.
- Use browser_plan for compact observations, local line calculations or a click followed by a wait. Only retry a safe read operation.
- Call browser_close when done.

Sessions default to an isolated identity with no cookies or logins. Only pass identity "user" when the task needs the user's logged-in accounts; Firefox then asks the user to allow it. If a call returns "denied" or "stopped", stop and tell the user instead of retrying.`;

const server = new McpServer(
  { name: "pageportal", version: "0.1.0" },
  { instructions: INSTRUCTIONS }
);
registerTools(server, pageportal(client));

async function shutdown() {
  await client.close();
  process.exit(0);
}
process.stdin.on("close", shutdown);
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

await server.connect(new StdioServerTransport());
