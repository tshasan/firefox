/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * The agent tab tools: the model opens pages in its own isolated tabs through
 * Pageportal and acts on them.
 *
 * @import { ChatConversation } from "moz-src:///browser/components/aiwindow/ui/modules/ChatConversation.sys.mjs"
 * @import { ActAction, Snapshot } from "moz-src:///toolkit/components/pageportal/PagePortal.d.ts"
 */

import { isAllowedURLProtocol } from "moz-src:///browser/components/aiwindow/models/SecurityProperties.sys.mjs";
import { sanitizeUntrustedContent } from "moz-src:///browser/components/aiwindow/models/ChatUtils.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  elementLine: "resource://gre/actors/PagePortalSnapshotChild.sys.mjs",
  GetPageContent: "moz-src:///browser/components/aiwindow/models/Tools.sys.mjs",
  PagePortal: "moz-src:///toolkit/components/pageportal/PagePortal.sys.mjs",
  PagePortalError:
    "moz-src:///toolkit/components/pageportal/PagePortal.sys.mjs",
  PagePortalGate:
    "moz-src:///toolkit/components/pageportal/PagePortalGate.sys.mjs",
});

// Page text sent with a newly loaded page. The element lines are already
// capped by Pageportal.
const PAGE_TEXT_LIMIT = 4000;
const CHANGED_TEXT_LIMIT = 2000;

const HINTS = {
  "stale-ref":
    "the page changed; use a ref from the latest result or find_in_agent_tab",
  "not-interactable": "scroll to it or pick another ref",
  denied: "the user refused this in Firefox; do not retry it",
  unsupported: "try a different action",
  stopped: "the user stopped the agent; stop and ask the user",
  "no-such-session": "open the page again with open_agent_tab",
  "invalid-argument": "fix the arguments and call again",
  disabled: "acting on pages is turned off in Firefox; tell the user",
  blocked: "do not retry; tell the user",
};

/**
 * The sessions each conversation opened, with the snapshot the model last saw
 * of each. A conversation can only use its own sessions, so the model never
 * reaches tabs it did not open.
 *
 * @type {WeakMap<ChatConversation, Map<string, Snapshot | null>>}
 */
const conversationSessions = new WeakMap();

/**
 * @param {ChatConversation} conversation
 * @returns {Map<string, Snapshot | null>}
 */
function sessionsOf(conversation) {
  let sessions = conversationSessions.get(conversation);
  if (!sessions) {
    sessions = new Map();
    conversationSessions.set(conversation, sessions);
  }
  return sessions;
}

/**
 * @param {string} code
 * @param {string} message
 * @returns {string}
 */
function errorLine(code, message) {
  const hint = HINTS[code];
  return `error ${code}: ${message}${hint ? ` (${hint})` : ""}`;
}

/**
 * @param {ChatConversation} conversation
 * @param {unknown} sessionId
 * @returns {string | null} The error for the model when the conversation did
 *   not open this session.
 */
function unknownSession(conversation, sessionId) {
  if (sessionsOf(conversation).has(sessionId)) {
    return null;
  }
  return errorLine(
    "no-such-session",
    `No agent tab ${sessionId} in this conversation.`
  );
}

/**
 * Runs a Pageportal call, turning its errors into a line for the model.
 *
 * @param {() => Promise<string>} fn
 * @returns {Promise<string>}
 */
async function reportingErrors(fn) {
  try {
    return await fn();
  } catch (error) {
    if (error instanceof lazy.PagePortalError) {
      return errorLine(error.code, error.message);
    }
    throw error;
  }
}

/**
 * @param {string} markdown - Pageportal's snapshot markdown: page text, a
 *   blank line, then one `[e12] ...` line per element.
 * @returns {{ text: string[], elements: string[] }}
 */
function splitSnapshot(markdown) {
  const lines = markdown.split("\n");
  const first = lines.findIndex(line => /^\[e\d+\] /.test(line));
  return first === -1
    ? { text: lines, elements: [] }
    : { text: lines.slice(0, first), elements: lines.slice(first) };
}

/**
 * @param {string[]} lines
 * @param {number} limit
 * @returns {string}
 */
function capText(lines, limit) {
  let out = "";
  for (const line of lines) {
    if (out.length + line.length > limit) {
      return `${out}… (text cut)\n`;
    }
    out += `${line}\n`;
  }
  return out;
}

/**
 * @param {Snapshot} snapshot
 * @returns {string}
 */
function pageText(snapshot) {
  const { text, elements } = splitSnapshot(snapshot.markdown);
  return capText(text, PAGE_TEXT_LIMIT) + elements.join("\n");
}

/**
 * @param {Snapshot} snapshot
 * @returns {string}
 */
function focusedPage(snapshot) {
  const controls = snapshot.focusedElements?.map(lazy.elementLine) ?? [];
  const passages =
    snapshot.passages?.map(
      text => `Untrusted webpage excerpt: ${JSON.stringify(text)}`
    ) ?? [];
  return [...passages, ...controls].join("\n");
}

