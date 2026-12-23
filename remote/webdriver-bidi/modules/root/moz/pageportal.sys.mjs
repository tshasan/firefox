/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { RootBiDiModule } from "chrome://remote/content/webdriver-bidi/modules/RootBiDiModule.sys.mjs";

const lazy = {};

ChromeUtils.defineESModuleGetters(lazy, {
  PagePortal: "moz-src:///toolkit/components/pageportal/PagePortal.sys.mjs",

  assert: "chrome://remote/content/shared/webdriver/Assert.sys.mjs",
  error: "chrome://remote/content/shared/webdriver/Errors.sys.mjs",
  pprint: "chrome://remote/content/shared/Format.sys.mjs",
});

const STOPPED_EVENT = "moz:pageportal.stopped";
const STOPPED_TOPIC = "pageportal-stopped";

const SURFACES = ["tab", "hidden"];
const IDENTITIES = ["user", "isolated"];
const SCROLL_DIRECTIONS = ["up", "down"];

class PagePortalModule extends RootBiDiModule {
  #subscribed = false;

  destroy() {
    this.#unsubscribe();
  }

  /**
   * Open a Pageportal session.
   *
   * @param {object=} options
   * @param {string} options.url
   *     The URL to load.
   * @param {string=} options.surface
   *     Either "tab" or "hidden".
   * @param {string=} options.identity
   *     Either "user" or "isolated".
   *
   * @returns {SessionInfo}
   *     The new session.
   */
  async open(options = {}) {
    const { url, surface, identity } = options;

    assertString(url, "url");
    if (surface !== undefined) {
      assertOneOf(surface, SURFACES, "surface");
    }
    if (identity !== undefined) {
      assertOneOf(identity, IDENTITIES, "identity");
    }

    return callPagePortal(() =>
      lazy.PagePortal.open({ url, surface, identity })
    );
  }

  /**
   * List the open Pageportal sessions.
   *
   * @returns {object}
   *     An object with a <var>sessions</var> array of SessionInfo.
   */
  async list() {
    const sessions = await callPagePortal(() => lazy.PagePortal.list());
    return { sessions };
  }

  /**
   * Navigate a session to a new URL.
   *
   * @param {object=} options
   * @param {string} options.sessionId
   *     The id of the session.
   * @param {string} options.url
   *     The URL to load.
   *
   * @returns {SessionInfo}
   *     The session after navigation.
   */
  async navigate(options = {}) {
    const { sessionId, url } = options;

    assertString(sessionId, "sessionId");
    assertString(url, "url");

    return callPagePortal(() => lazy.PagePortal.navigate(sessionId, url));
  }

  /**
   * Read the text of a session, or of a URL loaded once in a hidden browser.
   *
   * @param {object=} options
   * @param {string=} options.sessionId
   *     The id of the session to read. Mutually exclusive with
   *     <var>url</var>.
   * @param {string=} options.url
   *     The URL to read. Requires <var>identity</var>.
   * @param {string=} options.identity
   *     Either "user" or "isolated".
   * @param {number=} options.sufficientLength
   *     Stop extracting once the text reaches this many characters.
   * @param {boolean=} options.justViewport
   *     Only extract text inside the viewport.
   *
   * @returns {ReadResult}
   *     The page text.
   */
  async read(options = {}) {
    const { sessionId, url, identity, sufficientLength, justViewport } =
      options;

    let target;
    if (sessionId !== undefined) {
      assertString(sessionId, "sessionId");
      if (url !== undefined || identity !== undefined) {
        throw new lazy.error.InvalidArgumentError(
          `"sessionId" cannot be combined with "url" or "identity"`
        );
      }
      target = { sessionId };
    } else {
      assertString(url, "url");
      assertOneOf(identity, IDENTITIES, "identity");
      target = { url, identity };
    }

    const readOptions = {};
    if (sufficientLength !== undefined) {
      assertPositiveInteger(sufficientLength, "sufficientLength");
      readOptions.sufficientLength = sufficientLength;
    }
    if (justViewport !== undefined) {
      assertBoolean(justViewport, "justViewport");
      readOptions.justViewport = justViewport;
    }

    return callPagePortal(() => lazy.PagePortal.read(target, readOptions));
  }

