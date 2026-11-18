/* Any copyright is dedicated to the Public Domain.
   https://creativecommons.org/publicdomain/zero/1.0/ */

const BLANK_PAGE =
  "data:text/html;charset=utf-8,<!DOCTYPE html><title>Blank</title>Blank page";

/** @type {import("../../../ml/tests/MLTestUtils.sys.mjs")} */
const { MLTestUtils } = ChromeUtils.importESModule(
  "resource://testing-common/MLTestUtils.sys.mjs"
);

/**
 * Click the reader-mode button if the reader-mode button is available.
 * Fails if the reader-mode button is hidden.
 */
async function toggleReaderMode() {
  const readerButton = document.getElementById("reader-mode-button");
  await BrowserTestUtils.waitForMutationCondition(
    readerButton,
    { attributes: true, attributeFilter: ["hidden"] },
    () => readerButton.hidden === false
  );

  readerButton.getAttribute("readeractive")
    ? info("Exiting reader mode")
    : info("Entering reader mode");

  const readyPromise = readerButton.getAttribute("readeractive")
    ? BrowserTestUtils.waitForMutationCondition(
        readerButton,
        { attributes: true, attributeFilter: ["readeractive"] },
        () => !readerButton.getAttribute("readeractive")
      )
    : BrowserTestUtils.waitForContentEvent(
        gBrowser.selectedBrowser,
        "AboutReaderContentReady"
      );

  click(readerButton, "Clicking the reader-mode button");
  await readyPromise;
}

function click(button, message) {
  info(message);
  if (button.hidden) {
    throw new Error("The button was hidden when trying to click it.");
  }
  button.click();
}

/**
 * @param {string} file
 */
async function openSupportFile(file) {
  // Support files can be served up from example.com
  const url_prefix = "https://example.com/browser/";
  const path_prefix = "toolkit/components/pageextractor/tests/browser/";
  const url = url_prefix + path_prefix + file;

  // Start the tab at a blank page.
  const tab = await BrowserTestUtils.openNewForegroundTab(
    gBrowser,
    BLANK_PAGE,
    true // waitForLoad
  );

  BrowserTestUtils.startLoadingURIString(tab.linkedBrowser, url);
  await BrowserTestUtils.browserLoaded(
    tab.linkedBrowser,
    /* includeSubFrames */ false,
    url
  );

  async function cleanup() {
    if (url.endsWith(".pdf")) {
      // Wait for the PDFViewerApplication to be closed before removing the
      // tab to avoid spurious errors and potential intermittents.
      await SpecialPowers.spawn(tab.linkedBrowser, [], async () => {
        const viewer = content.wrappedJSObject.PDFViewerApplication;
        await viewer.testingClose();
      });
    }
    BrowserTestUtils.removeTab(tab);
  }

  return {
    cleanup,
    /**
     * @returns {PageExtractorParent}
     */
    getPageExtractor() {
      return tab.linkedBrowser.browsingContext.currentWindowGlobal.getActor(
        "PageExtractor"
      );
    },
  };
}

/**
 * Serves a page that starts a load on DOMContentLoaded, which the server holds
 * until `release()` and then answers as `answer`.
 *
 * @param {"no-content" | "page" | "download"} answer
 */
function serveHeldLoad(answer) {
  const dir = `https://example.com${getRootDirectory(gTestPath).replace(
    "chrome://mochitests/content",
    ""
  )}`;
  const heldUrl = `${dir}held_load.sjs?${answer}`;
  const requested = TestUtils.topicObserved(
    "http-on-modify-request",
    subject => subject.QueryInterface(Ci.nsIChannel).URI.spec === heldUrl
  ).then(([channel]) => channel.loadInfo.targetBrowsingContext);
  return {
    url: `${dir}client_redirect.sjs?domcontentloaded|${encodeURIComponent(heldUrl)}`,
    /** @type {Promise<BrowsingContext>} */
    requested,
    /**
     * Queued behind a read's own idle callback and frames, so it resolves to
     * whether the load is still held once the page is ready. False too when a
     * read that did not wait already closed the page.
     */
    async pageReadyDuringLoad() {
      return SpecialPowers.spawn(await requested, [], async () => {
        await new Promise(resolve => content.requestIdleCallback(resolve));
        await new Promise(resolve =>
          content.requestAnimationFrame(() =>
            content.requestAnimationFrame(resolve)
          )
        );
        return docShell.QueryInterface(Ci.nsIWebProgress).isLoadingDocument;
      }).catch(error => {
        if (error.name !== "AbortError") {
          throw error;
        }
        return false;
      });
    },
    release: () => fetch(`${dir}held_load.sjs?release`),
  };
}

/**
 * @param {BrowsingContext} browsingContext
 * @returns {Promise<boolean>} Whether a load is still going in the page.
 */
function isLoading(browsingContext) {
  return SpecialPowers.spawn(
    browsingContext,
    [],
    () => docShell.QueryInterface(Ci.nsIWebProgress).isLoadingDocument
  );
}

/**
 * @param {string} location - The location the load must reach first.
 * @param {object} options - Passed to `getHeadlessExtractor`.
 * @returns {Promise<any>}
 */
async function readAtDeadline(location, options) {
  const { PageExtractorParent } = ChromeUtils.importESModule(
    "resource://gre/actors/PageExtractorParent.sys.mjs"
  );
  const reached = TestUtils.topicObserved(
    "page-extractor-headless-location",
    (_subject, data) => data === location
  );
  const read = PageExtractorParent.getHeadlessExtractor(options);
  await Promise.race([reached, read]);
  PageExtractorParent.expireHeadlessLoadsForTesting();
  return read;
}
