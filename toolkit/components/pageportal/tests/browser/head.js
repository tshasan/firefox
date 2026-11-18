/* Any copyright is dedicated to the Public Domain.
   https://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

const { PagePortal } = ChromeUtils.importESModule(
  "moz-src:///toolkit/components/pageportal/PagePortal.sys.mjs"
);

const TEST_ROOT = getRootDirectory(gTestPath).replace(
  "chrome://mochitests/content",
  "https://example.com"
);
const CLICK_URL = TEST_ROOT + "click.html";
const FORM_URL = TEST_ROOT + "form.html";
const FORM_SUBMIT_URL = TEST_ROOT + "form_submit.sjs";
const COOKIE_URL = TEST_ROOT + "cookie_echo.sjs";

add_setup(async function () {
  await SpecialPowers.pushPrefEnv({
    set: [
      ["browser.pageportal.enabled", true],
      ["browser.tabs.groups.enabled", true],
    ],
  });
  registerCleanupFunction(() => {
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
});

/**
 * @param {string} sessionId
 * @returns {MozTabbrowserTab}
 */
async function tabForSession(sessionId) {
  const { url } = (await PagePortal.list()).find(
    info => info.sessionId === sessionId
  );
  return gBrowser.tabs.find(
    tab =>
      tab.group?.label === "Agent" && tab.linkedBrowser.currentURI.spec === url
  );
}

/**
 * @param {Promise} promise
 * @param {string} code
 * @param {string} message
 */
async function rejectsWithCode(promise, code, message) {
  await Assert.rejects(
    promise,
    error => error.name === "PagePortalError" && error.code === code,
    message
  );
}
