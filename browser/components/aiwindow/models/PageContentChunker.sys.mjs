/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { rankPageChunks } from "moz-src:///browser/components/aiwindow/models/PageContentRetriever.sys.mjs";

/** @import { RetrievalStrategy } from "moz-src:///browser/components/aiwindow/models/PageContentRetriever.sys.mjs" */

const CHUNK_TARGET_CHARS = 220;
const CONTEXT_RADIUS = 2;
const TOP_MATCHES = 3;
const GAP = "\n[…]\n";
const DEFAULT_ALTERNATE_QUERIES = 3;
const MARKDOWN_LINK_REGEX = /(?<!\\)\[((?:\\.|[^\\[\]])*)\]\(([^)\s]*)\)/g;
const MARKDOWN_ESCAPE_REGEX = /\\([\[\]()])/g;

/**
 * How results that only make sense together with an earlier read of the same
 * page start. Prompt compaction keeps the earlier read when it sees one.
 */
const FOLLOW_UP_HEADERS = Object.freeze([
  "[Partial]",
  "[More of this page",
  "[Showing more of this page",
  "[No other part of this page",
  "[This page was already read",
  "[The whole page was already returned",
  "[Characters ",
  "[Nothing from character ",
]);

const PARTIAL_READ_HEADERS = [
  "[Partial]",
  "[This page has ",
  "[More of this page",
  "[Showing more of this page",
  "[Characters ",
];

function hasReadHeader(text, headers) {
  const start = text.indexOf("\n\n");
  return (
    start >= 0 && headers.some(header => text.startsWith(header, start + 2))
  );
}

/**
 * @param {string} text - A get_page_content result.
 * @returns {boolean} Whether it continues an earlier read of the page.
 */
export function isFollowUpRead(text) {
  return hasReadHeader(text, FOLLOW_UP_HEADERS);
}

/**
 * @param {string} text - A get_page_content result.
 * @returns {boolean} Whether it holds only part of the page.
 */
export function isPartialRead(text) {
  return hasReadHeader(text, PARTIAL_READ_HEADERS);
}

/**
 * The options get_page_content's chunked reads use. Tests and evals can turn
 * them off to compare.
 */
export const DEFAULT_PAGE_STRATEGIES = Object.freeze({
  stripLinks: true,
  fuzzy: true,
});

function stripLinks(text) {
  return text.replace(MARKDOWN_LINK_REGEX, (_, label) =>
    label.replace(MARKDOWN_ESCAPE_REGEX, "$1")
  );
}

function textForRanking(text) {
  // Index both "requestAnimationFrame" and "request Animation Frame".
  return text.replace(
    /\b\w*[a-z][A-Z]\w*\b/g,
    word => word + " " + word.replace(/([a-z])([A-Z])/g, "$1 $2")
  );
}

/**
 * @param {string} url
 * @returns {string} The URL without its fragment, decoded, for comparing pages.
 */
function pageOf(url) {
  const page = url.split("#")[0];
  try {
    return decodeURI(page);
  } catch {
    return page;
  }
}

/**
 * Links to places on the same page, such as reference markers and tables of
 * contents, cost a lot of the budget on some pages (15-30% of Wikipedia and
 * RFC pages) and lead nowhere new.
 *
 * @param {string} text
 * @param {string} pageUrl
 * @returns {string} The text with such links reduced to their label.
 */
export function stripSamePageLinks(text, pageUrl) {
  const page = pageOf(pageUrl);
  return text.replace(MARKDOWN_LINK_REGEX, (link, label, url) =>
    url.startsWith("#") || (url.includes("#") && pageOf(url) == page)
      ? label.replace(MARKDOWN_ESCAPE_REGEX, "$1")
      : link
  );
}

const sentenceSegmenter = new Intl.Segmenter(undefined, {
  granularity: "sentence",
});

/**
 * The sentences of a text, as Intl.Segmenter finds them, except that
 * reference markers such as "[30]" stay with the sentence they follow:
 * Intl.Segmenter ends a sentence inside them ("mode.[" and "30] Next …").
 *
 * @param {string} text
 * @returns {Array<{segment: string, index: number}>}
 */
export function segmentSentences(text) {
  const sentences = [];
  for (const { segment, index } of sentenceSegmenter.segment(text)) {
    const marker = sentences.at(-1)?.segment.endsWith("[")
      ? segment.match(/^[^\]\s]*\](?:\[[^\]\s]*\])*\s*/)?.[0]
      : null;
    if (!marker) {
      sentences.push({ segment, index });
      continue;
    }
    sentences.at(-1).segment += marker;
    if (marker.length < segment.length) {
      sentences.push({
        segment: segment.slice(marker.length),
        index: index + marker.length,
      });
    }
  }
  return sentences;
}

