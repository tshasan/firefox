/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * @import { ActivityEvent } from "moz-src:///toolkit/components/pageportal/PagePortal.sys.mjs"
 */

import { XPCOMUtils } from "resource://gre/modules/XPCOMUtils.sys.mjs";

const PAGEPORTAL_MODULE =
  "moz-src:///toolkit/components/pageportal/PagePortal.sys.mjs";

const lazy = XPCOMUtils.declareLazy({
  CustomizableUI:
    "moz-src:///browser/components/customizableui/CustomizableUI.sys.mjs",
  PagePortal: PAGEPORTAL_MODULE,
  agentSessions: PAGEPORTAL_MODULE,
  PagePortalGate:
    "moz-src:///toolkit/components/pageportal/PagePortalGate.sys.mjs",
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
  clearTimeout: "resource://gre/modules/Timer.sys.mjs",
});

const WIDGET_ID = "pageportal-toolbar-button";
const VIEW_ID = "pageportal-panel";
const ENABLED_PREF = "browser.pageportal.enabled";
const WATCH_PREF = "browser.pageportal.watchDelayMs";
const WATCH_DELAY_MS = 1200;
const MAX_ACTIVITY = 15;
// How long the button stays lit after an act, so a quick act in a session
// that already closed is still noticed.
const RECENT_ACT_MS = 4000;
const DEFAULT_FAVICON = "chrome://global/skin/icons/defaultFavicon.svg";
const CLOSE_ICON = "chrome://global/skin/icons/close.svg";

/** Acts that name their target when a snapshot reported it. */
const NAMED_ACTIONS = ["click", "fill", "select", "check"];

/**
 * @param {number} ms
 * @returns {string}
 */
function formatAgo(ms) {
  const format = new Intl.RelativeTimeFormat(
    Services.locale.appLocalesAsBCP47,
    { numeric: "auto", style: "narrow" }
  );
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) {
    return format.format(-seconds, "second");
  }
  if (seconds < 3600) {
    return format.format(-Math.round(seconds / 60), "minute");
  }
  return format.format(-Math.round(seconds / 3600), "hour");
}

/**
 * A toolbar button and panel that show what Pageportal agents are doing:
 * their tabs, their recent actions, and a way to stop them.
 */
class PagePortalPanelClass {
  #initialized = false;
  /** @type {ActivityEvent[]} Newest first. */
  #activity = [];
  #lastActTime = 0;
  #recentActTimer = null;

  init() {
    if (this.#initialized) {
      return;
    }
    this.#initialized = true;
    Services.obs.addObserver(this, "pageportal-activity");
    Services.obs.addObserver(this, "pageportal-stopped");
    Services.prefs.addObserver(ENABLED_PREF, this);
    Services.prefs.addObserver(WATCH_PREF, this);
    this.#updateWidget();
  }

