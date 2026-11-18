/* Any copyright is dedicated to the Public Domain.
   https://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

const { PagePortal } = ChromeUtils.importESModule(
  "moz-src:///toolkit/components/pageportal/PagePortal.sys.mjs"
);
const { PagePortalGate } = ChromeUtils.importESModule(
  "moz-src:///toolkit/components/pageportal/PagePortalGate.sys.mjs"
);

const SHOP_URL =
  getRootDirectory(gTestPath).replace(
    "chrome://mochitests/content",
    "https://example.com"
  ) + "shop.html";

const WIDGET_ID = "pageportal-toolbar-button";
const VIEW_ID = "pageportal-panel";

registerCleanupFunction(() => {
  PagePortalGate.resume();
  Services.prefs.clearUserPref("browser.pageportal.watchDelayMs");
  for (const tab of gBrowser.tabs.filter(t => t.group?.label === "Agent")) {
    BrowserTestUtils.removeTab(tab);
  }
  const prefName = "browser.pageportal.isolatedUserContextId";
  const userContextId = Services.prefs.getIntPref(prefName, 0);
  if (userContextId) {
    ContextualIdentityService.remove(userContextId);
    Services.prefs.clearUserPref(prefName);
  }
});

async function openPanel() {
  const shown = BrowserTestUtils.waitForEvent(document, "popupshown", true);
  EventUtils.synthesizeMouseAtCenter(document.getElementById(WIDGET_ID), {});
  await shown;
  return document.getElementById(VIEW_ID);
}

/**
 * @param {Element} panelview
 * @param {string} id - The element's id without the panel's prefix.
 */
function part(panelview, id) {
  return panelview.querySelector(`#${VIEW_ID}-${id}`);
}

/**
 * @param {Element} element
 * @param {string} text
 */
function waitForText(element, text) {
  return TestUtils.waitForCondition(
    () => element.textContent.trim() === text,
    `Waiting for "${text}", have "${element.textContent.trim()}"`
  );
}

function activityLines(panelview) {
  return [...part(panelview, "activity").children].map(row => ({
    line: row.querySelector(".pageportal-panel-activity-line").textContent,
    outcome: row.getAttribute("outcome"),
    marked: row.querySelector(".pageportal-panel-outcome")?.textContent ?? "",
    meta: row.querySelector(".pageportal-panel-meta").textContent,
  }));
}

/**
 * @param {Element} panelview
 * @param {string} line
 * @param {string} outcome
 */
async function waitForNewestActivity(panelview, line, outcome) {
  await TestUtils.waitForCondition(() => {
    const [newest] = activityLines(panelview);
    return newest?.line === line && newest.outcome === outcome;
  }, `Waiting for the newest activity to be ${line} (${outcome})`);
  return activityLines(panelview)[0];
}

async function clickAddToCart(sessionId) {
  const [button] = await PagePortal.find(sessionId, { query: "Add to cart" });
  return PagePortal.act(sessionId, { action: "click", ref: button.ref });
}

