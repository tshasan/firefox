/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { rankPageChunks } from "moz-src:///toolkit/components/pageextractor/PageIndex.sys.mjs";

/** @typedef {Awaited<ReturnType<typeof rankPageChunks>>} RankedMatches */

const CHUNK_TARGET_CHARS = 220;
const CONTEXT_RADIUS = 2;
const TOP_MATCHES = 3;
const MIN_RELATIVE_BM25_SCORE = 0.3;
const SHORT_PAGE_CHARS =
  TOP_MATCHES * (2 * CONTEXT_RADIUS + 1) * CHUNK_TARGET_CHARS;
const GAP = "\n[…]\n";

/** @param {string} text */
function textForRanking(text) {
  // Index both "requestAnimationFrame" and "request Animation Frame".
  return text.replace(
    /\b\w*[a-z][A-Z]\w*\b/g,
    word => word + " " + word.replace(/([a-z])([A-Z])/g, "$1 $2")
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
  /** @type {Array<{segment: string, index: number}>} */
  const sentences = [];
  for (const { segment, index } of sentenceSegmenter.segment(text)) {
    const previous = sentences.at(-1);
    const marker = previous?.segment.endsWith("[")
      ? segment.match(/^[^\]\s]*\](?:\[[^\]\s]*\])*\s*/)?.[0]
      : null;
    if (!previous || !marker) {
      sentences.push({ segment, index });
      continue;
    }
    previous.segment += marker;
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
 * @param {number[]} [headingOffsets]
 * @returns {Array<{start: number, end: number, text: string, heading?: number}>}
 */
export function buildChunks(
  text,
  target = CHUNK_TARGET_CHARS,
  headingOffsets = []
) {
  if (!Number.isInteger(target) || target < 2) {
    throw new RangeError("A passage must fit at least one Unicode character.");
  }
  const chunks = [];
  let start = 0;
  let section = 0;
  let heading;
  while (start < text.length) {
    while (headingOffsets[section] <= start) {
      heading = chunks.length;
      section++;
    }
    let end = Math.min(headingOffsets[section] ?? text.length, text.length);
    if (heading === chunks.length) {
      const newline = text.indexOf("\n", start);
      if (newline >= 0) {
        end = newline + 1;
      }
    }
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
    chunks.push({ start, end, heading, text: text.slice(start, end) });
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
  yield ids[ids.length - 1];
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
 * @param {RankedMatches} matches
 * @param {number} budget
 * @param {string} [query]
 * @yields {number}
 */
function* retrievalOrder(chunks, available, matches, budget, query = "") {
  /** @param {number} id */
  const startsBlock = id => !id || chunks[id - 1].text.endsWith("\n");
  if (matches.length) {
    // Cover each query term before expanding any one match into context.
    for (const { id, coversNewTerm } of matches) {
      if (coversNewTerm) {
        yield id;
      }
    }
    const top = matches.slice(0, TOP_MATCHES).map(match => match.id);
    yield* top;
    for (const id of top) {
      if (chunks[id].heading !== undefined) {
        yield chunks[id].heading;
      }
    }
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
    for (const { id } of matches) {
      yield id;
      for (let distance = 1; distance <= CONTEXT_RADIUS; distance++) {
        yield id + distance;
        yield id - distance;
      }
    }
    return;
  }
  // Prefer the start of a two-passage paragraph to its continuation.
  /** @param {number} id */
  const sample = id => (!startsBlock(id) && startsBlock(id - 1) ? id - 1 : id);
  yield available[0];
  for (const id of spread(available.filter(i => chunks[i].heading === i))) {
    yield id;
    yield id + 1;
  }
  yield sample(available[available.length - 1]);
  yield sample(available[Math.floor((available.length - 1) / 2)]);
  yield* spread(available.filter(startsBlock));
  yield* spread(available);
}

/**
 * @param {ReturnType<typeof buildChunks>} chunks
 * @param {number[]} available
 * @param {RankedMatches} matches
 * @param {number} budget
 * @param {string} [query]
 * @returns {Set<number>} IDs of the selected chunks.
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
    if (selected.has(id - 1)) {
      cost -= GAP.length;
    }
    if (selected.has(id + 1)) {
      cost -= GAP.length;
    }
    if (cost <= budget) {
      selected.add(id);
      seen.add(key);
      budget -= cost;
    }
  }

  return selected;
}

/**
 * @param {string} text
 * @param {string} header
 * @param {number} budget
 */
function clipPassage(text, header, budget) {
  if (header.length + 2 > budget) {
    header = "[Partial]\n".slice(0, budget);
  }
  let end = budget - header.length;
  if (end && (text.codePointAt(end - 1) ?? 0) > 0xffff) {
    end--;
  }
  return header + text.slice(0, end);
}

/**
 * @param {object} input
 * @param {number[]} [input.headingOffsets] - Section starts in document order.
 * @param {string} input.text - PageExtractor output.
 * @param {string} [input.query] - Omit for a page-wide overview.
 * @param {number} input.budget - Includes the header and gap markers.
 * @param {AbortSignal} [input.signal]
 * @returns {Promise<string>}
 */
export async function fitPageContent({
  text,
  headingOffsets,
  query = "",
  budget,
  signal,
}) {
  signal?.throwIfAborted();
  if (budget <= 0) {
    return "";
  }
  query = query.trim();
  if (text.length <= budget && (!query || text.length <= SHORT_PAGE_CHARS)) {
    return text;
  }

  const chunks = buildChunks(text, CHUNK_TARGET_CHARS, headingOffsets);
  const ids = [];
  for (let i = 0; i < chunks.length; i++) {
    if (chunks[i].text.trim()) {
      ids.push(i);
    }
  }
  if (!ids.length) {
    return "";
  }

  /** @type {RankedMatches} */
  let matches = [];
  if (query) {
    const ranked = await rankPageChunks(
      chunks.map(chunk => textForRanking(chunk.text)),
      query,
      signal
    );
    if (!ranked.length && text.length <= budget) {
      return text;
    }
    matches = ranked.filter(
      (match, i) =>
        i < TOP_MATCHES ||
        match.coversNewTerm ||
        match.score >= MIN_RELATIVE_BM25_SCORE
    );
  }

  let mode = "Sampled passages";
  if (query) {
    mode = matches.length
      ? "Matches and context"
      : "No matches. Sampled passages";
  }
  const header = `[This page has ${text.length} characters. ${mode}.]\n`;
  const selected = selectPassages(
    chunks,
    ids,
    matches,
    budget - header.length,
    query
  );
  if (!selected.size) {
    return clipPassage(chunks[matches[0]?.id ?? ids[0]].text, header, budget);
  }
  if (selected.size == chunks.length) {
    return text;
  }
  let body = "";
  for (const id of ids) {
    if (selected.has(id)) {
      if (body && !selected.has(id - 1)) {
        body += GAP;
      }
      body += chunks[id].text;
    }
  }
  return header + body.trim();
}
