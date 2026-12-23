/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// @ts-check

/**
 * @import { ActAction, ActResult, GateRequest, Identity, InteractiveElement, OpenOptions, ReadResult, ScreenshotResult, SessionId, SessionInfo, Snapshot, SnapshotOptions, Surface, WaitResult } from "./PagePortal.d.ts"
 */

import { XPCOMUtils } from "resource://gre/modules/XPCOMUtils.sys.mjs";

const lazy = XPCOMUtils.declareLazy({
  ContextualIdentityService:
    "moz-src:///toolkit/components/contextualidentity/ContextualIdentityService.sys.mjs",
  PageExtractorEvent:
    "moz-src:///toolkit/components/pageextractor/PageExtractorEvents.sys.mjs",
  PagePortalGate:
    "moz-src:///toolkit/components/pageportal/PagePortalGate.sys.mjs",
  PagePortalSession:
    "moz-src:///toolkit/components/pageportal/PagePortalSession.sys.mjs",
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
  clearTimeout: "resource://gre/modules/Timer.sys.mjs",
  // Above 0, agent tabs open selected and each action waits this long first,
  // so a person can watch the agent work.
  watchDelayMs: { pref: "browser.pageportal.watchDelayMs", default: 0 },
});

const DEFAULT_TIMEOUT_MS = 15000;
const AGENT_GROUP_LABEL = "Agent";
const ISOLATED_USER_CONTEXT_PREF = "browser.pageportal.isolatedUserContextId";
const TIMED_OUT = Symbol("timed-out");

/**
 * @typedef {object} Session
 * @property {any} tab - The <tab> element.
 * @property {any} browser - The tab's <browser> element.
 * @property {Surface} surface - Always "tab": hidden surfaces have no session.
 * @property {Identity} identity - Which cookie jar the tab loads with.
 * @property {number} loadId - Bumped by each load Pageportal starts, so an
 *   older wait can tell it was superseded.
 * @property {Map<string, { role: string, name: string }>} elements - What the
 *   current document's snapshots reported per ref, to name an act's target.
 */

/**
 * The payload of the "pageportal-activity" topic, for the browser's own UI. It
 * never carries typed values, since a fill can hold a password.
 *
 * @typedef {object} ActivityEvent
 * @property {SessionId} sessionId - The session it happened in.
 * @property {"open" | "navigate" | "close" | "act"} verb - What happened.
 * @property {ActAction["action"]} [action] - Set when verb is "act".
 * @property {string} host - The session's site when it happened.
 * @property {string} [role] - The act's target, when a snapshot named it.
 * @property {string} [name] - The target's accessible name, likewise.
 * @property {"ok" | "denied" | "stopped" | "error"} outcome - How it ended.
 * @property {number} time - Milliseconds since the epoch.
 */

/** @type {Map<SessionId, Session>} */
const sessions = new Map();

/** @type {WeakMap<Window, any>} */
const agentGroups = new WeakMap();

/**
 * What every PagePortal method throws, with a `code` callers can switch on.
 */
export class PagePortalError extends Error {
  /**
   * @param {"no-such-session" | "unsupported" | "denied" | "stopped" | "invalid-argument" | "disabled"} code
   * @param {string} message
   */
  constructor(code, message) {
    super(message);
    this.name = "PagePortalError";
    this.code = code;
  }
}

function ensureAllowed() {
  if (!lazy.PagePortalGate.enabled) {
    throw new PagePortalError("disabled", "Pageportal is disabled.");
  }
  if (lazy.PagePortalGate.stopped) {
    throw new PagePortalError("stopped", "Pageportal was stopped by the user.");
  }
}

/**
 * @param {GateRequest} request
 */
async function checkGate(request) {
  if ((await lazy.PagePortalGate.check(request)) === "allow") {
    return;
  }
  if (lazy.PagePortalGate.stopped) {
    throw new PagePortalError("stopped", "Pageportal was stopped by the user.");
  }
  throw new PagePortalError("denied", `The user denied ${request.verb}.`);
}

/**
 * @param {string} url
 * @returns {URL}
 */
