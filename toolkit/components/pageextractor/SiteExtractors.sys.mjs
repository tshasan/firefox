/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// @ts-check

/**
 * Site-specific handling, looked up from the page URL.
 */

/**
 * @import { GetTextOptions, ExtractionStrategy } from './PageExtractor.d.ts'
 */

import { XPCOMUtils } from "resource://gre/modules/XPCOMUtils.sys.mjs";

const lazy = XPCOMUtils.declareLazy({
  SearchStaticData:
    "moz-src:///toolkit/components/search/SearchStaticData.sys.mjs",
  shouldExtractYouTube:
    "moz-src:///toolkit/components/pageextractor/YouTubeExtraction.sys.mjs",
});

/**
 * @typedef {object} SiteExtractor
 * @property {string} name - Identifies the site.
 * @property {(url: URL, options: GetTextOptions) => boolean} matches - Whether
 *   the entry handles this read of the page at `url`.
 * @property {ExtractionStrategy} [domStrategy] - How the generic walk treats
 *   the page.
 */

/** @type {SiteExtractor[]} */
const SITE_EXTRACTORS = [
  {
    name: "google-search",
    matches: url =>
      lazy.SearchStaticData.getAlternateDomains(url.hostname).length &&
      url.pathname === "/search" &&
      url.searchParams.has("q"),
    // Filter out <cite> elements which contain URL breadcrumbs like
    // "https://www.example.com > path > to > page" that confuse LLMs.
    // Only format block anchors as markdown if they contain a cite element.
    domStrategy: {
      name: "google-search",
      filterSelector: "cite",
      formatBlockAnchorsAsMarkdown: true,
      formatBlockAnchorSelector: "cite",
    },
  },
  {
    name: "youtube",
    matches: url => lazy.shouldExtractYouTube(url),
    domStrategy: {
      name: "youtube",
      filterSelector: [
        "transcript-segment-view-model",
        "ytd-transcript-segment-renderer",
        "ytd-video-description-transcript-section-renderer",
        'button[aria-label="Show transcript"]',
        'button[aria-label="Transcript"]',
        "ytd-masthead",
        "ytd-watch-next-secondary-results-renderer",
        "ytd-comments",
        "ytd-merch-shelf-renderer",
      ].join(", "),
      formatBlockAnchorsAsMarkdown: false,
      formatBlockAnchorSelector: null,
    },
  },
];

/**
 * Finds the entry that handles a read. The first match wins.
 *
 * @param {URL | null} url - Null when the read has no parsable URL.
 * @param {GetTextOptions} options - Lets an entry turn down some reads.
 * @returns {SiteExtractor | null} null when no entry matches.
 */
export function findSiteExtractor(url, options) {
  if (!url) {
    return null;
  }
  return SITE_EXTRACTORS.find(site => site.matches(url, options)) || null;
}
