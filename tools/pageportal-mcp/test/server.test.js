/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Runs the real MCP server over stdio against a fake WebDriver BiDi endpoint.
// The fake stands in for Firefox only at the protocol boundary this package
// adapts; Pageportal itself is tested in-tree.

import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { WebSocketServer } from "ws";

const SERVER = fileURLToPath(new URL("../src/server.js", import.meta.url));

const SNAPSHOT = {
  url: "https://example.com/",
  title: "Example",
  text: "Example Domain",
  elements: [{ ref: "e1", role: "link", name: "More information" }],
  markdown: 'Example Domain\n\n[e1] link "More information"',
};

function fakeFirefox() {
  const wss = new WebSocketServer({
    host: "127.0.0.1",
    port: 0,
    path: "/session",
  });
  const fake = {
    received: [],
    handlers: {},
    sessions: 0,
    url: () => `ws://127.0.0.1:${wss.address().port}/session`,
    dropAll: () => wss.clients.forEach(ws => ws.terminate()),
    close: () => new Promise(resolve => wss.close(resolve)),
  };
  wss.on("connection", ws => {
    ws.on("message", data => {
      const { id, method, params } = JSON.parse(data.toString());
      fake.received.push({ method, params });
      if (method === "session.new") {
        fake.sessions++;
        ws.send(
          JSON.stringify({
            type: "success",
            id,
            result: { sessionId: "bidi", capabilities: {} },
          })
        );
        return;
      }
      const handler = fake.handlers[method];
      const reply = handler
        ? handler(params, ws)
        : { error: "unknown command", message: method };
      if (reply === undefined) {
        return;
      }
      ws.send(
        JSON.stringify(
          reply.error
            ? { type: "error", id, error: reply.error, message: reply.message }
            : { type: "success", id, result: reply }
        )
      );
    });
  });
  return new Promise(resolve => wss.on("listening", () => resolve(fake)));
}

async function startClient(bidiUrl) {
  const client = new Client({ name: "test", version: "0" });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [SERVER],
      env: { ...process.env, FIREFOX_BIDI_URL: bidiUrl },
      stderr: "inherit",
    })
  );
  return client;
}

const textOf = result => result.content.map(c => c.text).join("");
const portalCalls = fake =>
  fake.received.filter(r => r.method.startsWith("moz:pageportal."));