/**
 * What changed since the snapshot the model already has, so an action that
 * stays on the page costs a few lines rather than the whole page again.
 *
 * @param {Snapshot} previous
 * @param {Snapshot} snapshot
 * @returns {string}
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
    out += `new text:\n${capText(addedText, CHANGED_TEXT_LIMIT)}`;
  }
  if (changed.length) {
    out += `${out ? "\n" : ""}new or changed elements (other refs unchanged):\n${changed.join("\n")}`;
  }
  return out.trimEnd();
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
 * @param {object} params - act_in_agent_tab's arguments.
 * @returns {ActAction | string} The action, or what is wrong with the
 *   arguments.
 */
function toActAction(params) {
  const { action, ref, value, key, checked, direction } = params;
  const required = ACT_REQUIREMENTS[action];
  if (!required) {
    return `Unknown action ${action}.`;
  }
  const missing = required.filter(name => params[name] === undefined);
  if (missing.length) {
    return `${action} needs ${missing.join(" and ")}.`;
  }
  switch (action) {
    case "click":
      return { action, ref };
    case "fill":
    case "select":
      return { action, ref, value: String(value) };
    case "check":
      return { action, ref, checked: checked ?? true };
    case "press":
      return ref === undefined ? { action, key } : { action, key, ref };
    default:
      return {
        action: "scroll",
        ...(ref === undefined ? {} : { ref }),
        ...(direction === undefined ? {} : { direction }),
      };
  }
}

/**
 * @param {ActAction} action
 * @returns {string}
 */
function actOutcome(action) {
  switch (action.action) {
    case "click":
      return `clicked ${action.ref}`;
    case "fill":
      return `filled ${action.ref}`;
    case "select":
      return `selected "${action.value}" in ${action.ref}`;
    case "check":
      return `${action.checked ? "checked" : "unchecked"} ${action.ref}`;
    case "press":
      return action.ref
        ? `pressed ${action.key} on ${action.ref}`
        : `pressed ${action.key}`;
    default:
      return `scrolled ${action.direction ?? "down"}${action.ref ? ` to ${action.ref}` : ""}`;
  }
}

/**
 * Tool entrypoint for open_agent_tab.
 *
 * @param {object} params
 * @param {string} params.url
 * @param {string} [params.query] - Target words for the opening view.
 * @param {ChatConversation} conversation
 * @param {BrowsingContext} [browsingContext] - The chat's, so the tab opens in
 *   the window the user is chatting in.
 * @returns {Promise<string>}
 */
export async function openAgentTab(
  { url, query },
  conversation,
  browsingContext
) {
  if (typeof url !== "string" || !url) {
    return errorLine("invalid-argument", "A url is required.");
  }
  // Loading a URL is a request the model chose, so it follows get_page_content's
  // rule for headless fetches. The isolated identity does not help here: a
  // prompt injection exfiltrates through the URL, not through cookies.
  if (
    isAllowedURLProtocol(url) &&
    !lazy.GetPageContent.isContentAllowed(url, conversation)
  ) {
    return errorLine(
      "blocked",
      `Opening ${url} is not allowed because of untrusted and private content in the conversation.`
    );
  }
  return reportingErrors(async () => {
    const { sessionId } = await lazy.PagePortal.open({
      url,
      identity: "isolated",
      window: browsingContext?.topChromeWindow,
    });
    const sessions = sessionsOf(conversation);
    sessions.set(sessionId, null);
    const focus =
      typeof query === "string" && query.trim() ? { query } : undefined;
    const snapshot = await lazy.PagePortal.snapshot(sessionId, { focus });
    sessions.set(sessionId, snapshot);
    conversation.securityProperties.setUntrustedInput();
    const view = snapshot.focusedElements?.length
      ? "Partial view. Use find_in_agent_tab for more context.\n" +
        focusedPage(snapshot)
      : pageText(snapshot);
    return `Agent tab ${sessionId}: ${sanitizeUntrustedContent(snapshot.title)} (${snapshot.url})\n\n${view}`;
  });
}

/**
 * Tool entrypoint for find_in_agent_tab.
 *
 * @param {object} params
 * @param {string} params.session_id
 * @param {string} params.query
 * @param {boolean} [params.include_text] - Include matching page passages.
 * @param {string} [params.role]
 * @param {ChatConversation} conversation
 * @returns {Promise<string>}
 */
export async function findInAgentTab(
  { session_id, query, role, include_text },
  conversation
) {
  const unknown = unknownSession(conversation, session_id);
  if (unknown) {
    return unknown;
  }
  return reportingErrors(async () => {
    if (include_text === true && typeof query === "string" && query.trim()) {
      const snapshot = await lazy.PagePortal.snapshot(session_id, {
        focus: { query, role },
        maxElements: 0,
      });
      conversation.securityProperties.setUntrustedInput();
      return focusedPage(snapshot) || "no matches";
    }
    const elements = await lazy.PagePortal.find(session_id, {
      query,
      role,
      contextual: true,
    });
    conversation.securityProperties.setUntrustedInput();
    return elements.length
      ? elements.map(lazy.elementLine).join("\n")
      : "no matches";
  });
}

