/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// @ts-check

/**
 * @import { ActAction, ActResult, GateTarget } from './PagePortal.d.ts'
 */

import { XPCOMUtils } from "resource://gre/modules/XPCOMUtils.sys.mjs";

const lazy = XPCOMUtils.declareLazy({
  PagePortalRefs:
    "moz-src:///toolkit/components/pageportal/PagePortalRefs.sys.mjs",
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
});

/**
 * Caps each wait for the content process to go idle after an action.
 */
const IDLE_TIMEOUT_MS = 100;

/**
 * Caps the wait for requests an action started, such as a fetch whose
 * response re-renders the page.
 */
const REQUEST_SETTLE_MS = 1000;
const REQUEST_POLL_MS = 10;

const UNFILLABLE_INPUT_TYPES = new Set([
  "button",
  "checkbox",
  "color",
  "file",
  "hidden",
  "image",
  "radio",
  "range",
  "reset",
  "submit",
]);

/**
 * A refusal reported to the caller as an ActResult rather than thrown.
 */
class ActError extends Error {
  /**
   * @param {"stale-ref" | "not-interactable" | "unsupported"} error
   * @param {string} message
   */
  constructor(error, message) {
    super(message);
    this.error = error;
  }
}

/**
 * @param {Element} element
 */
function describeElement(element) {
  let description = element.localName;
  if (element.id) {
    description += `#${element.id}`;
  }
  for (const className of element.classList) {
    description += `.${className}`;
  }
  return `<${description}>`;
}

/**
 * Drives one top-level document with trusted input on behalf of an agent.
 */
export class PagePortalActChild extends JSWindowActorChild {
  /**
   * @param {{ name: string, data: any }} message
   */
  async receiveMessage({ name, data }) {
    switch (name) {
      case "PagePortalAct:Describe":
        return this.#describe(data.ref);
      case "PagePortalAct:Perform":
        return this.#perform(data);
    }
    return undefined;
  }