describe("pageportal-mcp against a fake BiDi endpoint", () => {
  let fake;
  let client;

  before(async () => {
    fake = await fakeFirefox();
    client = await startClient(fake.url());
  });

  after(async () => {
    await client.close();
    await fake.close();
  });

  beforeEach(() => {
    fake.received = [];
    fake.handlers = {
      "moz:pageportal.open": p => ({
        sessionId: "s1",
        url: p.url,
        title: "Example",
        surface: "tab",
        identity: p.identity,
      }),
      "moz:pageportal.snapshot": () => SNAPSHOT,
    };
  });

  it("exposes exactly the ten browser tools", async () => {
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map(t => t.name).sort(), [
      "browser_act",
      "browser_close",
      "browser_find",
      "browser_navigate",
      "browser_open",
      "browser_plan",
      "browser_read",
      "browser_screenshot",
      "browser_snapshot",
      "browser_tabs",
      "browser_wait",
    ]);
    const act = tools.find(t => t.name === "browser_act");
    assert.equal(act.inputSchema.oneOf, undefined);
    assert.deepEqual(act.inputSchema.properties.action.enum, [
      "click",
      "fill",
      "select",
      "check",
      "press",
      "scroll",
    ]);
  });

  it("connects lazily, opens an isolated session by default and returns the page", async () => {
    const result = await client.callTool({
      name: "browser_open",
      arguments: { url: "https://example.com/" },
    });
    assert.equal(
      textOf(result),
      `s1 tab isolated https://example.com/ "Example"\n\n${SNAPSHOT.markdown}`
    );
    assert.equal(fake.received[0].method, "session.new");
    assert.deepEqual(portalCalls(fake), [
      {
        method: "moz:pageportal.open",
        params: { url: "https://example.com/", identity: "isolated" },
      },
      { method: "moz:pageportal.snapshot", params: { sessionId: "s1" } },
    ]);
  });

  it("exposes a compact opening and local reduction over MCP", async () => {
    fake.handlers["moz:pageportal.snapshot"] = () => ({
      url: "https://example.com/",
      text: "Item 12\nItem 21",
      elements: [],
      markdown: "Item 12\nItem 21",
    });
    const opened = await client.callTool({
      name: "browser_open",
      arguments: { url: "https://example.com/", brief: true },
    });
    assert.match(textOf(opened), /"preview"/);
    const response = await client.callTool({
      name: "browser_plan",
      arguments: { sessionId: "s1", steps: [{ lines: "Item", reduce: "sum" }] },
    });
    assert.deepEqual(JSON.parse(textOf(response)), { count: 2, value: 33 });
  });

  it("returns only what changed after an act that stays on the page", async () => {
    fake.handlers["moz:pageportal.snapshot"] = () => ({
      markdown:
        'Cart: empty\nRed mug\n\n[e1] button "Add to cart"\n[e2] link "Home"',
    });
    await client.callTool({
      name: "browser_snapshot",
      arguments: { sessionId: "s1" },
    });
    fake.handlers["moz:pageportal.act"] = () => ({
      ok: true,
      navigated: false,
      snapshot: {
        markdown:
          'Cart: 1 item\nRed mug\n\n[e1] button "Add to cart"\n[e2] link "Home"\n[e3] button "Checkout"',
      },
    });
    const changed = await client.callTool({
      name: "browser_act",
      arguments: { sessionId: "s1", action: "click", ref: "e1" },
    });
    assert.equal(
      textOf(changed),
      'clicked e1\n\nnew text:\nCart: 1 item\n\nnew or changed elements (other refs unchanged):\n[e3] button "Checkout"'
    );
    const unchanged = await client.callTool({
      name: "browser_act",
      arguments: { sessionId: "s1", action: "scroll" },
    });
    assert.equal(textOf(unchanged), "scrolled down\n\nno visible change");
  });

  it("marks only side-effect-free tools read-only", async () => {
    const { tools } = await client.listTools();
    const readOnly = tools
      .filter(t => t.annotations?.readOnlyHint)
      .map(t => t.name)
      .sort();
    assert.deepEqual(readOnly, [
      "browser_find",
      "browser_read",
      "browser_screenshot",
      "browser_snapshot",
      "browser_tabs",
      "browser_wait",
    ]);
  });

  it("returns the snapshot markdown as is", async () => {
    const result = await client.callTool({
      name: "browser_snapshot",
      arguments: { sessionId: "s1", maxTextLength: 500 },
    });
    assert.equal(textOf(result), SNAPSHOT.markdown);
    assert.deepEqual(portalCalls(fake)[0].params, {
      sessionId: "s1",
      maxTextLength: 500,
    });
  });

  it("maps flat act arguments to an ActAction and prefixes the outcome", async () => {
    fake.handlers["moz:pageportal.act"] = () => ({
      ok: true,
      navigated: true,
      snapshot: SNAPSHOT,
    });
    const result = await client.callTool({
      name: "browser_act",
      arguments: {
        sessionId: "s1",
        action: "click",
        ref: "e1",
        value: "ignored",
      },
    });
    assert.equal(
      textOf(result),
      `clicked e1, navigated\n\n${SNAPSHOT.markdown}`
    );
    assert.deepEqual(portalCalls(fake)[0].params, {
      sessionId: "s1",
      action: { action: "click", ref: "e1" },
    });
  });

  it("defaults check to checked and rejects a fill without a value before reaching Firefox", async () => {
    fake.handlers["moz:pageportal.act"] = () => ({
      ok: true,
      navigated: false,
    });
    const checked = await client.callTool({
      name: "browser_act",
      arguments: { sessionId: "s1", action: "check", ref: "e3" },
    });
    assert.equal(textOf(checked), "checked e3");
    assert.deepEqual(portalCalls(fake)[0].params.action, {
      action: "check",
      ref: "e3",
      checked: true,
    });

    const bad = await client.callTool({
      name: "browser_act",
      arguments: { sessionId: "s1", action: "fill", ref: "e3" },
    });
    assert.equal(bad.isError, true);
    assert.equal(
      textOf(bad),
      "error invalid argument: fill needs value (fix the arguments and call again)"
    );
    assert.equal(portalCalls(fake).length, 1);
  });

  it("turns a stale ref into a one-line error telling the model what to do", async () => {
    fake.handlers["moz:pageportal.act"] = () => ({
      ok: false,
      error: "stale-ref",
      message: "e9 is gone",
    });
    const result = await client.callTool({
      name: "browser_act",
      arguments: { sessionId: "s1", action: "click", ref: "e9" },
    });
    assert.equal(result.isError, true);
    assert.equal(
      textOf(result),
      "error stale-ref: e9 is gone (take a new browser_snapshot and use its refs)"
    );
  });

  it("reads by url with a title and url header", async () => {
    fake.handlers["moz:pageportal.read"] = () => ({
      url: "https://example.com/",
      title: "Example",
      text: "Body",
    });
    const result = await client.callTool({
      name: "browser_read",
      arguments: { url: "https://example.com/" },
    });
    assert.equal(textOf(result), "Example (https://example.com/)\n\nBody");
    assert.deepEqual(portalCalls(fake)[0].params, {
      url: "https://example.com/",
      identity: "isolated",
    });
  });

  it("lists sessions and found elements one per line", async () => {
    fake.handlers["moz:pageportal.list"] = () => ({
      sessions: [
        {
          sessionId: "s1",
          url: "https://a.test/",
          title: "A",
          surface: "tab",
          identity: "isolated",
        },
        {
          sessionId: "s2",
          url: "https://b.test/",
          title: "B",
          surface: "tab",
          identity: "user",
        },
      ],
    });
    fake.handlers["moz:pageportal.find"] = () => ({
      elements: [{ ref: "e4", role: "textbox", name: "Email", value: "a@b.c" }],
    });
    const tabs = await client.callTool({ name: "browser_tabs", arguments: {} });
    assert.equal(
      textOf(tabs),
      's1 tab isolated https://a.test/ "A"\ns2 tab user https://b.test/ "B"'
    );
    const found = await client.callTool({
      name: "browser_find",
      arguments: { sessionId: "s1", query: "Email" },
    });
    assert.equal(textOf(found), '[e4] textbox "Email" = "a@b.c"');
  });

  it("returns screenshots as image content", async () => {
    fake.handlers["moz:pageportal.screenshot"] = () => ({
      data: "iVBORw0KGgo=",
      width: 1,
      height: 1,
    });
    const result = await client.callTool({
      name: "browser_screenshot",
      arguments: { sessionId: "s1" },
    });
    assert.deepEqual(result.content, [
      { type: "image", data: "iVBORw0KGgo=", mimeType: "image/png" },
    ]);
  });

  it("passes BiDi errors through with a hint", async () => {
    delete fake.handlers["moz:pageportal.snapshot"];
    const result = await client.callTool({
      name: "browser_snapshot",
      arguments: { sessionId: "s1" },
    });
    assert.equal(result.isError, true);
    assert.match(
      textOf(result),
      /^error unknown command: moz:pageportal\.snapshot \(this Firefox has no Pageportal/
    );
  });

  it("reconnects with a new BiDi session after Firefox drops the connection", async () => {
    const before = fake.sessions;
    fake.dropAll();
    const result = await client.callTool({
      name: "browser_snapshot",
      arguments: { sessionId: "s1" },
    });
    assert.equal(textOf(result), SNAPSHOT.markdown);
    assert.equal(fake.sessions, before + 1);
  });

  it("resends a read-only command once when the connection drops mid-call", async () => {
    let calls = 0;
    fake.handlers["moz:pageportal.snapshot"] = (params, ws) => {
      if (++calls === 1) {
        ws.terminate();
        return undefined;
      }
      return SNAPSHOT;
    };
    const result = await client.callTool({
      name: "browser_snapshot",
      arguments: { sessionId: "s1" },
    });
    assert.equal(textOf(result), SNAPSHOT.markdown);
    assert.equal(calls, 2);
  });

  it("does not resend an action when the connection drops mid-call", async () => {
    let calls = 0;
    fake.handlers["moz:pageportal.act"] = (params, ws) => {
      calls++;
      ws.terminate();
      return undefined;
    };
    const result = await client.callTool({
      name: "browser_act",
      arguments: { sessionId: "s1", action: "click", ref: "e1" },
    });
    assert.equal(result.isError, true);
    assert.match(textOf(result), /^error connection-lost: /);
    assert.equal(calls, 1);
  });
});

describe("pageportal-mcp without Firefox", () => {
  it("explains how to turn on remote control", async () => {
    const fake = await fakeFirefox();
    const deadUrl = fake.url();
    await fake.close();
    const client = await startClient(deadUrl);
    try {
      const result = await client.callTool({
        name: "browser_tabs",
        arguments: {},
      });
      assert.equal(result.isError, true);
      const message = textOf(result);
      assert.match(
        message,
        /^error firefox-not-listening: nothing answered at ws:\/\/127\.0\.0\.1:\d+\/session/
      );
      assert.match(message, /remote\.experimental\.dynamicstart\.enabled/);
      assert.match(message, /Turn on in the Remote control toolbar panel/);
    } finally {
      await client.close();
    }
  });
});
