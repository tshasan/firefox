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

/**
 * Password acts the user already confirmed through a caller's confirmation,
 * with the host the prompt named, so the act's own check does not ask again.
 * The caller hands the same action object to both checks.
 *
 * @type {WeakMap<object, string>}
 */
const confirmedPasswordActs = new WeakMap();

const CONFIRM_REASONS = {
  "private-untrusted": "pageportal-confirm-reason-private-untrusted",
};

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
    const confirmed = confirmedPasswordActs.get(request.action) == site;
    confirmedPasswordActs.delete(request.action);
    return confirmed
      ? null
      : { id: "pageportal-confirm-password", args: { site } };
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
 * The confirmation a caller asked for, naming the action, its target and,
 * when it types, the value, since that is what would leave.
 *
 * @param {GateRequest} request
 * @param {URL} url
 * @returns {{ id: string, args: object }}
 */
function callerConfirmation({ action, confirm: { element } }, url) {
  const site = url.host;
  const args = { site, role: element?.role, name: element?.name };
  switch (action?.action) {
    case "click":
      return { id: "pageportal-confirm-agent-click", args };
    case "fill":
      return element?.inputType == "password"
        ? { id: "pageportal-confirm-password", args: { site } }
        : {
            id: "pageportal-confirm-agent-fill",
            args: { ...args, value: action.value },
          };
    case "select":
      return {
        id: "pageportal-confirm-agent-select",
        args: { ...args, value: action.value },
      };
    case "check":
      return {
        id: action.checked
          ? "pageportal-confirm-agent-check"
          : "pageportal-confirm-agent-uncheck",
        args,
      };
    case "press":
      return {
        id: element
          ? "pageportal-confirm-agent-press-element"
          : "pageportal-confirm-agent-press",
        args: { ...args, key: action.key },
      };
    default:
      return { id: "pageportal-confirm-agent-scroll", args: { site } };
  }
}

/**
 * Shows a prompt naming the AI agent as the requester and resolves to whether
 * the user allowed it. It is tab modal on the request's tab when there is one,
 * and window modal on the most recent browser window otherwise. A caller's
 * confirmation is always window modal: agent tabs open in the background, and
 * a prompt on one would leave the agent waiting on a prompt the user cannot see.
 *
 * @param {GateRequest} request
 * @param {string} id
 * @param {object} args
 */
async function confirm(request, id, args) {
  let browsingContext = request.browsingContext?.top;
  let modalType = Services.prompt.MODAL_TYPE_TAB;
  if (request.confirm || !browsingContext || browsingContext.isDiscarded) {
    browsingContext = (
      request.confirm?.window ??
      Services.wm.getMostRecentWindow("navigator:browser")
    )?.browsingContext;
    modalType = Services.prompt.MODAL_TYPE_WINDOW;
  }
  if (!browsingContext) {
    return false;
  }
  const reasonId = request.confirm && CONFIRM_REASONS[request.confirm.reason];
  const [title, action, allow, dontAllow, reason] =
    await lazy.l10n.formatValues([
      { id: "pageportal-confirm-title" },
      { id, args },
      { id: "pageportal-confirm-allow" },
      { id: "pageportal-confirm-dont-allow" },
      ...(reasonId ? [{ id: reasonId }] : []),
    ]);
  const message = reason ? `${action}\n\n${reason}` : action;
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
    if (request.confirm) {
      const { id, args } = callerConfirmation(request, url);
      if (!(await confirm(request, id, args))) {
        return "deny";
      }
      if (id == "pageportal-confirm-password") {
        confirmedPasswordActs.set(request.action, url.host);
      }
    }
    if (isLoopback(url.href)) {
      return stopped ? "deny" : "allow";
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