function parseWebURL(url) {
  const parsed = URL.parse(url);
  if (!parsed || !["http:", "https:"].includes(parsed.protocol)) {
    throw new PagePortalError(
      "invalid-argument",
      `Only http: and https: URLs are supported: ${url}`
    );
  }
  return parsed;
}

/**
 * @param {unknown} identity
 * @returns {Identity}
 */
function parseIdentity(identity) {
  if (identity !== "user" && identity !== "isolated") {
    throw new PagePortalError(
      "invalid-argument",
      `Unknown identity: ${identity}`
    );
  }
  return identity;
}

/**
 * @param {Session} session
 */
function isAlive({ tab }) {
  return tab.isConnected && !tab.closing;
}

/**
 * @param {SessionId} sessionId
 * @returns {Session}
 */
function getSession(sessionId) {
  const session = sessions.get(sessionId);
  if (session && isAlive(session)) {
    return session;
  }
  sessions.delete(sessionId);
  throw new PagePortalError("no-such-session", `No session ${sessionId}.`);
}

/**
 * @param {SessionId} sessionId
 * @param {Session} session
 * @returns {SessionInfo}
 */
function infoFor(sessionId, { browser, surface, identity }) {
  return {
    sessionId,
    url: browser.currentURI?.spec ?? "",
    title: browser.contentTitle ?? "",
    surface,
    identity,
  };
}

/**
 * @param {Session} session
 * @returns {string}
 */
function currentURL(session) {
  return session.browser.currentURI?.spec ?? "";
}

/**
 * @param {SessionId} sessionId
 * @param {Session} session
 * @param {Partial<ActivityEvent>} details
 */
function notifyActivity(sessionId, session, details) {
  /** @type {ActivityEvent} */
  const event = {
    sessionId,
    verb: "act",
    host: URL.parse(currentURL(session))?.host ?? "",
    outcome: "ok",
    time: Date.now(),
    ...details,
  };
  Services.obs.notifyObservers(
    null,
    "pageportal-activity",
    JSON.stringify(event)
  );
}

/**
 * @param {Session} session
 * @param {Snapshot} snapshot
 * @returns {Snapshot}
 */
function rememberElements(session, snapshot) {
  for (const { ref, role, name } of snapshot.focusedElements
    ? [...snapshot.elements, ...snapshot.focusedElements]
    : snapshot.elements) {
    session.elements.set(ref, { role, name });
  }
  return snapshot;
}

/**
 * The Gate request for a verb on an existing session. The browsing context
 * makes the Gate's prompt modal to the session's tab.
 *
 * @param {GateRequest["verb"]} verb
 * @param {SessionId} sessionId
 * @param {Session} session
 * @returns {GateRequest}
 */
function sessionRequest(verb, sessionId, session) {
  return {
    verb,
    sessionId,
    url: currentURL(session),
    identity: session.identity,
    browsingContext: session.browser.browsingContext,
  };
}

/**
 * The container isolated sessions run in. It is created once and reused so
 * the agent keeps its own logins across sessions. ContextualIdentityService
 * can only hide containers that belong to enterprise policies, and policies
 * remove those they don't know about, so this one is public.
 *
 * @returns {number}
 */
function isolatedUserContextId() {
  const cis = lazy.ContextualIdentityService;
  const id = Services.prefs.getIntPref(ISOLATED_USER_CONTEXT_PREF, 0);
  if (id && cis.getPublicIdentityFromId(id)) {
    return id;
  }
  const { userContextId } = cis.create(
    AGENT_GROUP_LABEL,
    "fingerprint",
    "purple"
  );
  Services.prefs.setIntPref(ISOLATED_USER_CONTEXT_PREF, userContextId);
  return userContextId;
}

/**
 * The window's "Agent" tab group, while it is still in that window.
 *
 * @param {any} win - A browser window.
 * @returns {any}
 */
function agentGroupIn(win) {
  const group = agentGroups.get(win);
  return group?.isConnected && group.ownerDocument === win.document
    ? group
    : null;
}

/**
 * @param {any} win
 */
function canGroupTabs(win) {
  return (
    typeof win.gBrowser.addTabGroup === "function" &&
    Services.prefs.getBoolPref("browser.tabs.groups.enabled", false)
  );
}

/**
 * @template T
 * @param {Promise<T>} promise
 * @param {number} deadline - A ChromeUtils.now() timestamp.
 * @returns {Promise<T | typeof TIMED_OUT>}
 */
