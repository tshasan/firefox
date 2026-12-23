/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { compact, executePlan, steps } from "./plan.js";
import { z } from "zod";
import { PortalError } from "./bidi.js";

const HINTS = {
  "stale-ref": "take a new browser_snapshot and use its refs",
  "not-interactable": "scroll to it or pick another ref from browser_snapshot",
  denied: "the user refused this in Firefox; do not retry it",
  unsupported: "try a different action",
  stopped: "the user stopped the agent; stop and ask the user",
  "connection-lost": "Firefox disconnected; call the tool again",
  "session not created":
    "ask the user to click Allow in Firefox's remote control prompt, or to disconnect the other app controlling Firefox",
  "unknown command":
    "this Firefox has no Pageportal; ask the user for a Firefox Nightly with Pageportal",
  "invalid argument": "fix the arguments and call again",
  "no such frame": "call browser_tabs for open session ids",
  "no-such-session": "call browser_tabs for open session ids",
  "invalid-argument": "fix the arguments and call again",
  disabled: "Pageportal is turned off in this Firefox; ask the user",
};

// BiDi error codes are a fixed list, so Firefox prefixes the Pageportal code
// to the message instead.
const PAGEPORTAL_CODES = new Set([
  "no-such-session",
  "unsupported",
  "denied",
  "stopped",
  "invalid-argument",
  "disabled",
]);

const sessionId = z
  .string()
  .describe("Session id from browser_open or browser_tabs, e.g. s1");
const ref = z.string().describe("e12-style ref from browser_snapshot");

function text(t) {
  return { content: [{ type: "text", text: t }] };
}

function errorResult(code, message) {
  const separator = message.indexOf(": ");
  const prefix = message.slice(0, separator);
  if (separator > 0 && PAGEPORTAL_CODES.has(prefix)) {
    code = prefix;
    message = message.slice(separator + 2);
  }
  const hint = HINTS[code];
  return {
    content: [
      {
        type: "text",
        text: `error ${code}: ${message}${hint ? ` (${hint})` : ""}`,
      },
    ],
    isError: true,
  };
}

function sessionLine(s) {
  return `${s.sessionId} ${s.surface} ${s.identity} ${s.url} "${s.title}"`;
}

// Matches the element lines of the snapshot markdown Firefox produces, so find
// results read the same as browser_snapshot.
function elementLine(e) {
  let line = `[${e.ref}] ${e.role}`;
  if (e.inputType) {
    line += ` (${e.inputType})`;
  }
  if (e.name) {
    line += ` ${JSON.stringify(e.name)}`;
  }
  if (e.context) {
    line += ` (${e.context})`;
  }
  if (e.value) {
    line += ` = ${JSON.stringify(e.value)}`;
  }
  if (e.checked) {
    line += " (checked)";
  }
  if (e.disabled) {
    line += " (disabled)";
  }
  return line;
}

const ACT_REQUIREMENTS = {
  click: ["ref"],
  fill: ["ref", "value"],
  select: ["ref", "value"],
  check: ["ref"],
  press: ["key"],
  scroll: [],
};

/**
 * Turns browser_act's flat arguments into an ActAction.
 *
 * @returns {object}
 */
export function toActAction(args) {
  const { action } = args;
  const missing = ACT_REQUIREMENTS[action].filter(k => args[k] === undefined);
  if (missing.length) {
    throw new PortalError(
      "invalid argument",
      `${action} needs ${missing.join(" and ")}`
    );
  }
  switch (action) {
    case "click":
      return { action, ref: args.ref };
    case "fill":
    case "select":
      return { action, ref: args.ref, value: args.value };
    case "check":
      return { action, ref: args.ref, checked: args.checked ?? true };
    case "press":
      return args.ref === undefined
        ? { action, key: args.key }
        : { action, key: args.key, ref: args.ref };
    case "scroll": {
      const out = { action };
      if (args.ref !== undefined) {
        out.ref = args.ref;
      }
      if (args.direction !== undefined) {
        out.direction = args.direction;
      }
      return out;
    }
  }
  throw new PortalError("invalid argument", `unknown action ${action}`);
}