  uninit() {
    if (!this.#initialized) {
      return;
    }
    this.#initialized = false;
    Services.obs.removeObserver(this, "pageportal-activity");
    Services.obs.removeObserver(this, "pageportal-stopped");
    Services.prefs.removeObserver(ENABLED_PREF, this);
    Services.prefs.removeObserver(WATCH_PREF, this);
    lazy.clearTimeout(this.#recentActTimer);
    lazy.CustomizableUI.destroyWidget(WIDGET_ID);
  }

  observe(subject, topic, data) {
    switch (topic) {
      case "pageportal-activity":
        this.#onActivity(JSON.parse(data));
        break;
      case "nsPref:changed":
        if (data === ENABLED_PREF) {
          this.#updateWidget();
        }
        break;
    }
    this.#updateAllWindows();
  }

  handleEvent(event) {
    const target = /** @type {Element} */ (event.target);
    if (event.type === "toggle") {
      Services.prefs.setIntPref(
        WATCH_PREF,
        target.pressed ? WATCH_DELAY_MS : 0
      );
      return;
    }
    if (target.id === `${VIEW_ID}-stop-button`) {
      if (lazy.PagePortalGate.stopped) {
        // The Gate tells nobody it resumed, so refresh by hand.
        lazy.PagePortalGate.resume();
        this.#updateAllWindows();
      } else {
        lazy.PagePortalGate.stop();
      }
      return;
    }
    const row = target.closest("[data-session-id]");
    if (!row) {
      return;
    }
    const session = lazy
      .agentSessions()
      .find(s => s.sessionId === row.dataset.sessionId);
    if (!session) {
      return;
    }
    if (target.closest(".pageportal-panel-session-close")) {
      this.#closeSession(session);
    } else if (target.closest(".pageportal-panel-session-select")) {
      session.tab.ownerDocument.defaultView.gBrowser.selectedTab = session.tab;
    }
  }

  #updateWidget() {
    if (!this.#initialized) {
      return;
    }
    if (!Services.prefs.getBoolPref(ENABLED_PREF, false)) {
      lazy.CustomizableUI.destroyWidget(WIDGET_ID);
      return;
    }
    const { CustomizableUI } = lazy;
    if (
      CustomizableUI.getWidget(WIDGET_ID).provider ==
      CustomizableUI.PROVIDER_API
    ) {
      return;
    }
    lazy.CustomizableUI.createWidget({
      id: WIDGET_ID,
      l10nId: "pageportal-toolbar-button",
      type: "view",
      viewId: VIEW_ID,
      defaultArea: lazy.CustomizableUI.AREA_NAVBAR,
      onCreated: node => {
        node.setAttribute("badged", "true");
        this.#updateButton(node);
      },
      onViewShowing: event => {
        const panelview = event.target;
        panelview.addEventListener("click", this);
        panelview.addEventListener("toggle", this);
        this.#updatePanel(panelview);
      },
      onViewHiding: event => {
        event.target.removeEventListener("click", this);
        event.target.removeEventListener("toggle", this);
      },
    });
  }

