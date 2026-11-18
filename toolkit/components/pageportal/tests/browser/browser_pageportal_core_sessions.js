/* Any copyright is dedicated to the Public Domain.
   https://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

// Gate grants for the user identity last as long as the browser, so this uses
// an origin no other test in this directory grants or expects a prompt for.
const USER_COOKIE_URL = COOKIE_URL.replace(
  "https://example.com",
  "https://sub2.test2.example.com"
);

add_task(async function test_isolated_identity_does_not_send_user_cookies() {
  const [user] = await Promise.all([
    PagePortal.open({ url: USER_COOKIE_URL + "?set", identity: "user" }),
    answerWindowPrompt(window, true),
  ]);
  const userRead = await PagePortal.read({ sessionId: user.sessionId });
  ok(
    !userRead.text.includes("pageportal=from-user"),
    "The request that sets the cookie did not carry it yet"
  );
  await PagePortal.navigate(user.sessionId, USER_COOKIE_URL);
  ok(
    (await PagePortal.read({ sessionId: user.sessionId })).text.includes(
      "pageportal=from-user"
    ),
    "The user identity sends the cookie set in the default container"
  );

  const isolated = await PagePortal.open({ url: USER_COOKIE_URL });
  is(isolated.identity, "isolated", "Sessions are isolated by default");
  const isolatedRead = await PagePortal.read({ sessionId: isolated.sessionId });
  ok(
    isolatedRead.text.includes("Cookie:"),
    "The isolated session read the echo page"
  );
  ok(
    !isolatedRead.text.includes("pageportal=from-user"),
    "The isolated identity does not send the user's cookie"
  );

  const headless = await PagePortal.read({ url: USER_COOKIE_URL });
  ok(
    !headless.text.includes("pageportal=from-user"),
    "A headless isolated read does not send the user's cookie"
  );

  await PagePortal.close(user.sessionId);
  await PagePortal.close(isolated.sessionId);
  Services.cookies.removeAll();
});

add_task(async function test_tabs_are_grouped_and_closing_forgets_them() {
  const selectedTab = gBrowser.selectedTab;
  const first = await PagePortal.open({ url: CLICK_URL });
  const second = await PagePortal.open({ url: FORM_URL });

  const firstTab = await tabForSession(first.sessionId);
  const secondTab = await tabForSession(second.sessionId);
  ok(firstTab, "The session's tab is in the Agent group");
  is(firstTab.group, secondTab.group, "Both sessions share one Agent group");
  is(gBrowser.selectedTab, selectedTab, "Opening did not select the tab");

  Assert.deepEqual(
    (await PagePortal.list()).map(info => info.sessionId).sort(),
    [first.sessionId, second.sessionId].sort(),
    "list returns the open sessions"
  );

  BrowserTestUtils.removeTab(firstTab);
  Assert.deepEqual(
    (await PagePortal.list()).map(info => info.sessionId),
    [second.sessionId],
    "A session whose tab the user closed is no longer listed"
  );
  await rejectsWithCode(
    PagePortal.snapshot(first.sessionId),
    "no-such-session",
    "A closed session cannot be used"
  );

  await PagePortal.close(second.sessionId);
  Assert.deepEqual(await PagePortal.list(), [], "close forgets the session");
  ok(!secondTab.isConnected || secondTab.closing, "close closes the tab");
});

add_task(async function test_open_in_a_given_window() {
  const otherWindow = await BrowserTestUtils.openNewBrowserWindow();
  await SimpleTest.promiseFocus(otherWindow);

  const info = await PagePortal.open({ url: CLICK_URL, window });
  const agentTabs = win =>
    win.gBrowser.tabs.filter(tab => tab.group?.label === "Agent");
  Assert.deepEqual(
    agentTabs(window).map(tab => tab.linkedBrowser.currentURI.spec),
    [CLICK_URL],
    "The tab opens in the Agent group of the window it was asked for"
  );
  Assert.deepEqual(
    agentTabs(otherWindow),
    [],
    "The most recent window gets no agent tab"
  );

  await PagePortal.close(info.sessionId);
  await BrowserTestUtils.closeWindow(otherWindow);
});

add_task(async function test_headless_read() {
  const { url, title, text } = await PagePortal.read(
    { url: CLICK_URL },
    { sufficientLength: 1000 }
  );
  is(url, CLICK_URL, "The headless read reports the page's URL");
  is(title, "Click test", "The headless read reports the page's title");
  ok(text.includes("Not clicked"), "The headless read returns the page text");
  Assert.deepEqual(
    await PagePortal.list(),
    [],
    "A headless read does not leave a session behind"
  );

  await rejectsWithCode(
    PagePortal.open({ url: CLICK_URL, surface: "hidden" }),
    "unsupported",
    "Hidden surfaces can't be opened as sessions"
  );
});

add_task(async function test_invalid_arguments() {
  await rejectsWithCode(
    PagePortal.open({ url: "file:///etc/hosts" }),
    "invalid-argument",
    "Only web URLs can be opened"
  );
  await rejectsWithCode(
    PagePortal.navigate("nope", CLICK_URL),
    "no-such-session",
    "An unknown session is reported"
  );
});

add_task(async function test_disabled() {
  await SpecialPowers.pushPrefEnv({
    set: [["browser.pageportal.enabled", false]],
  });
  const tabCount = gBrowser.tabs.length;
  await rejectsWithCode(
    PagePortal.open({ url: CLICK_URL }),
    "disabled",
    "open is refused while Pageportal is disabled"
  );
  await rejectsWithCode(
    PagePortal.read({ url: CLICK_URL }),
    "disabled",
    "read is refused while Pageportal is disabled"
  );
  await rejectsWithCode(
    PagePortal.list(),
    "disabled",
    "list is refused while Pageportal is disabled"
  );
  is(gBrowser.tabs.length, tabCount, "No tab was opened");
  await SpecialPowers.popPrefEnv();
});

add_task(async function test_watch_mode_selects_the_tab_and_paces_acts() {
  await SpecialPowers.pushPrefEnv({
    set: [["browser.pageportal.watchDelayMs", 300]],
  });
  const { sessionId } = await PagePortal.open({ url: CLICK_URL });
  const tab = await tabForSession(sessionId);
  is(gBrowser.selectedTab, tab, "Watch mode selects the agent's tab");

  const { elements } = await PagePortal.snapshot(sessionId);
  const start = ChromeUtils.now();
  const result = await PagePortal.act(sessionId, {
    action: "click",
    ref: elements.find(e => e.role === "button").ref,
  });
  ok(result.ok, "The act succeeds");
  Assert.greaterOrEqual(
    ChromeUtils.now() - start,
    300,
    "The act waits for the watch delay first"
  );

  await PagePortal.close(sessionId);
  await SpecialPowers.popPrefEnv();
});
