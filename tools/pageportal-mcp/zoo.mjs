// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.

import process from "node:process";
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { once } from "node:events";
import { setTimeout as sleep } from "node:timers/promises";
import { executePlan } from "./src/plan.js";
import { BidiClient } from "./src/bidi.js";
import { pageportal } from "./src/pageportal.js";

const [root, binary, ...ids] = process.argv.slice(2);
if (!binary) {
  throw Error("Usage: node zoo.mjs ZOO_SITES FIREFOX [task ...]");
}
// The CLI explicitly loads code from the local Zoo checkout supplied by the operator.
// eslint-disable-next-line no-unsanitized/method
const load = path => import(pathToFileURL(resolve(root, path)));
const { startPagesServer } = await load("server.mjs");
const { webTasks } = await load("eval/tasks/web.mjs");

async function handbook(call) {
  const { passages } = await call("snapshot", {
    query: "field audit logs retained",
  });
  const hit = passages
    .join("\n")
    .match(/field audit logs must be retained for (\d+) years/i);
  return { retentionYears: hit ? Number(hit[1]) : null };
}

async function report(call) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const query = attempt ? "Retry" : "Load Report";
    const { elements } = await call("find", {
      query,
      contextual: true,
      role: "button",
    });
    const button = elements.find(item => item.name === query && !item.disabled);
    if (!button) {
      throw Error("Missing button: " + query);
    }
    const result = await call("act", {
      action: { action: "click", ref: button.ref },
    });
    if (!result.ok) {
      throw Error(result.message);
    }
    for (let poll = 0; poll < 30; poll++) {
      const snap = await call("snapshot");
      const hit = snap.text.match(/total revenue\s*\$([\d,.]+)/i);
      if (hit) {
        return { q3Revenue: Number(hit[1].replaceAll(",", "")) };
      }
      if (snap.elements.some(item => item.name === "Retry" && !item.disabled)) {
        break;
      }
      await sleep(100);
    }
  }
  throw Error("Retry budget exhausted");
}

async function reportPlan(call) {
  const page = await call("snapshot", {});
  const button = page.elements.find(e => e.name === "Load Report");
  const { result } = await executePlan(
    call,
    [
      { click: button.ref },
      { retry: "Retry", until: "Total revenue" },
      { verify: "Total revenue" },
      { extract: "Total revenue" },
    ],
    page,
    true
  );
  const hit = result.excerpt?.match(/total revenue\s*\$([\d,.]+)/i);
  return { q3Revenue: hit ? Number(hit[1].replaceAll(",", "")) : null };
}

const strategy = process.env.PP_STRATEGY;
const agent = strategy ? await import("./zoo/zoo-agent.mjs") : null;
const drivers = new Map([
  ["handbook", handbook],
  ["flaky-retry", process.env.PP_PLAN_SMOKE === "1" ? reportPlan : report],
]);
async function run(portal, id) {
  const pages = await startPagesServer({
    seed: "pageportal",
    host: "127.0.0.1",
  });
  let sessionId;
  try {
    const task = (await webTasks(pages.url)).find(t => t.id === id);
    const url = new URL(
      task.ask.match(/https?:\/\/\S+/)[0].replace(/[.,;:]$/, "")
    );
    if (url.origin !== pages.url) {
      throw Error("Expected a local task");
    }
    ({ sessionId } = await portal("open", {
      url: url.href,
      identity: "isolated",
      surface: "tab",
    }));
    const call = (verb, args = {}) => portal(verb, { sessionId, ...args });
    const fields = agent
      ? await agent.solve(task, call, strategy)
      : await drivers.get(id)(call);
    return await task.validate(JSON.stringify(fields), { pages }, fields);
  } finally {
    try {
      if (sessionId) {
        await portal("close", { sessionId });
      }
    } finally {
      await pages.close();
    }
  }
}

const profile = await mkdtemp(join(tmpdir(), "pp-zoo-"));
await writeFile(
  join(profile, "user.js"),
  'user_pref("browser.pageportal.enabled", true);\nuser_pref("browser.tabs.groups.enabled", true);\n'
);
const child = spawn(
  resolve(binary),
  [
    "-headless",
    "-no-remote",
    "-profile",
    profile,
    "--remote-debugging-port",
    "0",
    "about:blank",
  ],
  { stdio: ["ignore", "ignore", "pipe"] }
);
const exited = once(child, "exit");
let client;
try {
  const endpoint = await new Promise((res, rej) => {
    const timeout = setTimeout(
      () => rej(Error("Firefox startup timeout")),
      20000
    );
    timeout.unref();
    exited.then(() => rej(Error("Firefox exited")), rej);
    child.stderr.on("data", chunk => {
      const port = String(chunk).match(
        /WebDriver BiDi listening on ws:\/\/[^:]+:(\d+)/
      )?.[1];
      if (port) {
        res("ws://127.0.0.1:" + port + "/session");
      }
    });
  });
  client = new BidiClient(async () => [endpoint]);
  const portal = pageportal(client);
  for (const id of ids.length ? ids : (agent?.tasks ?? drivers.keys())) {
    if (!(agent ? agent.tasks.includes(id) : drivers.has(id))) {
      throw Error("Unknown driver: " + id);
    }
    try {
      const verdict = await run(portal, id);
      process.stdout.write(
        JSON.stringify({ id, strategy, ...agent?.metrics, ...verdict }) + "\n"
      );
      if (!verdict.pass) {
        process.exitCode = 1;
      }
    } catch (error) {
      console.error(id, error);
      process.exitCode = 1;
    }
  }
} finally {
  agent?.stopModel();
  await client?.close();
  child.kill();
  await exited;
  await rm(profile, { recursive: true, force: true });
}