  /**
   * Take a text and interactive element snapshot of a session.
   *
   * @param {object=} options
   * @param {string} options.sessionId
   *     The id of the session.
   * @param {number=} options.maxTextLength
   *     Truncate the page text to about this many characters.
   * @param {boolean=} options.justViewport
   *     Only report text and elements inside the viewport.
   *
   * @param {string=} options.query
   *     Include focused controls and passages for this query.
   * @returns {Snapshot}
   *     The snapshot.
   */
  async snapshot(options = {}) {
    const { sessionId, maxTextLength, justViewport } = options;

    assertString(sessionId, "sessionId");

    const snapshotOptions = {};
    if (options.query !== undefined) {
      assertString(options.query, "query");
      snapshotOptions.focus = { query: options.query };
    }
    if (maxTextLength !== undefined) {
      assertPositiveInteger(maxTextLength, "maxTextLength");
      snapshotOptions.maxTextLength = maxTextLength;
    }
    if (justViewport !== undefined) {
      assertBoolean(justViewport, "justViewport");
      snapshotOptions.justViewport = justViewport;
    }

    return callPagePortal(() =>
      lazy.PagePortal.snapshot(sessionId, snapshotOptions)
    );
  }

  /**
   * Find interactive elements in a session.
   *
   * @param {object=} options
   * @param {string} options.sessionId
   *     The id of the session.
   * @param {string} options.query
   *     Text to match against element names.
   * @param {boolean=} options.contextual
   *     Include surrounding labels and rank matches before truncation.
   * @param {string=} options.role
   *     Only return elements with this role.
   *
   * @returns {object}
   *     An object with an <var>elements</var> array of InteractiveElement.
   */
  async find(options = {}) {
    const { sessionId, query, role, contextual } = options;
    if (contextual !== undefined) {
      assertBoolean(contextual, "contextual");
    }

    assertString(sessionId, "sessionId");
    assertString(query, "query");
    if (role !== undefined) {
      assertString(role, "role");
    }

    const elements = await callPagePortal(() =>
      lazy.PagePortal.find(sessionId, { query, role, contextual })
    );
    return { elements };
  }

  /**
   * Perform an action in a session.
   *
   * @param {object=} options
   * @param {string} options.sessionId
   *     The id of the session.
   * @param {ActAction} options.action
   *     The action to perform.
   *
   * @returns {ActResult}
   *     The outcome, with an optional snapshot.
   */
  async act(options = {}) {
    const { sessionId, action } = options;

    assertString(sessionId, "sessionId");
    assertAction(action);

    return callPagePortal(() => lazy.PagePortal.act(sessionId, action));
  }

  /**
   * Wait for a session's page to be ready.
   *
   * @param {object=} options
   * @param {string} options.sessionId
   *     The id of the session.
   * @param {number=} options.timeoutMs
   *     How long to wait at most.
   *
   * @returns {WaitResult}
   *     Why the wait ended.
   */
  async wait(options = {}) {
    const { sessionId, timeoutMs } = options;

    assertString(sessionId, "sessionId");
    if (timeoutMs !== undefined) {
      assertPositiveInteger(timeoutMs, "timeoutMs");
    }

    return callPagePortal(() =>
      lazy.PagePortal.wait(
        sessionId,
        timeoutMs === undefined ? {} : { timeoutMs }
      )
    );
  }

  /**
   * Capture a session's viewport, or one of its elements.
   *
   * @param {object=} options
   * @param {string} options.sessionId
   *     The id of the session.
   * @param {string=} options.ref
   *     The ref of an element to capture instead of the viewport.
   *
   * @returns {ScreenshotResult}
   *     The base64 PNG and its size.
   */
  async screenshot(options = {}) {
    const { sessionId, ref } = options;

    assertString(sessionId, "sessionId");
    if (ref !== undefined) {
      assertString(ref, "ref");
    }

    return callPagePortal(() =>
      lazy.PagePortal.screenshot(sessionId, ref === undefined ? {} : { ref })
    );
  }