/**
 * Keep offsets in the extracted text so adjacent passages can be rejoined
 * verbatim. Prefer the block breaks PageExtractor already supplies.
 *
 * @param {string} text
 * @param {number} [target]
 * @returns {Array<{start: number, end: number, text: string}>}
 */
export function buildChunks(text, target = CHUNK_TARGET_CHARS) {
  if (!Number.isInteger(target) || target < 2) {
    throw new RangeError("A passage must fit at least one Unicode character.");
  }
  const chunks = [];
  let start = 0;
  while (start < text.length) {
    let end = text.length;
    if (end - start > target) {
      const window = text.slice(start, start + target);
      let cut = window.lastIndexOf("\n") + 1;
      if (!cut) {
        cut = segmentSentences(window).at(-1)?.index ?? 0;
        if (cut < target / 2) {
          cut = window.lastIndexOf(" ") + 1;
        }
      }
      if (!cut) {
        cut = target;
        if (/[\uD800-\uDBFF]$/.test(window)) {
          cut--;
        }
      }
      end = start + cut;
    }
    chunks.push({ start, end, text: text.slice(start, end) });
    start = end;
  }
  return chunks;
}

/**
 * Sample the ends, then bisect the remaining gaps. A smaller budget still
 * reaches the end of a page without headings.
 *
 * @param {number[]} ids
 * @yields {number}
 */
function* spread(ids) {
  if (!ids.length) {
    return;
  }
  yield ids[0];
  if (ids.length === 1) {
    return;
  }
  yield ids.at(-1);
  const gaps = [[0, ids.length - 1]];
  for (const [left, right] of gaps) {
    if (right - left > 1) {
      const mid = Math.floor((left + right) / 2);
      yield ids[mid];
      gaps.push([left, mid], [mid, right]);
    }
  }
}

/**
 * Expand the strongest matches into adjacent context. Sample across the
 * page only for an overview or when there are no matches.
 *
 * @param {ReturnType<typeof buildChunks>} chunks
 * @param {number[]} available
 * @param {number[]} matches
 * @param {number} budget
 * @param {string} [query]
 * @yields {number}
 */
function* retrievalOrder(chunks, available, matches, budget, query) {
  const startsBlock = id => !id || chunks[id - 1].text.endsWith("\n");
  if (matches.length) {
    const top = matches.slice(0, TOP_MATCHES);
    yield* top;
    const name = query.trim().toLowerCase();
    const heading = top.find(id => {
      const lines = chunks[id].text.split("\n");
      // A chunk can start or end in the middle of a line.
      const first = startsBlock(id) ? 0 : 1;
      return lines
        .slice(first, -1)
        .some(line => line.trim().toLowerCase() === name);
    });
    if (heading !== undefined) {
      const end = chunks[heading].end + budget;
      for (
        let id = heading + 1;
        id < chunks.length && chunks[id].start < end;
        id++
      ) {
        yield id;
      }
    }
    for (const id of matches) {
      yield id;
      for (let distance = 1; distance <= CONTEXT_RADIUS; distance++) {
        yield id + distance;
        yield id - distance;
      }
    }
    return;
  }
  // Prefer the start of a two-passage paragraph to its continuation.
  const sample = id => (!startsBlock(id) && startsBlock(id - 1) ? id - 1 : id);
  yield available[0];
  yield sample(available.at(-1));
  yield sample(available[Math.floor((available.length - 1) / 2)]);
  yield* spread(available.filter(startsBlock));
  yield* spread(available);
}

/**
 * @param {ReturnType<typeof buildChunks>} chunks
 * @param {number[]} available
 * @param {number[]} matches
 * @param {number} budget
 * @param {string} [query]
 * @returns {PageRange[]}
 */
function selectPassages(chunks, available, matches, budget, query) {
  const remaining = new Set(available);
  const selected = new Set();
  const seen = new Set();
  for (const id of retrievalOrder(chunks, available, matches, budget, query)) {
    if (!remaining.delete(id)) {
      continue;
    }
    const { text } = chunks[id];
    const key = text.trim();
    if (seen.has(key)) {
      continue;
    }
    // A passage may add a gap, extend a run, or join two runs.
    let cost = text.length + (selected.size ? GAP.length : 0);
    if (selected.has(id - 1) && chunks[id - 1].end == chunks[id].start) {
      cost -= GAP.length;
    }
    if (selected.has(id + 1) && chunks[id].end == chunks[id + 1].start) {
      cost -= GAP.length;
    }
    if (cost <= budget) {
      selected.add(id);
      seen.add(key);
      budget -= cost;
    }
  }

  return available
    .filter(id => selected.has(id))
    .map(id => {
      const { start, end } = chunks[id];
      return { start, end };
    });
}