  /**
   * @param {ActivityEvent} event
   */
  #onActivity(event) {
    this.#activity.unshift(event);
    this.#activity.length = Math.min(this.#activity.length, MAX_ACTIVITY);
    if (event.verb === "act") {
      this.#lastActTime = event.time;
      lazy.clearTimeout(this.#recentActTimer);
      this.#recentActTimer = lazy.setTimeout(
        () => this.#updateAllWindows(),
        RECENT_ACT_MS
      );
    }
  }

  /**
   * @param {{ sessionId: string, tab: any }} session
   */
  async #closeSession({ sessionId, tab }) {
    // Pageportal refuses every call while stopped, but the user can still
    // close the tabs it left open.
    if (lazy.PagePortalGate.stopped) {
      tab.ownerDocument.defaultView.gBrowser.removeTab(tab);
      return;
    }
    try {
      await lazy.PagePortal.close(sessionId);
    } catch (e) {
      console.error("Couldn't close the agent tab:", e);
    }
  }

  #updateAllWindows() {
    const widget = lazy.CustomizableUI.getWidget(WIDGET_ID);
    for (const { node } of widget?.instances ?? []) {
      if (!node) {
        continue;
      }
      this.#updateButton(node);
      const panelview = node.ownerDocument.getElementById(VIEW_ID);
      if (panelview) {
        this.#updatePanel(panelview);
      }
    }
  }

  #updateButton(node) {
    const stopped = lazy.PagePortalGate.stopped;
    const count = lazy.agentSessions().length;
    const recentlyActed = Date.now() - this.#lastActTime < RECENT_ACT_MS;
    node.toggleAttribute("pageportal-stopped", stopped);
    node.toggleAttribute(
      "pageportal-active",
      !stopped && (count > 0 || recentlyActed)
    );
    if (count > 0) {
      node.setAttribute("badge", String(count));
    } else {
      node.removeAttribute("badge");
    }
    node.ownerDocument.l10n.setAttributes(
      node,
      stopped
        ? "pageportal-toolbar-button-stopped"
        : "pageportal-toolbar-button"
    );
  }

  #updatePanel(panelview) {
    const doc = panelview.ownerDocument;
    const stopped = lazy.PagePortalGate.stopped;
    const sessions = lazy.agentSessions();
    panelview.toggleAttribute("pageportal-stopped", stopped);

    const status = panelview.querySelector(`#${VIEW_ID}-status`);
    if (stopped) {
      doc.l10n.setAttributes(status, "pageportal-panel-status-stopped");
    } else if (sessions.length) {
      doc.l10n.setAttributes(status, "pageportal-panel-status-active", {
        count: sessions.length,
      });
    } else {
      doc.l10n.setAttributes(status, "pageportal-panel-status-idle");
    }

    const stopButton = panelview.querySelector(`#${VIEW_ID}-stop-button`);
    stopButton.type = stopped ? "primary" : "destructive";
    doc.l10n.setAttributes(
      stopButton,
      stopped
        ? "pageportal-panel-resume-button"
        : "pageportal-panel-stop-button"
    );

    panelview
      .querySelector(`#${VIEW_ID}-sessions`)
      .replaceChildren(...sessions.map(s => this.#sessionRow(doc, s)));
    panelview.querySelector(`#${VIEW_ID}-no-sessions`).hidden =
      !!sessions.length;

    const now = Date.now();
    panelview
      .querySelector(`#${VIEW_ID}-activity`)
      .replaceChildren(
        ...this.#activity.map(e => this.#activityRow(doc, e, now))
      );
    panelview.querySelector(`#${VIEW_ID}-no-activity`).hidden =
      !!this.#activity.length;

    panelview.querySelector(`#${VIEW_ID}-watch-toggle`).pressed =
      Services.prefs.getIntPref(WATCH_PREF, 0) > 0;
  }

  /**
   * @param {Document} doc
   * @param {{ sessionId: string, url: string, title: string, identity: string, tab: any }} session
   */
  #sessionRow(doc, { sessionId, url, title, identity, tab }) {
    const host = URL.parse(url)?.host ?? url;
    const row = doc.createElement("li");
    row.className = "pageportal-panel-session";
    row.dataset.sessionId = sessionId;

    const select = doc.createElement("button");
    select.className = "pageportal-panel-session-select";
    const icon = doc.createElement("img");
    icon.className = "pageportal-panel-favicon";
    icon.alt = "";
    icon.src =
      tab.ownerDocument.defaultView.gBrowser.getIcon(tab) || DEFAULT_FAVICON;
    const text = doc.createElement("span");
    text.className = "pageportal-panel-session-text";
    const titleNode = doc.createElement("span");
    titleNode.className = "pageportal-panel-session-title";
    titleNode.textContent = title || host;
    const hostNode = doc.createElement("span");
    hostNode.className = "pageportal-panel-meta";
    hostNode.textContent = host;
    text.append(titleNode, hostNode);
    const badge = doc.createElement("span");
    badge.className = "pageportal-panel-identity";
    badge.setAttribute("identity", identity);
    doc.l10n.setAttributes(badge, `pageportal-panel-identity-${identity}`);
    select.append(icon, text, badge);

    const close = doc.createElement("moz-button");
    close.className = "pageportal-panel-session-close";
    close.type = "icon ghost";
    close.iconSrc = CLOSE_ICON;
    doc.l10n.setAttributes(close, "pageportal-panel-close-session");

    row.append(select, close);
    return row;
  }

  /**
   * @param {Document} doc
   * @param {ActivityEvent} event
   * @param {number} now
   */
  #activityRow(doc, event, now) {
    const row = doc.createElement("li");
    row.className = "pageportal-panel-activity-row";
    row.setAttribute("outcome", event.outcome);

    const line = doc.createElement("span");
    line.className = "pageportal-panel-activity-line";
    const name = event.name || event.role;
    if (event.verb !== "act") {
      doc.l10n.setAttributes(line, `pageportal-activity-${event.verb}`);
    } else if (NAMED_ACTIONS.includes(event.action) && name) {
      doc.l10n.setAttributes(
        line,
        `pageportal-activity-${event.action}-named`,
        {
          name,
        }
      );
    } else {
      doc.l10n.setAttributes(line, `pageportal-activity-${event.action}`);
    }
    row.append(line);

    if (event.outcome !== "ok") {
      const outcome = doc.createElement("span");
      outcome.className = "pageportal-panel-outcome";
      doc.l10n.setAttributes(
        outcome,
        `pageportal-activity-outcome-${event.outcome}`
      );
      row.append(outcome);
    }

    const meta = doc.createElement("span");
    meta.className = "pageportal-panel-meta";
    const ago = formatAgo(now - event.time);
    meta.textContent = event.host ? `${event.host} · ${ago}` : ago;
    row.append(meta);
    return row;
  }
}

export const PagePortalPanel = new PagePortalPanelClass();