function actOutcome(a) {
  switch (a.action) {
    case "click":
      return `clicked ${a.ref}`;
    case "fill":
      return `filled ${a.ref}`;
    case "select":
      return `selected "${a.value}" in ${a.ref}`;
    case "check":
      return `${a.checked ? "checked" : "unchecked"} ${a.ref}`;
    case "press":
      return a.ref ? `pressed ${a.key} on ${a.ref}` : `pressed ${a.key}`;
    case "scroll":
      return `scrolled ${a.direction ?? "down"}${a.ref ? ` to ${a.ref}` : ""}`;
  }
  return a.action;
}

const listOf = (result, key) =>
  Array.isArray(result) ? result : (result?.[key] ?? []);

// Page text sent with a newly loaded page; browser_read has the rest.
const PAGE_TEXT_LIMIT = 4000;
const CHANGED_TEXT_LIMIT = 2000;

/**
 * @param {string} markdown - Firefox's snapshot markdown: page text, a blank
 *   line, then one `[e12] ...` line per element.
 */
function splitSnapshot(markdown) {
  const lines = markdown.split("\n");
  const first = lines.findIndex(line => /^\[e\d+\] /.test(line));
  return first === -1
    ? { text: lines, elements: [] }
    : { text: lines.slice(0, first), elements: lines.slice(first) };
}

function capText(lines, limit, hint) {
  let out = "";
  for (const line of lines) {
    if (out.length + line.length > limit) {
      return `${out}… ${hint}\n`;
    }
    out += `${line}\n`;
  }
  return out;
}

function pageText(snapshot) {
  const { text, elements } = splitSnapshot(snapshot.markdown);
  return (
    capText(
      text,
      PAGE_TEXT_LIMIT,
      "page text cut; browser_read has all of it"
    ) + elements.join("\n")
  );
}

/**
 * What changed since the session's previous snapshot, which the model already
 * has, so an action that stays on the page costs a few lines, not the page.
 */
function pageChanges(previous, snapshot) {
  const before = splitSnapshot(previous.markdown);
  const after = splitSnapshot(snapshot.markdown);
  const oldText = new Set(before.text);
  const oldElements = new Set(before.elements);
  const addedText = after.text.filter(
    line => line.trim() && !oldText.has(line)
  );
  const changed = after.elements.filter(line => !oldElements.has(line));
  if (!addedText.length && !changed.length) {
    return "no visible change";
  }
  let out = "";
  if (addedText.length) {
    out += `new text:\n${capText(addedText, CHANGED_TEXT_LIMIT, "more; use browser_read")}`;
  }
  if (changed.length) {
    out += `${out ? "\n" : ""}new or changed elements (other refs unchanged):\n${changed.join("\n")}`;
  }
  return out.trimEnd();
}

/**
 * @param {import("@modelcontextprotocol/sdk/server/mcp.js").McpServer} server
 * @param {ReturnType<import("./pageportal.js").pageportal>} call
 */