/**
 * @typedef {{start: number, end: number}} PageRange
 * @typedef {object} PageCoverage
 * @property {string} snapshot - Digest of the extracted text before clipping.
 * @property {PageRange[]} ranges - Half-open offsets in page order.
 * @property {boolean} complete - All the text has been returned.
 * @property {boolean} continues - Earlier results still belong in the prompt.
 *
 * @typedef {object} PageReadOptions
 * @property {boolean} [stripLinks] - Keep only link labels on long pages.
 * @property {boolean} [fuzzy] - Correct misspelled query terms.
 * @property {RetrievalStrategy} [strategy] - Ranking method.
 * @property {function(string[]): Promise<number[][]>} [embed] - Embed one batch locally.
 * @property {number} [maxAlternateQueries] - Limit on alternative phrasings.
 * @property {string[]} [queries] - Previous and alternate queries.
 * @property {number} [startAt] - Character offset for an ordered read.
 * @property {PageCoverage|string} [previous] - Earlier coverage or a legacy result.
 */

function mergeRanges(ranges) {
  const merged = [];
  for (const { start, end } of ranges) {
    const last = merged.at(-1);
    if (last && start <= last.end) {
      last.end = Math.max(end, last.end);
    } else if (start < end) {
      merged.push({ start, end });
    }
  }
  return merged;
}

function unreadRanges(length, seen, start) {
  const ranges = [];
  for (const range of seen) {
    if (start < range.start) {
      ranges.push({ start, end: range.start });
    }
    start = Math.max(start, range.end);
  }
  if (start < length) {
    ranges.push({ start, end: length });
  }
  return ranges;
}

// Older tool results have text but no recorded source offsets.
function rangesFromText(text, previous) {
  const body = previous.startsWith("Content from ")
    ? previous.slice(previous.indexOf("\n\n") + 2)
    : previous;
  const passages = PARTIAL_READ_HEADERS.some(header => body.startsWith(header))
    ? body.slice(body.indexOf("\n") + 1)
    : body;
  const ranges = [];
  let from = 0;
  for (const passage of passages.split(GAP)) {
    const start = text.indexOf(passage, from);
    if (start >= 0 && passage.length) {
      from = start + passage.length;
      ranges.push({ start, end: from });
    }
  }
  return ranges;
}

function boundary(text, offset) {
  return offset && offset < text.length && text.codePointAt(offset - 1) > 0xffff
    ? offset - 1
    : offset;
}

function readInOrder(text, available, start, budget) {
  if (!available.length) {
    return {
      content:
        `[Nothing from character ${start} on that earlier results didn't already show.]`.slice(
          0,
          budget
        ),
      ranges: [],
    };
  }
  const first = available[0].start;
  const last = available.at(-1).end;
  const header = end =>
    `[Characters ${first}–${end} of this page (${text.length} characters). ` +
    (end < last
      ? `Continue with start_at ${end}.]\n`
      : "No further passages.]\n");
  const reserve = Math.max(header(last - 1).length, header(last).length);
  if (reserve + 2 > budget) {
    return clipPassage(text, first, available[0].end, budget);
  }
  let room = budget - reserve;
  const ranges = [];
  for (const range of available) {
    const end = boundary(text, Math.min(range.start + room, range.end));
    if (end <= range.start) {
      break;
    }
    ranges.push({ start: range.start, end });
    room -= end - range.start + GAP.length;
    if (room <= 0 || end < range.end) {
      break;
    }
  }
  const body = ranges
    .map(range => text.slice(range.start, range.end))
    .join(GAP);
  return { content: header(ranges.at(-1)?.end ?? first) + body, ranges };
}

function clipPassage(text, start, end, budget, header = "[Partial]\n") {
  if (header.length + 2 > budget) {
    header = "[Partial]\n".slice(0, budget);
  }
  end = boundary(text, Math.min(end, start + budget - header.length));
  return { content: header + text.slice(start, end), ranges: [{ start, end }] };
}

