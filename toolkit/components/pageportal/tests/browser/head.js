/* Any copyright is dedicated to the Public Domain.
   https://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

const TEST_ROOT =
  "https://example.com/browser/toolkit/components/pageportal/tests/browser/";

/**
 * @returns {Promise<{ tab: MozTabbrowserTab, browser: MozBrowser }>}
 */
async function openActPage() {
  const tab = await BrowserTestUtils.openNewForegroundTab(
    gBrowser,
    TEST_ROOT + "act.html"
  );
  const browser = tab.linkedBrowser;
  browser.focus();
  return { tab, browser };
}

/**
 * @param {MozBrowser} browser
 */
function getActActor(browser) {
  return browser.browsingContext.currentWindowGlobal.getActor("PagePortalAct");
}

/**
 * Hands out a ref the way the snapshot actor does.
 *
 * @param {MozBrowser} browser
 * @param {string} selector
 * @returns {Promise<string>}
 */
function refFor(browser, selector) {
  return SpecialPowers.spawn(browser, [selector], sel => {
    const { PagePortalRefs } = ChromeUtils.importESModule(
      "moz-src:///toolkit/components/pageportal/PagePortalRefs.sys.mjs"
    );
    return PagePortalRefs.refFor(content.document.querySelector(sel));
  });
}

/**
 * The events act.html recorded, as "type:targetId:isTrusted".
 *
 * @param {MozBrowser} browser
 * @returns {Promise<string[]>}
 */
function pageEvents(browser) {
  return SpecialPowers.spawn(browser, [], () =>
    Array.from(content.wrappedJSObject.events)
  );
}