export function registerTools(server, call) {
  /** @type {Map<string, {markdown: string}>} */
  const lastSnapshots = new Map();
  const remember = (sessionId, snapshot) => {
    lastSnapshots.set(sessionId, snapshot);
    return snapshot;
  };
  const withPage = async info => {
    const snapshot = remember(
      info.sessionId,
      await call("snapshot", { sessionId: info.sessionId })
    );
    return `${sessionLine(info)}\n\n${pageText(snapshot)}`;
  };
  const READ_ONLY = { readOnlyHint: true };
  const tool = (name, description, inputSchema, run, annotations = {}) =>
    server.registerTool(
      name,
      { description, inputSchema, annotations },
      async args => {
        try {
          return await run(args);
        } catch (e) {
          if (e instanceof PortalError) {
            return errorResult(e.code, e.message);
          }
          return errorResult("internal", e.message);
        }
      }
    );

  tool(
    "browser_open",
    'Open a URL in a Firefox tab and return its session id, page text and e12-style element refs for browser_act. Example: {"url":"https://example.com"}',
    {
      url: z.string().describe("Absolute URL"),
      brief: z
        .boolean()
        .optional()
        .describe(
          "Return a partial view of up to 20 controls and 800 characters."
        ),
      surface: z
        .enum(["tab", "hidden"])
        .optional()
        .describe(
          "tab: a tab the user can see (default). hidden: invisible, read-only"
        ),
      identity: z
        .enum(["isolated", "user"])
        .optional()
        .describe(
          "isolated: no cookies or logins (default). user: the user's cookies and logins; Firefox asks the user first"
        ),
    },
    async ({ url, surface, identity = "isolated", brief }) => {
      const params = { url, identity };
      if (surface) {
        params.surface = surface;
      }
      const info = await call("open", params);
      if (brief && surface !== "hidden") {
        const snapshot = await call("snapshot", { sessionId: info.sessionId });
        return text(
          sessionLine(info) + "\n" + JSON.stringify(compact(snapshot))
        );
      }
      return text(
        surface === "hidden" ? sessionLine(info) : await withPage(info)
      );
    }
  );

  tool(
    "browser_read",
    'Read the text of a web page. Cheapest way to read articles and docs. Pass sessionId for an open page, or url to read without opening a tab. Example: {"url":"https://en.wikipedia.org/wiki/Firefox"}',
    {
      sessionId: sessionId.optional(),
      url: z
        .string()
        .optional()
        .describe("Absolute URL, when there is no sessionId"),
      identity: z
        .enum(["isolated", "user"])
        .optional()
        .describe(
          "With url: isolated (default) or user (the user's cookies; Firefox asks first)"
        ),
      justViewport: z
        .boolean()
        .optional()
        .describe("Only text currently on screen"),
    },
    async ({ sessionId, url, identity = "isolated", justViewport }) => {
      if (!sessionId === !url) {
        throw new PortalError(
          "invalid argument",
          "pass either sessionId or url"
        );
      }
      const params = sessionId ? { sessionId } : { url, identity };
      if (justViewport !== undefined) {
        params.justViewport = justViewport;
      }
      const r = await call("read", params);
      return text(`${r.title} (${r.url})\n\n${r.text}`);
    },
    READ_ONLY
  );

  tool(
    "browser_snapshot",
    'Snapshot an open page: its text and interactive elements as e12-style refs for browser_act. Example: {"sessionId":"s1"}',
    {
      sessionId,
      maxTextLength: z
        .number()
        .int()
        .positive()
        .optional()
        .describe("Cut the page text to about this many characters"),
      justViewport: z
        .boolean()
        .optional()
        .describe("Only what is currently on screen"),
    },
    async args =>
      text(remember(args.sessionId, await call("snapshot", args)).markdown),
    READ_ONLY
  );

  tool(
    "browser_plan",
    "Run up to five ordered steps locally. inspect previews the page, collect lists controls by role, extract returns nearby literal text, verify stops on missing evidence or text present before a click. Only the final result is returned. Use retry only for explicitly safe, repeatable clicks. Each retry clicks the named button up to three times. Line reductions cover extracted text only, one decimal value per line.",
    {
      sessionId,
      steps,
      concise: z
        .boolean()
        .optional()
        .describe(
          "Return changed lines after a click, or a compact preview after navigation."
        ),
    },
    async args => {
      lastSnapshots.delete(args.sessionId);
      const { result } = await executePlan(
        (verb, params) => call(verb, { sessionId: args.sessionId, ...params }),
        args.steps,
        undefined,
        args.concise
      );
      return text(JSON.stringify(result));
    }
  );

  tool(
    "browser_find",
    'Find interactive elements by their text; cheaper than browser_snapshot on big pages. Returns e12-style refs for browser_act. Example: {"sessionId":"s1","query":"Sign in","role":"button"}',
    {
      sessionId,
      query: z.string().describe("Text to look for in element names"),
      role: z
        .string()
        .optional()
        .describe("Only this role, e.g. button, link, textbox, checkbox"),
    },
    async args => {
      const elements = listOf(await call("find", args), "elements");
      return text(
        elements.length ? elements.map(elementLine).join("\n") : "no matches"
      );
    },
    READ_ONLY
  );

  tool(
    "browser_act",
    'Click, type or press keys on a page using e12-style refs. Returns the outcome and what changed on the page, or the new page after a navigation. Example: {"sessionId":"s1","action":"fill","ref":"e12","value":"hello"}',
    {
      sessionId,
      action: z
        .enum(["click", "fill", "select", "check", "press", "scroll"])
        .describe(
          "click, fill (type into a field), select (pick an option), check (checkbox), press (a key), scroll"
        ),
      ref: ref
        .optional()
        .describe(
          "e12-style ref from browser_snapshot. Needed for click, fill, select, check"
        ),
      value: z
        .string()
        .optional()
        .describe("Text for fill, or the option for select"),
      key: z
        .string()
        .optional()
        .describe("Key for press, e.g. Enter, Tab, Escape"),
      checked: z
        .boolean()
        .optional()
        .describe("For check: true to check (default), false to uncheck"),
      direction: z
        .enum(["up", "down"])
        .optional()
        .describe("For scroll (default down)"),
    },
    async args => {
      const action = toActAction(args);
      const r = await call("act", { sessionId: args.sessionId, action });
      if (!r.ok) {
        return errorResult(r.error, r.message);
      }
      const outcome = actOutcome(action) + (r.navigated ? ", navigated" : "");
      if (!r.snapshot?.markdown) {
        return text(outcome);
      }
      const previous = lastSnapshots.get(args.sessionId);
      remember(args.sessionId, r.snapshot);
      return text(
        `${outcome}\n\n${
          previous && !r.navigated
            ? pageChanges(previous, r.snapshot)
            : pageText(r.snapshot)
        }`
      );
    }
  );

  tool(
    "browser_wait",
    'Wait for the page to finish loading after an action. Example: {"sessionId":"s1","timeoutMs":5000}',
    {
      sessionId,
      timeoutMs: z
        .number()
        .int()
        .positive()
        .optional()
        .describe("Give up after this many milliseconds"),
    },
    async args => text((await call("wait", args)).status),
    READ_ONLY
  );

  tool(
    "browser_tabs",
    'List open sessions, one per line: sessionId surface identity url "title". Example: {}',
    {},
    async () => {
      const sessions = listOf(await call("list"), "sessions");
      return text(
        sessions.length ? sessions.map(sessionLine).join("\n") : "no sessions"
      );
    },
    READ_ONLY
  );

  tool(
    "browser_navigate",
    'Navigate an open session to a new URL; returns the new page like browser_open. Example: {"sessionId":"s1","url":"https://example.com/login"}',
    {
      sessionId,
      url: z.string().describe("Absolute URL"),
    },
    async args => {
      const r = await call("navigate", args);
      return text(
        await withPage(
          r?.sessionId ? r : { ...args, sessionId: args.sessionId }
        )
      );
    }
  );

  tool(
    "browser_screenshot",
    'Screenshot the visible page as a PNG. Use browser_snapshot instead unless layout or images matter. Example: {"sessionId":"s1"}',
    { sessionId },
    async args => {
      const r = await call("screenshot", args);
      return {
        content: [{ type: "image", data: r.data, mimeType: "image/png" }],
      };
    },
    READ_ONLY
  );

  tool(
    "browser_close",
    'Close a session when done with it. Example: {"sessionId":"s1"}',
    { sessionId },
    async args => {
      await call("close", args);
      lastSnapshots.delete(args.sessionId);
      return text(`closed ${args.sessionId}`);
    }
  );
}
