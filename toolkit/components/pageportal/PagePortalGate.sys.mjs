/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// @ts-check

/**
 * @import { GateRequest } from "./PagePortal.d.ts"
 */

import { XPCOMUtils } from "resource://gre/modules/XPCOMUtils.sys.mjs";

const lazy = XPCOMUtils.declareLazy({
  enabled: { pref: "browser.pageportal.enabled", default: true },
  l10n: () =>
    new Localization([
      "branding/brand.ftl",
      "toolkit/pageportal/pageportal.ftl",
    ]),
});

const SUBMIT_TYPES = ["submit", "image"];

/**
 * Answers per origin and identity, kept until the process exits. A pending
 * answer is stored as its promise so concurrent requests share one prompt.
 *
 * @type {Map<string, Promise<boolean>>}
 */
const grants = new Map();

let stopped = false;

/**
 * @param {string} url
 */
function isLoopback(url) {
  const principal = Services.scriptSecurityManager.createContentPrincipal(
    Services.io.newURI(url),
    {}
  );
  return principal.isLoopbackHost;
}

/**
 * @param {GateRequest} request
 * @param {string} pageOrigin
 */
function submitsCrossOrigin({ action, target }, pageOrigin) {
  if (!action || !target?.formAction) {
    return false;
  }
  const submits =
    (action.action == "click" && SUBMIT_TYPES.includes(target.type ?? "")) ||
    (action.action == "press" &&
      action.key == "Enter" &&
      target.tag != "textarea");
  return submits && URL.parse(target.formAction)?.origin != pageOrigin;
}

/**
 * Picks the confirmation an act needs on every attempt, if any.
 *
 * @param {GateRequest} request
 * @param {URL} url
 * @returns {{ id: string, args: object } | null}
 */
function perActionConfirmation(request, url) {
  const site = url.host;
  const { target } = request;
  if (request.verb != "act" || !target) {
    return null;
  }
  if (target.isPassword) {
    return { id: "pageportal-confirm-password", args: { site } };
  }
  if (target.autocomplete?.split(" ").some(t => t.startsWith("cc-"))) {
    return { id: "pageportal-confirm-payment", args: { site } };
  }
  if (submitsCrossOrigin(request, url.origin)) {
    const destination =
      URL.parse(target.formAction ?? "")?.host ?? target.formAction;
    return {
      id: "pageportal-confirm-cross-origin-submit",
      args: { site, destination },
    };
  }
  return null;
}

/**
 * Shows a prompt naming the AI agent as the requester and resolves to whether
 * the user allowed it. It is tab modal on the request's tab when there is one,
 * and window modal on the most recent browser window otherwise.
 *
 * @param {GateRequest} request
 * @param {string} id
 * @param {object} args
 */
async function confirm(request, id, args) {
  let browsingContext = request.browsingContext?.top;
  let modalType = Services.prompt.MODAL_TYPE_TAB;
  if (!browsingContext || browsingContext.isDiscarded) {
    browsingContext =
      Services.wm.getMostRecentWindow("navigator:browser")?.browsingContext;
    modalType = Services.prompt.MODAL_TYPE_WINDOW;
  }
  if (!browsingContext) {
    return false;
  }
  const [title, message, allow, dontAllow] = await lazy.l10n.formatValues([
    { id: "pageportal-confirm-title" },
    { id, args },
    { id: "pageportal-confirm-allow" },
    { id: "pageportal-confirm-dont-allow" },
  ]);
  const { prompt } = Services;
  const result = await prompt.asyncConfirmEx(
    browsingContext,
    modalType,
    title,
    message,
    prompt.BUTTON_TITLE_IS_STRING * prompt.BUTTON_POS_0 +
      prompt.BUTTON_TITLE_IS_STRING * prompt.BUTTON_POS_1 +
      prompt.BUTTON_POS_1_DEFAULT,
    allow,
    dontAllow,
    null,
    null,
    false,
    {}
  );
  return result.QueryInterface(Ci.nsIPropertyBag2).get("buttonNumClicked") == 0;
}

/**
 * @param {GateRequest} request
 * @param {URL} url
 */
function confirmUserIdentity(request, url) {
  const key = `${url.origin} ${request.identity}`;
  let granted = grants.get(key);
  if (!granted) {
    granted = confirm(
      request,
      request.verb == "act"
        ? "pageportal-confirm-user-act"
        : "pageportal-confirm-user-open",
      { site: url.host }
    ).catch(error => {
      grants.delete(key);
      throw error;
    });
    grants.set(key, granted);
  }
  return granted;
}

/**
 * The single policy every Pageportal operation passes through.
 */
export const PagePortalGate = {
  get enabled() {
    return lazy.enabled;
  },

  get stopped() {
    return stopped;
  },

  /**
   * @param {GateRequest} request
   * @returns {Promise<"allow" | "deny">}
   */
  async check(request) {
    if (stopped || !lazy.enabled) {
      return "deny";
    }
    const url = URL.parse(request.url);
    if (url?.protocol != "http:" && url?.protocol != "https:") {
      return "deny";
    }
    if (request.verb == "act" && request.target?.isFileInput) {
      return "deny";
    }
    if (isLoopback(url.href)) {
      return "allow";
    }

    const needsGrant =
      request.identity == "user" &&
      ["act", "open", "navigate"].includes(request.verb);
    if (needsGrant && !(await confirmUserIdentity(request, url))) {
      return "deny";
    }
    const confirmation = perActionConfirmation(request, url);
    if (
      confirmation &&
      !(await confirm(request, confirmation.id, confirmation.args))
    ) {
      return "deny";
    }
    return stopped ? "deny" : "allow";
  },

  stop() {
    stopped = true;
    Services.obs.notifyObservers(null, "pageportal-stopped");
  },

  resume() {
    stopped = false;
  },
};