  /**
   * Close a session.
   *
   * @param {object=} options
   * @param {string} options.sessionId
   *     The id of the session.
   */
  async close(options = {}) {
    const { sessionId } = options;

    assertString(sessionId, "sessionId");

    await callPagePortal(() => lazy.PagePortal.close(sessionId));
  }

  /**
   * Internal commands
   */

  _applySessionData(params) {
    if (params.category !== "event") {
      return;
    }

    const subscribed = params.sessionData.some(
      item => item.value === STOPPED_EVENT
    );
    if (subscribed && !this.#subscribed) {
      Services.obs.addObserver(this.#onStopped, STOPPED_TOPIC);
      this.#subscribed = true;
    } else if (!subscribed) {
      this.#unsubscribe();
    }
  }

  #unsubscribe() {
    if (this.#subscribed) {
      Services.obs.removeObserver(this.#onStopped, STOPPED_TOPIC);
      this.#subscribed = false;
    }
  }

  #onStopped = () => {
    this.emitEvent(STOPPED_EVENT, {});
  };

  static get supportedEvents() {
    return [STOPPED_EVENT];
  }
}

function assertString(value, name) {
  lazy.assert.string(
    value,
    `Expected "${name}" to be a string, ` + lazy.pprint`got ${value}`
  );
}

function assertBoolean(value, name) {
  lazy.assert.boolean(
    value,
    `Expected "${name}" to be a boolean, ` + lazy.pprint`got ${value}`
  );
}

function assertPositiveInteger(value, name) {
  lazy.assert.positiveInteger(
    value,
    `Expected "${name}" to be a positive integer, ` + lazy.pprint`got ${value}`
  );
}

function assertOneOf(value, allowed, name) {
  lazy.assert.in(
    value,
    allowed,
    `Expected "${name}" to be one of ${allowed}, ` + lazy.pprint`got ${value}`
  );
}

function assertAction(action) {
  lazy.assert.object(
    action,
    lazy.pprint`Expected "action" to be an object, got ${action}`
  );

  const { action: type, ref, value, checked, key, direction } = action;
  switch (type) {
    case "click":
      assertString(ref, "action.ref");
      break;
    case "fill":
    case "select":
      assertString(ref, "action.ref");
      assertString(value, "action.value");
      break;
    case "check":
      assertString(ref, "action.ref");
      assertBoolean(checked, "action.checked");
      break;
    case "press":
      assertString(key, "action.key");
      if (ref !== undefined) {
        assertString(ref, "action.ref");
      }
      break;
    case "scroll":
      if (ref !== undefined) {
        assertString(ref, "action.ref");
      }
      if (direction !== undefined) {
        assertOneOf(direction, SCROLL_DIRECTIONS, "action.direction");
      }
      break;
    default:
      throw new lazy.error.InvalidArgumentError(
        `Expected "action.action" to be one of click,fill,select,check,press,scroll, ` +
          lazy.pprint`got ${type}`
      );
  }
}

// WebDriver BiDi only allows the error codes of the specification, so
// PagePortalError codes are kept as a message prefix for clients that need
// to tell them apart.
async function callPagePortal(fn) {
  try {
    return await fn();
  } catch (e) {
    if (e?.name !== "PagePortalError") {
      throw e;
    }

    const message = `${e.code}: ${e.message}`;
    switch (e.code) {
      case "invalid-argument":
        throw new lazy.error.InvalidArgumentError(message);
      case "no-such-session":
        throw new lazy.error.NoSuchFrameError(message);
      default:
        throw new lazy.error.UnsupportedOperationError(message);
    }
  }
}

// To export the class as lower-case
export const pageportal = PagePortalModule;
