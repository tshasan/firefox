/* Any copyright is dedicated to the Public Domain.
   https://creativecommons.org/publicdomain/zero/1.0/ */

const { PagePortalGate } = ChromeUtils.importESModule(
  "moz-src:///toolkit/components/pageportal/PagePortalGate.sys.mjs"
);
const { PromptTestUtils } = ChromeUtils.importESModule(
  "resource://testing-common/PromptTestUtils.sys.mjs"
);

/**
 * @param {Partial<import("../../PagePortal.d.ts").GateTarget>} [overrides]
 * @returns {import("../../PagePortal.d.ts").GateTarget}
 */
function makeTarget(overrides = {}) {
  return {
    tag: "button",
    type: "button",
    autocomplete: null,
    isPassword: false,
    isFileInput: false,
    formAction: null,
    ...overrides,
  };
}

/**
 * Counts every common dialog that opens until the returned `stop` is called,
 * so a test can show that a check was answered without asking the user.
 */
function countPrompts() {
  const counter = { count: 0 };
  const observer = () => counter.count++;
  Services.obs.addObserver(observer, "common-dialog-loaded");
  counter.stop = () =>
    Services.obs.removeObserver(observer, "common-dialog-loaded");
  return counter;
}

/**
 * Waits for the Gate's tab-modal prompt on `browser` and answers it through
 * its buttons.
 *
 * @param {MozBrowser} browser
 * @param {boolean} allow
 * @returns {Promise<string>} The prompt's message.
 */
async function answerTabPrompt(browser, allow) {
  const dialog = await PromptTestUtils.waitForPrompt(browser, {
    modalType: Services.prompt.MODAL_TYPE_TAB,
    promptType: "confirmEx",
  });
  return answer(dialog, allow);
}

/**
 * @param {Window} win
 * @param {boolean} allow
 * @returns {Promise<string>} The prompt's message.
 */
async function answerWindowPrompt(win, allow) {
  const dialog = await PromptTestUtils.waitForPrompt(win, {
    modalType: Services.prompt.MODAL_TYPE_WINDOW,
    promptType: "confirmEx",
  });
  return answer(dialog, allow);
}

async function answer(dialog, allow) {
  const message = dialog.ui.infoBody.textContent;
  Assert.equal(dialog.ui.button0.label, "Allow", "The first button allows");
  Assert.equal(
    dialog.ui.button1.label,
    "Don’t Allow",
    "The second button refuses"
  );
  await PromptTestUtils.handlePrompt(dialog, {
    buttonNumClick: allow ? 0 : 1,
  });
  return message;
}

/** @type {import("../../../ml/tests/MLTestUtils.sys.mjs")} */
const { MLTestUtils } = ChromeUtils.importESModule(
  "resource://testing-common/MLTestUtils.sys.mjs"
);

/**
 * @param {MozTabbrowserTab} tab
 * @returns {import("../../PagePortalSnapshotParent.sys.mjs").PagePortalSnapshotParent}
 */
function getSnapshotActor(tab) {
  return tab.linkedBrowser.browsingContext.currentWindowGlobal.getActor(
    "PagePortalSnapshot"
  );
}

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
