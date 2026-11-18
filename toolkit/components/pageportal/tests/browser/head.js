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