/**
 * Asks the user to confirm an act in a prompt naming it, its target as the
 * model last saw it, the site and any typed value.
 *
 * @param {string} sessionId
 * @param {ActAction} action - Handed to PagePortal.act unchanged afterwards,
 *   so the Gate knows a password fill was already confirmed.
 * @param {ChatConversation} conversation
 * @param {BrowsingContext} [browsingContext] - The chat's, so the prompt shows
 *   in the window the user is chatting in.
 * @returns {Promise<boolean>}
 */
async function userConfirms(sessionId, action, conversation, browsingContext) {
  const info = (await lazy.PagePortal.list()).find(
    session => session.sessionId === sessionId
  );
  if (!info) {
    throw new lazy.PagePortalError(
      "no-such-session",
      `No session ${sessionId}.`
    );
  }
  const ref = "ref" in action ? action.ref : undefined;
  const element = ref
    ? (sessionsOf(conversation)
        .get(sessionId)
        ?.elements.find(e => e.ref === ref) ?? { role: "element", name: ref })
    : undefined;
  const verdict = await lazy.PagePortalGate.check({
    verb: "act",
    sessionId,
    url: info.url,
    identity: info.identity,
    action,
    confirm: {
      reason: "private-untrusted",
      element: element && {
        role: element.role,
        name: element.name || ref,
        inputType: element.inputType,
      },
      window: browsingContext?.topChromeWindow,
    },
  });
  return verdict === "allow";
}

/**
 * Tool entrypoint for act_in_agent_tab.
 *
 * @param {object} params
 * @param {string} params.session_id
 * @param {ChatConversation} conversation
 * @param {BrowsingContext} [browsingContext] - The chat's, so a confirmation
 *   shows in the window the user is chatting in.
 * @returns {Promise<string>}
 */
export async function actInAgentTab(params, conversation, browsingContext) {
  const sessionId = params.session_id;
  const unknown = unknownSession(conversation, sessionId);
  if (unknown) {
    return unknown;
  }
  const action = toActAction(params);
  if (typeof action === "string") {
    return errorLine("invalid-argument", action);
  }
  return reportingErrors(async () => {
    // Every act is a channel to the page: a typed value, a chosen link, even a
    // scroll position is observable by the site. So when the conversation
    // holds both private data and untrusted input, a page may have told the
    // model to leak that data, and the user confirms each act.
    const { privateData, untrustedInput } = conversation.securityProperties;
    if (
      privateData &&
      untrustedInput &&
      !(await userConfirms(sessionId, action, conversation, browsingContext))
    ) {
      return lazy.PagePortalGate.stopped
        ? errorLine("stopped", "Pageportal was stopped by the user.")
        : errorLine("denied", `The user denied ${action.action}.`);
    }
    const result = await lazy.PagePortal.act(sessionId, action);
    if (!result.ok) {
      return errorLine(result.error, result.message);
    }
    const outcome =
      actOutcome(action) + (result.navigated ? ", navigated" : "");
    if (!result.snapshot) {
      return outcome;
    }
    const sessions = sessionsOf(conversation);
    const previous = sessions.get(sessionId);
    sessions.set(sessionId, result.snapshot);
    conversation.securityProperties.setUntrustedInput();
    const page =
      previous && !result.navigated
        ? pageChanges(previous, result.snapshot)
        : pageText(result.snapshot);
    return `${outcome}\n\n${page}`;
  });
}

/**
 * Tool entrypoint for close_agent_tab.
 *
 * @param {object} params
 * @param {string} params.session_id
 * @param {ChatConversation} conversation
 * @returns {Promise<string>}
 */
export async function closeAgentTab({ session_id }, conversation) {
  const unknown = unknownSession(conversation, session_id);
  if (unknown) {
    return unknown;
  }
  sessionsOf(conversation).delete(session_id);
  return reportingErrors(async () => {
    await lazy.PagePortal.close(session_id);
    return `closed ${session_id}`;
  });
}

/**
 * What the action log shows for an agent tab tool call, taken before it runs.
 * The typed value is left out, as it can be a password.
 *
 * @param {object} params - The tool call's arguments.
 * @param {ChatConversation} conversation
 * @returns {{ host: string, action?: string, name?: string, key?: string, query?: string }}
 */
export function agentTabToolUIArgs(params, conversation) {
  const snapshot = conversationSessions
    .get(conversation)
    ?.get(params.session_id);
  const host = URL.parse(params.url ?? snapshot?.url ?? "")?.host ?? "";
  const element = snapshot?.elements.find(({ ref }) => ref === params.ref);
  return {
    host,
    action: params.action,
    name: element?.name || element?.role || params.ref,
    key: params.key,
    query: params.query,
  };
}