add_task(async function test_panel_follows_a_real_session() {
  is(
    CustomizableUI.getPlacementOfWidget(WIDGET_ID)?.area,
    CustomizableUI.AREA_NAVBAR,
    "The button is in the nav bar"
  );
  const button = document.getElementById(WIDGET_ID);
  ok(!button.hasAttribute("badge"), "No badge without sessions");

  const { sessionId } = await PagePortal.open({ url: SHOP_URL });
  const tab = gBrowser.tabs.find(
    t => t.linkedBrowser.currentURI.spec === SHOP_URL
  );
  ok(tab, "The session has a tab");
  is(button.getAttribute("badge"), "1", "The badge counts the session");
  ok(button.hasAttribute("pageportal-active"), "The button is active");

  const panelview = await openPanel();
  await waitForText(part(panelview, "status"), "1 agent tab open");
  const rows = part(panelview, "sessions").children;
  is(rows.length, 1, "One session row");
  const row = rows[0];
  is(row.dataset.sessionId, sessionId, "The row is the session");
  is(
    row.querySelector(".pageportal-panel-session-title").textContent,
    "Demo shop",
    "The row shows the page title"
  );
  is(
    row.querySelector(".pageportal-panel-meta").textContent,
    "example.com",
    "The row shows the host"
  );
  await waitForText(
    row.querySelector(".pageportal-panel-identity"),
    "Isolated"
  );
  ok(
    BrowserTestUtils.isHidden(part(panelview, "no-sessions")),
    "The empty message is hidden"
  );

  isnot(gBrowser.selectedTab, tab, "The agent tab opened in the background");
  EventUtils.synthesizeMouseAtCenter(
    row.querySelector(".pageportal-panel-session-select"),
    {}
  );
  is(gBrowser.selectedTab, tab, "Clicking the row selected the agent tab");

  ok((await clickAddToCart(sessionId)).ok, "The agent clicked");
  const clicked = await waitForNewestActivity(
    panelview,
    "Clicked “Add to cart”",
    "ok"
  );
  ok(clicked.meta.startsWith("example.com · "), "The line names the site");
  is(clicked.marked, "", "A successful act is not marked");

  EventUtils.synthesizeMouseAtCenter(part(panelview, "stop-button"), {});
  ok(PagePortalGate.stopped, "The Stop button stopped Pageportal");
  await waitForText(
    part(panelview, "status"),
    "Stopped. Agents can’t act until you resume."
  );
  await TestUtils.waitForCondition(
    () => part(panelview, "stop-button").label === "Resume agents",
    "The Stop button became Resume"
  );
  ok(button.hasAttribute("pageportal-stopped"), "The button shows it stopped");
  ok(gBrowser.tabs.includes(tab), "Stopping closed nothing");

  const stoppedResult = await PagePortal.act(sessionId, {
    action: "scroll",
    direction: "down",
  });
  is(stoppedResult.error, "stopped", "An act while stopped is refused");
  const stopped = await waitForNewestActivity(panelview, "Scrolled", "stopped");
  is(stopped.marked, "Stopped", "The refused act is marked");

  EventUtils.synthesizeMouseAtCenter(part(panelview, "stop-button"), {});
  ok(!PagePortalGate.stopped, "Resume let Pageportal run again");
  await waitForText(part(panelview, "status"), "1 agent tab open");
  ok(!button.hasAttribute("pageportal-stopped"), "The button is not stopped");
  ok((await clickAddToCart(sessionId)).ok, "The agent can act again");

  const toggle = part(panelview, "watch-toggle");
  ok(!toggle.pressed, "Watch mode starts off");
  EventUtils.synthesizeMouseAtCenter(toggle.buttonEl, {});
  await TestUtils.waitForCondition(
    () => Services.prefs.getIntPref("browser.pageportal.watchDelayMs", 0) > 0,
    "The toggle turned watch mode on"
  );
  EventUtils.synthesizeMouseAtCenter(toggle.buttonEl, {});
  await TestUtils.waitForCondition(
    () => Services.prefs.getIntPref("browser.pageportal.watchDelayMs", 0) == 0,
    "The toggle turned watch mode off"
  );

  const closed = BrowserTestUtils.waitForTabClosing(tab);
  EventUtils.synthesizeMouseAtCenter(
    part(panelview, "sessions").querySelector(
      ".pageportal-panel-session-close"
    ),
    {}
  );
  await closed;
  await TestUtils.waitForCondition(
    () => !part(panelview, "sessions").children.length,
    "The row went away"
  );
  Assert.deepEqual(await PagePortal.list(), [], "The session is gone");
  await waitForText(part(panelview, "status"), "Idle");
  ok(
    BrowserTestUtils.isVisible(part(panelview, "no-sessions")),
    "The empty message is back"
  );
  await waitForNewestActivity(panelview, "Closed a tab", "ok");
  ok(!button.hasAttribute("badge"), "The badge went away");

  const hidden = BrowserTestUtils.waitForPopupEvent(
    panelview.closest("panel"),
    "hidden"
  );
  panelview.closest("panel").hidePopup();
  await hidden;
});
