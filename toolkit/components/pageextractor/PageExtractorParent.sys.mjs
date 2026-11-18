/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// @ts-check

/**
 * @import { HiddenFrame } from "resource://gre/modules/HiddenFrame.sys.mjs"
 * @import { GetTextOptions, ExtractionResult, PageMetadata } from './PageExtractor.d.ts'
 * @import { PageExtractorChild } from './PageExtractorChild.sys.mjs'
 * @import { PageExtractorPhase, TraceId } from './PageExtractorEvents.sys.mjs'
 */

import { XPCOMUtils } from "resource://gre/modules/XPCOMUtils.sys.mjs";

const lazy = XPCOMUtils.declareLazy({
  collapseWhitespace:
    "moz-src:///toolkit/components/pageextractor/DOMExtractor.sys.mjs",
  PageExtractorEvent:
    "moz-src:///toolkit/components/pageextractor/PageExtractorEvents.sys.mjs",
  Phase: () => lazy.PageExtractorEvent.Phase,
  PagePortalSession:
    "moz-src:///toolkit/components/pageportal/PagePortalSession.sys.mjs",
});

/**
 * Extract a variety of content from pages for use in a smart window.
 */
export class PageExtractorParent extends JSWindowActorParent {
  /**
   * Waits for DOMContentLoaded.
   *
   * @see PageExtractorChild#waitForPageReady
   *
   * @param {TraceId} [traceId] - Correlates this call with an enclosing
   *   headless-extractor request's profiler markers. Internal only, not a
   *   GetTextOptions field: starts its own trace when omitted.
   * @param {number} [refreshWithinMs] - A refresh only counts as a pending
   *   navigation when it fires within this many milliseconds.
   * @param {number} [settleDelayMs] - Extra wait after the page is ready.
   * @param {boolean} [hiddenIsReady] - Lets a hidden document count as ready
   *   without waiting for the idle callback background tabs throttle.
   * @returns {Promise<{hasPendingNavigation: boolean}>}
   */
  async waitForPageReady(
    traceId,
    refreshWithinMs,
    settleDelayMs,
    hiddenIsReady
  ) {
    return this.#trace(lazy.Phase.waitForReady, { traceId }, async event => {
      try {
        return await this.sendQuery("PageExtractorParent:WaitForPageReady", {
          traceId: event.traceId,
          refreshWithinMs,
          settleDelayMs,
          hiddenIsReady,
        });
      } catch (error) {
        // The document was replaced or its browser torn down before it was
        // ready. A replacement is read in its place, and a teardown is
        // already reported by the phase that caused it.
        if (error?.name === "AbortError") {
          event.finish({ status: "document-unloaded" });
        }
        throw error;
      }
    });
  }

  /**
   * Get metadata related to the page.
   *
   * @see PageExtractorChild#getPageMetadata
   *
   * @returns {Promise<PageMetadata>}
   */
  async getPageMetadata() {
    return this.#trace(lazy.Phase.getPageMetadata, {}, event =>
      this.sendQuery("PageExtractorParent:GetPageMetadata", {
        traceId: event.traceId,
      })
    );
  }

  /**
   * Gets the visible text from the page. This function is a bit smarter than just
   * document.body.innerText. See GetTextOptions
   *
   * @see PageExtractorChild#getText
   *
   * @param {Partial<GetTextOptions>} options
   * @param {TraceId} [traceId] - Correlates this call with an enclosing
   *   headless-extractor request's profiler markers. Internal only, not a
   *   GetTextOptions field: starts its own trace when omitted.
   * @returns {Promise<ExtractionResult | null>}
   */
  async getText(options = {}, traceId) {
    if (options._forceRemoveBoilerplate && !Cu.isInAutomation) {
      throw new Error(
        "The _forceRemoveBoilerplate option from GetTextOptions can only be used in tests."
      );
    }

    return this.#trace(
      lazy.Phase.getText,
      { options, traceId },
      async event => {
        if (this.#isPDF()) {
          const result = await this.#getTextFromPDF(options, event.traceId);
          event.finish({
            status: result.text ? "success" : "empty",
            strategy: "pdf",
            textLength: result.text.length,
            linkCount: result.links.length,
            canvasCount: result.canvasSnapshots.length,
          });
          return result;
        }

        const result = await this.sendQuery("PageExtractorParent:GetText", {
          options,
          traceId: event.traceId,
        });
        if (!result) {
          event.finish({ status: "unavailable" });
          return null;
        }
        event.finish({
          status: result.text ? "success" : "empty",
          textLength: result.text.length,
          linkCount: result.links.length,
          canvasCount: result.canvasSnapshots.length,
        });
        return result;
      }
    );
  }

  /**
   * Call out to pdf.js to get the text content and apply the GetTextOptions.
   *
   * @param {GetTextOptions} options
   * @param {TraceId} traceId
   */
  async #getTextFromPDF(options, traceId) {
    return this.#trace(
      lazy.Phase.pdfExtract,
      { traceId, strategy: "pdf" },
      async event => {
        let text = await this.browsingContext.currentWindowGlobal
          .getActor("PdfJs")
          .getTextContent();

        if (
          options.sufficientLength &&
          text.length > options.sufficientLength
        ) {
          // Try to cut at a sentence boundary within the last 100 characters of the
          // end.
          //
          // TODO(Bug 2023932) Make this internationalized, splitting on a "." only works
          // in certain scripts like Latin.
          const truncatePoint = text.lastIndexOf(".", options.sufficientLength);
          if (truncatePoint > options.sufficientLength - 100) {
            text = text.substring(0, truncatePoint + 1);
          } else {
            text = text.substring(0, options.sufficientLength) + "…";
          }
        }

        text = lazy.collapseWhitespace(text).trim();

        event.finish({
          status: text ? "success" : "empty",
          textLength: text.length,
        });
        return { text, links: [], canvasSnapshots: [] };
      }
    );
  }

  #isPDF() {
    return (
      this.browsingContext.currentWindowGlobal.documentPrincipal
        .originNoSuffix == "resource://pdf.js"
    );
  }

  /**
   * @see PageExtractorEvent.trace for docs
   *
   * @template T
   * @param {PageExtractorPhase} phase
   * @param {Record<string, any>} data
   * @param {(event: import('./PageExtractorEvents.sys.mjs').PageExtractorEvent) => Promise<T> | T} task
   * @returns {Promise<T>}
   */
  #trace(phase, data, task) {
    return lazy.PageExtractorEvent.trace(
      phase,
      {
        process: "parent",
        innerWindowId:
          this.browsingContext?.currentWindowGlobal?.innerWindowId ?? 0,
        ...data,
      },
      task
    );
  }

  static expireHeadlessLoadsForTesting() {
    lazy.PagePortalSession.expireHeadlessLoadsForTesting();
  }

  /**
   * Get a Headless PageExtractor. It is available until the callback's returned
   * Promise is resolved. Then the headless browser is cleaned up.
   *
   * A redirect is only followed within the requested site, and an anonymous
   * fetch is never followed down to http. However the page got there, a
   * location off the site is refused with a "BlockedError" and never read.
   *
   * @see PageExtractorChild#getText
   *
   * @template T - The value resolved in the callback.
   *
   * @param {object} options
   * @param {string} options.urlString
   * @param {(actor: PageExtractorParent, traceId: TraceId) => Promise<T>} options.callback
   *   Called with the actor once the headless page is ready, and the trace
   *   to pass into a follow-up `actor.getText(options, traceId)` call so it
   *   correlates with this request.
   * @param {boolean} [options.anonymousFetch]
   * @param {number} [options.settleDelayMs] - Extra wait once the page is ready.
   * @param {AbortSignal} [options.signal] - Tears down the headless browser
   *   when it aborts before the page is ready.
   * @returns {Promise<T>}
   */
  static getHeadlessExtractor(options) {
    return lazy.PagePortalSession.getHeadlessExtractor(options);
  }
}