async function selectContent(
  text,
  available,
  query,
  budget,
  options,
  signal,
  continues
) {
  const chunks = [];
  const ids = [];
  for (const range of available) {
    for (const chunk of buildChunks(text.slice(range.start, range.end))) {
      chunk.start += range.start;
      chunk.end += range.start;
      if (chunk.text.trim()) {
        ids.push(chunks.length);
      }
      chunks.push(chunk);
    }
  }
  if (!ids.length) {
    return {
      content: "[No other part of this page is left to read.]".slice(0, budget),
      ranges: [],
    };
  }

  let matches = [];
  if (query?.trim()) {
    const texts = new Array(chunks.length).fill("");
    for (const id of ids) {
      texts[id] = textForRanking(chunks[id].text);
    }
    const scores = await rankPageChunks(
      texts,
      [query, ...(options.queries ?? [])],
      {
        strategy: options.strategy,
        fuzzy: options.fuzzy,
        maxQueries:
          (options.maxAlternateQueries ?? DEFAULT_ALTERNATE_QUERIES) + 2,
        embed: options.embed,
        signal,
      }
    );
    matches = ids
      .filter(id => scores[id] > 0)
      .sort((a, b) => scores[b] - scores[a]);
  }
  const label = continues
    ? "More of this page"
    : `This page has ${text.length} characters`;
  let mode = "Sampled passages";
  if (query?.trim()) {
    mode = matches.length
      ? "Matches and context"
      : "No matches. Sampled passages";
  }
  const header = `[${label}. ${mode}.]\n`;
  const ranges = mergeRanges(
    selectPassages(chunks, ids, matches, budget - header.length, query)
  );
  if (!ranges.length) {
    const { start, end } = chunks[matches[0] ?? ids[0]];
    return clipPassage(text, start, end, budget, header);
  }
  const body = ranges
    .map(range => text.slice(range.start, range.end))
    .join(GAP)
    .trim();
  return { content: header + body, ranges };
}

/**
 * @param {object} input
 * @param {string} input.text - PageExtractor output.
 * @param {string} [input.query] - Omit for a page-wide overview.
 * @param {number} input.budget - Includes the header and gap markers.
 * @param {AbortSignal} [input.signal]
 * @param {PageReadOptions} [input.options]
 * @returns {Promise<{content: string, coverage: PageCoverage}>}
 */
export async function readPageContent({
  text,
  query,
  budget,
  signal,
  options = {},
}) {
  signal?.throwIfAborted();
  const { startAt, previous } = options;
  const paging = Number.isInteger(startAt);
  const bytes = new TextEncoder().encode(text);
  const snapshot = new Uint8Array(
    await crypto.subtle.digest("SHA-256", bytes)
  ).toHex();
  signal?.throwIfAborted();
  const same = typeof previous == "object" && previous?.snapshot === snapshot;
  const fullText = text;
  if (options.stripLinks && (paging || text.length > budget || previous)) {
    text = stripLinks(text);
  }
  let seen = same ? previous.ranges : [];
  if (typeof previous == "string" && previous) {
    seen = rangesFromText(
      text,
      options.stripLinks ? stripLinks(previous) : previous
    );
  }
  const continues = same || !!seen.length;
  const coverage = { snapshot, ranges: seen, complete: false, continues };
  if (budget <= 0) {
    return { content: "", coverage };
  }
  if (same && previous.complete) {
    return {
      content:
        "[The whole page was already returned in an earlier result.]".slice(
          0,
          budget
        ),
      coverage: { ...coverage, complete: true },
    };
  }
  if (!paging && !continues && text.length <= budget) {
    return {
      content: fullText.length <= budget ? fullText : text,
      coverage: { ...coverage, complete: true },
    };
  }
  let offset = paging ? startAt : 0;
  if (offset < 0) {
    offset += text.length;
  }
  const start = boundary(text, Math.max(0, Math.min(offset, text.length)));
  const available = unreadRanges(text.length, seen, start);
  const { content, ranges } = paging
    ? readInOrder(text, available, start, budget)
    : await selectContent(
        text,
        available,
        query,
        budget,
        options,
        signal,
        continues
      );
  coverage.ranges = mergeRanges(
    [...seen, ...ranges].sort((a, b) => a.start - b.start)
  );
  coverage.complete =
    coverage.ranges.length == 1 &&
    coverage.ranges[0].start == 0 &&
    coverage.ranges[0].end == text.length;
  return { content, coverage };
}

/**
 * @param {Parameters<typeof readPageContent>[0]} input
 * @returns {Promise<string>}
 */
export async function fitPageContent(input) {
  return (await readPageContent(input)).content;
}