async function withDeadline(promise, deadline) {
  let timeoutId;
  const timeout = new Promise(resolve => {
    timeoutId = lazy.setTimeout(
      () => resolve(TIMED_OUT),
      Math.max(0, deadline - ChromeUtils.now())
    );
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    lazy.clearTimeout(timeoutId);
  }
}

/**
 * Resolves once the browser's top-level load commits a new document, or ends
 * without committing one (a 204 or a download), or at the deadline.
 *
 * @param {any} browser
 * @param {number} deadline
 * @param {nsIURI} [requestedURI] - Lets a same-document navigation to it, such
 *   as to a fragment, count as its commit.
 * @returns {{ promise: Promise<void>, cancel: () => void }}
 */
function listenForCommit(browser, deadline, requestedURI) {
  const { promise, resolve } = Promise.withResolvers();
  // A tabs progress listener keeps reporting across the process switch away
  // from the tab's initial about:blank, which a listener on the browser misses.
  const tabBrowser = browser.getTabBrowser();
  const listener = {
    onLocationChange(aBrowser, webProgress, _request, location, locationFlags) {
      if (aBrowser !== browser || !webProgress.isTopLevel) {
        return;
      }
      const sameDocument =
        locationFlags & Ci.nsIWebProgressListener.LOCATION_CHANGE_SAME_DOCUMENT;
      if (
        sameDocument
          ? !requestedURI?.equals(location)
          : location.spec === "about:blank"
      ) {
        return;
      }
      resolve();
    },
    onStateChange(aBrowser, webProgress, _request, stateFlags) {
      const { STATE_STOP, STATE_IS_WINDOW } = Ci.nsIWebProgressListener;
      if (
        aBrowser === browser &&
        webProgress.isTopLevel &&
        stateFlags & STATE_STOP &&
        stateFlags & STATE_IS_WINDOW &&
        browser.currentURI.spec !== "about:blank"
      ) {
        resolve();
      }
    },
  };
  tabBrowser.addTabsProgressListener(listener);
  let listening = true;
  const cancel = () => {
    resolve();
    if (listening) {
      listening = false;
      tabBrowser.removeTabsProgressListener(listener);
    }
  };
  withDeadline(promise, deadline).then(cancel);
  return { promise, cancel };
}

/**
 * Waits for the session's current document to be ready to read, following
 * any document that replaces it before then.
 *
 * @param {Session} session
 * @param {number} deadline
 * @returns {Promise<WaitResult["status"]>}
 */
async function waitForReady(session, deadline) {
  const { browser, loadId } = session;
  const traceId = lazy.PageExtractorEvent.nextTraceId();
  while (true) {
    if (!isAlive(session)) {
      throw new PagePortalError("no-such-session", "The session's tab closed.");
    }
    if (session.loadId !== loadId) {
      return "superseded";
    }
    const remainingMs = deadline - ChromeUtils.now();
    if (remainingMs <= 0) {
      return "timed-out";
    }
    const windowGlobal = browser.browsingContext.currentWindowGlobal;
    let actor;
    try {
      actor = windowGlobal.getActor("PageExtractor");
    } catch {
      // Error pages and other documents PageExtractor doesn't run on have
      // nothing further to load.
      return "ready";
    }
    const replaced = () =>
      windowGlobal !== browser.browsingContext.currentWindowGlobal;
    let result;
    try {
      result = await withDeadline(
        actor.waitForPageReady(traceId, remainingMs, undefined, true),
        deadline
      );
    } catch (error) {
      if (replaced()) {
        continue;
      }
      throw error;
    }
    if (result === TIMED_OUT) {
      return "timed-out";
    }
    if (replaced()) {
      continue;
    }
    if (result.hasPendingNavigation) {
      await listenForCommit(browser, deadline).promise;
      continue;
    }
    return browser.browsingContext.isActive ? "ready" : "hidden";
  }
}

/**
 * @param {Session} session
 * @param {URL} url
 * @param {number} deadline
 */
async function load(session, url, deadline) {
  session.loadId++;
  session.elements.clear();
  const commit = listenForCommit(session.browser, deadline, url.URI);
  try {
    session.browser.loadURI(url.URI, {
      triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
    });
  } catch (error) {
    commit.cancel();
    throw error;
  }
  await commit.promise;
  await waitForReady(session, deadline);
}

/**
 * @param {Session} session
 * @param {string} actorName
 */
function actorFor(session, actorName) {
  return session.browser.browsingContext.currentWindowGlobal.getActor(
    actorName
  );
}

/**
 * PagePortal.act without the activity report around it.
 *
 * @param {SessionId} sessionId
 * @param {ActAction} action
 * @returns {Promise<ActResult & { snapshot?: Snapshot }>}
 */
async function act(sessionId, action) {
  if (!lazy.PagePortalGate.enabled) {
    throw new PagePortalError("disabled", "Pageportal is disabled.");
  }
  const stopped = {
    ok: false,
    error: "stopped",
    message: "Pageportal was stopped by the user.",
  };
  if (lazy.PagePortalGate.stopped) {
    return stopped;
  }
  const session = getSession(sessionId);
  const { browser } = session;
  const windowGlobal = browser.browsingContext.currentWindowGlobal;
  const actActor = windowGlobal.getActor("PagePortalAct");

  let target;
  if ("ref" in action && action.ref) {
    target = await actActor.describe(action.ref);
    if (!target) {
      return {
        ok: false,
        error: "stale-ref",
        message: `No element ${action.ref} in the current document.`,
      };
    }
  }
  const verdict = await lazy.PagePortalGate.check({
    ...sessionRequest("act", sessionId, session),
    action,
    target,
  });
  if (lazy.PagePortalGate.stopped) {
    return stopped;
  }
  if (verdict !== "allow") {
    return {
      ok: false,
      error: "denied",
      message: `The user denied ${action.action}.`,
    };
  }

  if (lazy.watchDelayMs > 0) {
    await new Promise(resolve => lazy.setTimeout(resolve, lazy.watchDelayMs));
  }
  session.loadId++;
  const deadline = ChromeUtils.now() + DEFAULT_TIMEOUT_MS;
  const replaced = () =>
    windowGlobal !== browser.browsingContext.currentWindowGlobal;
  /** @type {ActResult} */
  let result;
  try {
    result = await actActor.perform(action);
  } catch (error) {
    // A navigation the action started can replace the document before
    // the act actor answers.
    if (!replaced()) {
      throw error;
    }
    result = { ok: true, navigated: true };
  }
  if (!result.ok) {
    return result;
  }

  // The act actor already let a non-navigating action's effects settle.
  if (result.navigated) {
    session.elements.clear();
    if (!replaced()) {
      await listenForCommit(browser, deadline).promise;
    }
    await waitForReady(session, deadline);
  }

  const verdictForSnapshot = await lazy.PagePortalGate.check(
    sessionRequest("snapshot", sessionId, session)
  );
  if (verdictForSnapshot !== "allow") {
    return result;
  }
  return {
    ...result,
    snapshot: rememberElements(
      session,
      await actorFor(session, "PagePortalSnapshot").snapshot({})
    ),
  };
}

export const PagePortal = {
  /**
   * Opens a background tab the user can see, grouped with the agent's other
   * tabs.
   *
   * @param {OpenOptions} options
   * @returns {Promise<SessionInfo>}
   */
  async open({ url, surface = "tab", identity = "isolated", window }) {
    ensureAllowed();
    if (surface === "hidden") {
      throw new PagePortalError(
        "unsupported",
        "Hidden surfaces only support read({ url })."
      );
    }
    if (surface !== "tab") {
      throw new PagePortalError(
        "invalid-argument",
        `Unknown surface: ${surface}`
      );
    }
    identity = parseIdentity(identity);
    const parsed = parseWebURL(url);
    await checkGate({
      verb: "open",
      sessionId: null,
      url: parsed.href,
      identity,
    });

    const win =
      window ?? Services.wm.getMostRecentNonPBWindow("navigator:browser");
    if (!win?.gBrowser || win.closed) {
      throw new PagePortalError("unsupported", "No browser window is open.");
    }
    const deadline = ChromeUtils.now() + DEFAULT_TIMEOUT_MS;
    const tab = win.gBrowser.addTab("about:blank", {
      triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
      userContextId: identity === "isolated" ? isolatedUserContextId() : 0,
      inBackground: true,
      skipAnimation: true,
      tabGroup: agentGroupIn(win),
    });
    if (lazy.watchDelayMs > 0) {
      win.gBrowser.selectedTab = tab;
    }
    if (!tab.group && canGroupTabs(win)) {
      agentGroups.set(
        win,
        win.gBrowser.addTabGroup([tab], { label: AGENT_GROUP_LABEL })
      );
    }

    let sessionId;
    do {
      sessionId = crypto.randomUUID().slice(0, 8);
    } while (sessions.has(sessionId));
    /** @type {Session} */
    const session = {
      tab,
      browser: tab.linkedBrowser,
      surface,
      identity,
      loadId: 0,
      elements: new Map(),
    };
    sessions.set(sessionId, session);
    tab.addEventListener(
      "TabClose",
      () => {
        if (sessions.get(sessionId) === session) {
          sessions.delete(sessionId);
          notifyActivity(sessionId, session, { verb: "close" });
        }
      },
      { once: true }
    );
    await load(session, parsed, deadline);
    notifyActivity(sessionId, session, { verb: "open" });
    return infoFor(sessionId, session);
  },

  /**
   * @returns {Promise<SessionInfo[]>}
   */
  async list() {
    ensureAllowed();
    const infos = [];
    for (const [sessionId, session] of sessions) {
      if (isAlive(session)) {
        infos.push(infoFor(sessionId, session));
      } else {
        sessions.delete(sessionId);
      }
    }
    return infos;
  },

  /**
   * @param {SessionId} sessionId
   * @param {string} url
   * @returns {Promise<SessionInfo>}
   */
  async navigate(sessionId, url) {
    ensureAllowed();
    const session = getSession(sessionId);
    const parsed = parseWebURL(url);
    await checkGate({
      ...sessionRequest("navigate", sessionId, session),
      url: parsed.href,
    });
    await load(session, parsed, ChromeUtils.now() + DEFAULT_TIMEOUT_MS);
    notifyActivity(sessionId, session, { verb: "navigate" });
    return infoFor(sessionId, session);
  },

  /**
   * Reads a session's page, or loads a URL in a hidden browser to read it.
   *
   * @param {{ sessionId: SessionId } | { url: string, identity?: Identity }} target
   * @param {{ sufficientLength?: number, justViewport?: boolean }} [options]
   * @returns {Promise<ReadResult>}
   */
  async read(target, { sufficientLength, justViewport } = {}) {
    ensureAllowed();
    const options = { sufficientLength, justViewport };
    if ("sessionId" in target) {
      const session = getSession(target.sessionId);
      await checkGate(sessionRequest("read", target.sessionId, session));
      await waitForReady(session, ChromeUtils.now() + DEFAULT_TIMEOUT_MS);
      const windowGlobal = session.browser.browsingContext.currentWindowGlobal;
      const result = await windowGlobal
        .getActor("PageExtractor")
        .getText(options);
      return {
        url: windowGlobal.documentURI?.spec ?? "",
        title: windowGlobal.documentTitle,
        text: result?.text ?? "",
      };
    }

    const identity = parseIdentity(target.identity ?? "isolated");
    const parsed = parseWebURL(target.url);
    await checkGate({
      verb: "read",
      sessionId: null,
      url: parsed.href,
      identity,
    });
    return lazy.PagePortalSession.getHeadlessExtractor({
      urlString: parsed.href,
      anonymousFetch: identity === "isolated",
      callback: async (actor, traceId) => {
        const result = await actor.getText(options, traceId);
        const windowGlobal = actor.manager;
        return {
          url: windowGlobal.documentURI?.spec ?? parsed.href,
          title: windowGlobal.documentTitle,
          text: result?.text ?? "",
        };
      },
    });
  },

  /**
   * @param {SessionId} sessionId
   * @param {SnapshotOptions} [options]
   * @returns {Promise<Snapshot>}
   */
  async snapshot(sessionId, options = {}) {
    ensureAllowed();
    const session = getSession(sessionId);
    await checkGate(sessionRequest("snapshot", sessionId, session));
    return rememberElements(
      session,
      await actorFor(session, "PagePortalSnapshot").snapshot(options)
    );
  },

  /**
   * Finds interactive elements by name or, in contextual mode, by name and surrounding labels.
   *
   * @param {SessionId} sessionId
   * @param {{ query: string, role?: string, contextual?: boolean }} filter
   * @returns {Promise<InteractiveElement[]>}
   */
  async find(sessionId, { query, role, contextual = false }) {
    if (typeof query !== "string" || !query) {
      throw new PagePortalError("invalid-argument", "A query is required.");
    }
    if (contextual) {
      const snapshot = await PagePortal.snapshot(sessionId, {
        find: { query, role },
        maxElements: 5,
      });
      return snapshot.elements;
    }
    const { elements } = await PagePortal.snapshot(sessionId);
    const needle = query.toLowerCase();
    return elements.filter(
      element =>
        (!role || element.role === role) &&
        (element.name ?? "").toLowerCase().includes(needle)
    );
  },

  /**
   * Performs an action once the Gate allows it, then waits for its effect and
   * attaches a fresh snapshot.
   *
   * @param {SessionId} sessionId
   * @param {ActAction} action
   * @returns {Promise<ActResult & { snapshot?: Snapshot }>}
   */
  async act(sessionId, action) {
    const session = sessions.get(sessionId);
    const target =
      "ref" in action && action.ref
        ? session?.elements.get(action.ref)
        : undefined;
    /** @type {ActivityEvent["outcome"]} */
    let outcome = "error";
    try {
      const result = await act(sessionId, action);
      if (result.ok) {
        outcome = "ok";
      } else if (result.error === "denied" || result.error === "stopped") {
        outcome = result.error;
      }
      return result;
    } finally {
      if (session && lazy.PagePortalGate.enabled) {
        notifyActivity(sessionId, session, {
          action: action.action,
          role: target?.role,
          name: target?.name,
          outcome,
        });
      }
    }
  },

  /**
   * @param {SessionId} sessionId
   * @param {{ timeoutMs?: number }} [options]
   * @returns {Promise<WaitResult>}
   */
  async wait(sessionId, { timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
    ensureAllowed();
    const session = getSession(sessionId);
    return {
      status: await waitForReady(session, ChromeUtils.now() + timeoutMs),
    };
  },

  /**
   * Captures the session's viewport as a PNG.
   *
   * @param {SessionId} sessionId
   * @param {{ ref?: string }} [options]
   * @returns {Promise<ScreenshotResult>}
   */
  async screenshot(sessionId, { ref } = {}) {
    ensureAllowed();
    const session = getSession(sessionId);
    if (ref) {
      throw new PagePortalError(
        "unsupported",
        "Screenshots of a single element are not supported yet."
      );
    }
    await checkGate(sessionRequest("screenshot", sessionId, session));
    const bitmap =
      await session.browser.browsingContext.currentWindowGlobal.drawSnapshot(
        null,
        1,
        "white"
      );
    const { width, height } = bitmap;
    const canvas = session.browser.ownerDocument.createElementNS(
      "http://www.w3.org/1999/xhtml",
      "canvas"
    );
    canvas.width = width;
    canvas.height = height;
    canvas.getContext("2d").drawImage(bitmap, 0, 0);
    bitmap.close();
    const dataURL = canvas.toDataURL("image/png");
    return { data: dataURL.slice(dataURL.indexOf(",") + 1), width, height };
  },

  /**
   * @param {SessionId} sessionId
   */
  async close(sessionId) {
    ensureAllowed();
    const session = getSession(sessionId);
    sessions.delete(sessionId);
    notifyActivity(sessionId, session, { verb: "close" });
    session.browser.getTabBrowser().removeTab(session.tab);
  },
};

/**
 * The live sessions with their tabs, for the browser's own UI. Unlike list(),
 * it skips the Gate so a stopped Pageportal still shows what it left open.
 *
 * @returns {Array<SessionInfo & { tab: any }>}
 */
export function agentSessions() {
  const infos = [];
  for (const [sessionId, session] of sessions) {
    if (isAlive(session)) {
      infos.push({ ...infoFor(sessionId, session), tab: session.tab });
    }
  }
  return infos;
}
