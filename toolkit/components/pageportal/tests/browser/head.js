/* Any copyright is dedicated to the Public Domain.
   https://creativecommons.org/publicdomain/zero/1.0/ */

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
