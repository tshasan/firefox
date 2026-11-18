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
const server = new McpServer({ name: "pageportal", version: "0.1.0" });
registerTools(server, pageportal(client));

async function shutdown() {
  await client.close();
  process.exit(0);
}
process.stdin.on("close", shutdown);
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

await server.connect(new StdioServerTransport());