  /**
   * @param {string} ref
   * @returns {GateTarget | null}
   */
  #describe(ref) {
    const element = lazy.PagePortalRefs.resolve(this.document, ref);
    if (!element) {
      return null;
    }
    const win = this.contentWindow;
    const type =
      "type" in element && typeof element.type === "string"
        ? element.type
        : null;
    const textSecurity = win
      .getComputedStyle(element)
      .getPropertyValue("-webkit-text-security");
    let formAction = null;
    if ("form" in element && element.form) {
      // The formAction getter falls back to the document's URL rather than
      // the form's action when the attribute is missing.
      formAction = element.hasAttribute("formaction")
        ? element.formAction
        : element.form.action;
    }
    return {
      tag: element.localName,
      type,
      autocomplete: element.getAttribute("autocomplete"),
      isPassword:
        type === "password" || (!!textSecurity && textSecurity !== "none"),
      isFileInput: element.localName === "input" && type === "file",
      formAction,
    };
  }

  /**
   * @param {ActAction} action
   * @returns {Promise<ActResult>}
   */
  async #perform(action) {
    try {
      if (action.action === "scroll") {
        this.#scroll(action);
        return { ok: true, navigated: false };
      }
      return await this.#watchNavigation(() => this.#run(action));
    } catch (error) {
      if (error instanceof ActError) {
        return { ok: false, error: error.error, message: error.message };
      }
      throw error;
    }
  }

  /**
   * @param {ActAction} action
   */
  async #run(action) {
    switch (action.action) {
      case "click":
        this.#click(this.#resolve(action.ref));
        return;
      case "fill":
        this.#fill(this.#resolve(action.ref), action.value);
        return;
      case "select":
        this.#select(this.#resolve(action.ref), action.value);
        return;
      case "check":
        this.#check(this.#resolve(action.ref), action.checked);
        return;
      case "press":
        this.#press(
          action.key,
          action.ref ? this.#resolve(action.ref) : undefined
        );
        return;
    }
    throw new ActError(
      "unsupported",
      `Unknown action ${/** @type {any} */ (action).action}`
    );
  }

  /**
   * Runs `run`, then waits for the top-level document to start a navigation or
   * change its URL, or else for the work the action queued to settle.
   *
   * @param {() => Promise<void>} run
   * @returns {Promise<ActResult>}
   */
  async #watchNavigation(run) {
    const webProgress = this.docShell
      .QueryInterface(Ci.nsIInterfaceRequestor)
      .getInterface(Ci.nsIWebProgress);
    const { promise, resolve } = Promise.withResolvers();
    const listener = {
      QueryInterface: ChromeUtils.generateQI([
        "nsIWebProgressListener",
        "nsISupportsWeakReference",
      ]),
      onStateChange(progress, _request, flags) {
        if (
          progress.isTopLevel &&
          flags & Ci.nsIWebProgressListener.STATE_START &&
          flags & Ci.nsIWebProgressListener.STATE_IS_DOCUMENT
        ) {
          resolve(true);
        }
      },
      onLocationChange(progress) {
        if (progress.isTopLevel) {
          resolve(true);
        }
      },
    };
    webProgress.addProgressListener(
      listener,
      Ci.nsIWebProgress.NOTIFY_STATE_DOCUMENT |
        Ci.nsIWebProgress.NOTIFY_LOCATION
    );
    const requestsBefore = new Set(this.#httpRequests());
    try {
      await run();
      // The settle can outlive this actor when the action navigated.
      this.#settle(requestsBefore).then(
        () => resolve(false),
        () => resolve(false)
      );
      return { ok: true, navigated: await promise };
    } finally {
      webProgress.removeProgressListener(listener);
    }
  }

  /**
   * @returns {nsIRequest[]} The document's in-flight http requests.
   */
  #httpRequests() {
    const requests = [];
    for (const request of this.document.documentLoadGroup?.requests ?? []) {
      if (request instanceof Ci.nsIHttpChannel && request.isPending()) {
        requests.push(request);
      }
    }
    return requests;
  }

  /**
   * Resolves once the tasks an action queued have run and the requests it
   * started have finished, so their DOM updates show in the next snapshot.
   * Timers the page set are not waited for, as background tabs delay them to
   * a second or more.
   *
   * @param {Set<nsIRequest>} requestsBefore
   */
  async #settle(requestsBefore) {
    const idle = () =>
      new Promise(resolve =>
        ChromeUtils.idleDispatch(resolve, { timeout: IDLE_TIMEOUT_MS })
      );
    await idle();
    const deadline = ChromeUtils.now() + REQUEST_SETTLE_MS;
    const started = () =>
      this.#httpRequests().some(request => !requestsBefore.has(request));
    while (started() && ChromeUtils.now() < deadline) {
      await new Promise(resolve => lazy.setTimeout(resolve, REQUEST_POLL_MS));
    }
    await idle();
  }

  /**
   * @param {string} ref
   * @returns {Element}
   */
  #resolve(ref) {
    const element = lazy.PagePortalRefs.resolve(this.document, ref);
    if (!element) {
      throw new ActError(
        "stale-ref",
        `${ref} is no longer in the page; take a new snapshot`
      );
    }
    return element;
  }

  /**
   * @param {Element} element
   */
  #assertInteractable(element) {
    let reason = null;
    if (element.matches(":disabled")) {
      reason = "is disabled";
    } else if (element.closest("[inert]")) {
      reason = "is inert";
    } else if (!element.checkVisibility({ visibilityProperty: true })) {
      reason = "is not visible";
    }
    if (reason) {
      throw new ActError(
        "not-interactable",
        `${describeElement(element)} ${reason}`
      );
    }
  }

  /**
   * Runs `dispatch` the way native input is handled, so that microtasks such
   * as promise reactions run between the events it fires.
   *
   * @param {() => void} dispatch
   */
  #dispatchInput(dispatch) {
    const { windowUtils } = this.contentWindow;
    // receiveMessage runs as a WebIDL callback, which raised the microtask
    // level and would hold back every microtask until the action returns.
    const microTaskLevel = windowUtils.microTaskLevel;
    windowUtils.microTaskLevel = 0;
    try {
      dispatch();
    } finally {
      windowUtils.microTaskLevel = microTaskLevel;
    }
  }

  /**
   * Clicks the centre of `element` with a trusted mouse, after making sure
   * the click would land on it.
   *
   * @param {Element} element
   */
  #click(element) {
    this.#assertInteractable(element);
    element.scrollIntoView({
      block: "center",
      inline: "center",
      behavior: "instant",
    });
    const rect = [...element.getClientRects()].find(r => r.width && r.height);
    if (!rect) {
      throw new ActError(
        "not-interactable",
        `${describeElement(element)} has no size`
      );
    }
    const x = rect.left + rect.width / 2;
    const y = rect.top + rect.height / 2;
    const root = /** @type {Document | ShadowRoot} */ (element.getRootNode());
    const hit = root.elementFromPoint(x, y);
    if (!hit || (hit !== element && !element.contains(hit))) {
      throw new ActError(
        "not-interactable",
        `${describeElement(element)} is covered by ${hit ? describeElement(hit) : "nothing clickable"}`
      );
    }
    const win = this.contentWindow;
    this.#dispatchInput(() => {
      win.synthesizeMouseEvent("mousemove", x, y);
      win.synthesizeMouseEvent("mousedown", x, y);
      win.synthesizeMouseEvent("mouseup", x, y);
    });
  }

  /**
   * @returns {nsITextInputProcessor}
   */
  #textInputProcessor() {
    const tip = Cc["@mozilla.org/text-input-processor;1"].createInstance(
      Ci.nsITextInputProcessor
    );
    // WebDriver dispatches its keys through the same entry point; the
    // callback-less variant lets Gecko answer IME notifications itself.
    if (!tip.beginInputTransactionForTests(this.contentWindow)) {
      throw new ActError(
        "not-interactable",
        "Another input method is composing text in this window"
      );
    }
    return tip;
  }

  /**
   * @param {nsITextInputProcessor} tip
   * @param {string} key - A printable character or a named key such as
   *   "Enter".
   */
  #sendKey(tip, key) {
    const printable = [...key].length === 1;
    const event = new this.contentWindow.KeyboardEvent("", { key });
    const flags = printable
      ? 0
      : Ci.nsITextInputProcessor.KEY_NON_PRINTABLE_KEY;
    try {
      tip.keydown(event, flags);
      tip.keyup(event, flags);
    } catch (error) {
      if (!printable && error.result === Cr.NS_ERROR_INVALID_ARG) {
        throw new ActError("unsupported", `${key} is not a known key name`);
      }
      throw error;
    }
  }

  /**
   * @param {Element} element
   */
  #focus(element) {
    /** @type {HTMLElement} */ (element).focus();
    const active = this.document.activeElement;
    if (active !== element && !element.contains(active)) {
      throw new ActError(
        "not-interactable",
        `${describeElement(element)} did not take focus`
      );
    }
  }

  /**
   * Replaces the contents of a text field or editable element by typing.
   *
   * @param {Element} element
   * @param {string} value
   */
  #fill(element, value) {
    const isTextControl =
      (element.localName === "input" &&
        !UNFILLABLE_INPUT_TYPES.has(
          /** @type {HTMLInputElement} */ (element).type
        )) ||
      element.localName === "textarea";
    const isEditable = /** @type {HTMLElement} */ (element).isContentEditable;
    if (!isTextControl && !isEditable) {
      throw new ActError(
        "unsupported",
        `${describeElement(element)} is not a text field`
      );
    }
    this.#assertInteractable(element);
    if (isTextControl && /** @type {HTMLInputElement} */ (element).readOnly) {
      throw new ActError(
        "not-interactable",
        `${describeElement(element)} is read-only`
      );
    }
    element.scrollIntoView({ block: "center", behavior: "instant" });

    let hasContent;
    if (isTextControl) {
      const control = /** @type {HTMLInputElement} */ (element);
      this.#focus(control);
      control.select();
      hasContent = control.value !== "";
    } else {
      let host = element;
      while (host.parentElement?.isContentEditable) {
        host = host.parentElement;
      }
      this.#focus(host);
      this.contentWindow.getSelection().selectAllChildren(element);
      hasContent = element.textContent !== "";
    }

    const tip = this.#textInputProcessor();
    this.#dispatchInput(() => {
      if (hasContent) {
        this.#sendKey(tip, "Backspace");
      }
      for (const char of value) {
        this.#sendKey(tip, char === "\n" ? "Enter" : char);
      }
    });
  }

  /**
   * @param {Element} element
   * @param {string} value - An option's value, or else its visible text.
   */
  #select(element, value) {
    if (element.localName !== "select") {
      throw new ActError(
        "unsupported",
        `${describeElement(element)} is not a <select>`
      );
    }
    this.#assertInteractable(element);
    const select = /** @type {HTMLSelectElement} */ (element);
    const options = [...select.options];
    const option =
      options.find(o => o.value === value) ??
      options.find(o => o.text.trim() === value.trim());
    if (!option) {
      throw new ActError(
        "not-interactable",
        `${describeElement(element)} has no option ${JSON.stringify(value)}`
      );
    }
    if (option.disabled) {
      throw new ActError(
        "not-interactable",
        `Option ${JSON.stringify(value)} is disabled`
      );
    }
    select.scrollIntoView({ block: "center", behavior: "instant" });
    this.#focus(select);
    const changed = !option.selected;
    option.selected = true;
    // This is how the dropdown reports a user's pick, so input and change
    // fire as trusted events and the select gains user validity.
    const handlingUserInput =
      this.contentWindow.windowUtils.setHandlingUserInput(changed);
    try {
      this.#dispatchInput(() => select.userFinishedInteracting(changed));
    } finally {
      handlingUserInput.destruct();
    }
  }

  /**
   * @param {Element} element
   * @param {boolean} checked
   */
  #check(element, checked) {
    const isInput =
      element.localName === "input" &&
      ["checkbox", "radio"].includes(
        /** @type {HTMLInputElement} */ (element).type
      );
    const isChecked = () =>
      isInput
        ? /** @type {HTMLInputElement} */ (element).checked
        : element.getAttribute("aria-checked") === "true";
    if (!isInput && !element.hasAttribute("aria-checked")) {
      throw new ActError(
        "unsupported",
        `${describeElement(element)} is not a checkbox or radio button`
      );
    }
    if (isChecked() === checked) {
      return;
    }
    try {
      this.#click(element);
    } catch (error) {
      // Styled checkboxes often hide the real input behind its label.
      const label = isInput
        ? /** @type {HTMLInputElement} */ (element).labels?.[0]
        : null;
      if (!label || !(error instanceof ActError)) {
        throw error;
      }
      this.#click(label);
    }
    if (isChecked() !== checked) {
      throw new ActError(
        "not-interactable",
        `Clicking ${describeElement(element)} did not change its state`
      );
    }
  }

  /**
   * @param {string} key
   * @param {Element} [element] - Focused before the key is sent; otherwise the
   *   key goes to whatever has focus.
   */
  #press(key, element) {
    if (element) {
      this.#assertInteractable(element);
      this.#focus(element);
    }
    const tip = this.#textInputProcessor();
    this.#dispatchInput(() => this.#sendKey(tip, key === "Space" ? " " : key));
  }

  /**
   * @param {{ ref?: string, direction?: "up" | "down" }} action
   */
  #scroll({ ref, direction }) {
    if (ref) {
      this.#resolve(ref).scrollIntoView({
        block: "center",
        behavior: "instant",
      });
      return;
    }
    const win = this.contentWindow;
    win.scrollBy({
      top: direction === "up" ? -win.innerHeight : win.innerHeight,
      behavior: "instant",
    });
  }
}
