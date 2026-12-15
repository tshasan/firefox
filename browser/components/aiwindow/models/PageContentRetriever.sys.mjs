/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { XPCOMUtils } from "resource://gre/modules/XPCOMUtils.sys.mjs";
import {
  CountVectorizer,
  cosSim,
} from "chrome://global/content/ml/NLPUtils.sys.mjs";

/** @import { OpenedConnection } from "resource://gre/modules/Sqlite.sys.mjs" */
/** @typedef {"bm25"|"dense"|"hybrid"} RetrievalStrategy */

const lazy = XPCOMUtils.declareLazy({
  Sqlite: "resource://gre/modules/Sqlite.sys.mjs",
});

const MAX_QUERY_CHARS = 200;
const EMBEDDING_BATCH_SIZE = 24;
const RRF_RANK_CONSTANT = 60;
const FUZZY_MIN_LENGTH = 5;
const FUZZY_MAX_EDITS = 2;

const stopWords = new CountVectorizer().stopWords;

/**
 * @param {string} text
 * @returns {string[]}
 */
export function tokenize(text) {
  const words = text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const kept = words.filter(word => !stopWords.has(word));
  // A query made only of stop words still asks for something.
  return kept.length ? kept : words;
}

const FTS5_TOKENIZER = "porter unicode61 remove_diacritics 2";
const FTS5_WORDS_TOKENIZER = "unicode61 remove_diacritics 2";

function quoteTerm(term) {
  return '"' + term.replaceAll('"', '""') + '"';
}

/**
 * Chunks indexed by SQLite FTS5 in a short-lived in-memory database, which
 * ranks them with BM25 off the main thread. Close it when done.
 */
export class PageIndex {
  #storage;
  #db;
  #count;
  #vocabulary;

  /**
   * @param {mozIStorageAsyncConnection} connection
   * @param {OpenedConnection} db - The Sqlite.sys.mjs wrapper of connection.
   * @param {number} count - Number of chunks.
   */
  constructor(connection, db, count) {
    this.#storage = connection;
    this.#db = db;
    this.#count = count;
  }

  /**
   * @param {string[]} texts
   * @param {AbortSignal} [signal]
   * @returns {Promise<PageIndex>}
   */
  static async create(texts, signal) {
    signal?.throwIfAborted();
    const connection = await new Promise((resolve, reject) =>
      Services.storage.openAsyncDatabase("memory", 0, 0, (status, db) =>
        Components.isSuccessCode(status)
          ? resolve(db.QueryInterface(Ci.mozIStorageAsyncConnection))
          : reject(new Error(`Could not open the page index: ${status}`))
      )
    );
    let db;
    try {
      signal?.throwIfAborted();
      await new Promise((resolve, reject) =>
        connection.loadExtension("fts5", status =>
          Components.isSuccessCode(status)
            ? resolve()
            : reject(new Error(`Could not load FTS5: ${status}`))
        )
      );
      signal?.throwIfAborted();
      db = await lazy.Sqlite.wrapStorageConnection({ connection });
      signal?.throwIfAborted();
      await db.execute(
        `CREATE VIRTUAL TABLE chunks USING fts5(body, tokenize = "${FTS5_TOKENIZER}")`
      );
      signal?.throwIfAborted();
      const rows = texts.flatMap((body, id) => (body ? [{ id, body }] : []));
      if (rows.length) {
        await db.execute(
          "INSERT INTO chunks(rowid, body) VALUES (:id, :body)",
          rows
        );
        signal?.throwIfAborted();
      }
      return new PageIndex(connection, db, texts.length);
    } catch (error) {
      try {
        await db?.close();
      } finally {
        await new Promise(resolve => connection.asyncClose(resolve));
      }
      throw error;
    }
  }

  async #indexVocabulary(signal) {
    await this.#db.execute(
      `CREATE VIRTUAL TABLE words USING fts5(body, content = '',
                                             tokenize = "${FTS5_WORDS_TOKENIZER}")`
    );
    signal?.throwIfAborted();
    await this.#db.execute(
      "INSERT INTO words(rowid, body) SELECT rowid, body FROM chunks"
    );
    signal?.throwIfAborted();
    await this.#db.execute(
      "CREATE VIRTUAL TABLE vocabulary USING fts5vocab(words, row)"
    );
  }

  /**
   * Replace tokens that are not on the page with the closest page word, so
   * typos still match, using mozStorage's levenshteinDistance. Short tokens
   * are left alone because too many words are a few edits apart, and typos
   * rarely change the first letter.
   *
   * @param {string[]} tokens
   * @param {AbortSignal} [signal]
   * @returns {Promise<string[]>}
   */
  async correctTypos(tokens, signal) {
    signal?.throwIfAborted();
    const candidates = [...new Set(tokens)].filter(
      token => token.length >= FUZZY_MIN_LENGTH
    );
    if (!candidates.length) {
      return tokens;
    }
    const misses = await this.#db.execute(
      `SELECT key FROM json_each(:terms) AS terms
       WHERE NOT EXISTS (SELECT 1 FROM chunks WHERE chunks MATCH terms.value)`,
      { terms: JSON.stringify(candidates.map(quoteTerm)) }
    );
    signal?.throwIfAborted();
    const missing = new Set(
      misses.map(row => candidates[row.getResultByName("key")])
    );
    if (!missing.size) {
      return tokens;
    }
    this.#vocabulary ??= this.#indexVocabulary(signal);
    await this.#vocabulary;
    signal?.throwIfAborted();
    return Promise.all(
      tokens.map(async token => {
        if (!missing.has(token)) {
          return token;
        }
        // Swapped letters are one typo, but two edits for levenshteinDistance.
        const swaps = [];
        for (let i = 0; i < token.length - 1; i++) {
          swaps.push(
            token.slice(0, i) + token[i + 1] + token[i] + token.slice(i + 2)
          );
        }
        const [swap] = await this.#db.execute(
          `SELECT term FROM json_each(:swaps) AS swaps
           JOIN vocabulary ON term = swaps.value
           ORDER BY swaps.key
           LIMIT 1`,
          { swaps: JSON.stringify(swaps) }
        );
        signal?.throwIfAborted();
        if (swap) {
          return swap.getResultByName("term");
        }
        const [row] = await this.#db.execute(
          `SELECT term, levenshteinDistance(term, :token) AS distance
           FROM vocabulary
           WHERE substr(term, 1, 1) = substr(:token, 1, 1)
             AND abs(length(term) - length(:token)) <= :limit
             AND distance <= :limit
           ORDER BY distance, doc DESC, term
           LIMIT 1`,
          { token, limit: FUZZY_MAX_EDITS }
        );
        signal?.throwIfAborted();
        return row?.getResultByName("term") ?? token;
      })
    );
  }

  /**
   * BM25 score of every chunk against the tokens.
   *
   * @param {string[]} tokens
   * @returns {Promise<number[]>} Scores scaled so the best match is 1.
   */
  async scores(tokens) {
    const scores = new Array(this.#count).fill(0);
    const unique = [...new Set(tokens)];
    if (unique.length) {
      const rows = await this.#db.execute(
        "SELECT rowid, bm25(chunks) AS score FROM chunks WHERE chunks MATCH :query",
        { query: unique.map(quoteTerm).join(" OR ") }
      );
      // FTS5 reports better matches as more negative.
      for (const row of rows) {
        scores[row.getResultByName("rowid")] = -row.getResultByName("score");
      }
    }
    const max = Math.max(0, ...scores);
    return max ? scores.map(score => score / max) : scores;
  }

  async close() {
    try {
      await this.#db.close();
    } finally {
      await new Promise(resolve => this.#storage.asyncClose(resolve));
    }
  }
}

/**
 * @param {number[]} scores
 * @returns {number[]} Matching chunk IDs in descending score order.
 */
function rankedMatches(scores) {
  return scores
    .map((score, id) => ({ id, score }))
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score)
    .map(({ id }) => id);
}

async function bm25Rankings(texts, queries, { fuzzy, signal, maxQueries }) {
  const index = await PageIndex.create(texts, signal);
  const rankings = [];
  try {
    const seen = new Set();
    for (const query of queries) {
      signal?.throwIfAborted();
      const tokens = [...new Set(tokenize(query))];
      const expanded = fuzzy
        ? await index.correctTypos(tokens, signal)
        : tokens;
      signal?.throwIfAborted();
      const terms = [...new Set([...tokens, ...expanded])].sort();
      const key = terms.join(" ");
      if (!seen.has(key)) {
        seen.add(key);
        rankings.push(await index.scores(terms));
        if (rankings.length >= maxQueries) {
          break;
        }
      }
    }
    return rankings;
  } finally {
    await index.close();
  }
}

async function denseRankings(texts, queries, { embed, signal }) {
  const ids = texts.flatMap((text, id) => (text.trim() ? [id] : []));
  // Inference pads each batch to its longest input.
  ids.sort((a, b) => texts[a].length - texts[b].length);
  const rankings = queries.map(() => new Array(texts.length).fill(0));
  const inputs = queries.concat(ids.map(id => texts[id]));
  const queryVectors = [];
  // Keep just the query vectors and the current batch of passages.
  for (let i = 0; i < inputs.length; i += EMBEDDING_BATCH_SIZE) {
    signal?.throwIfAborted();
    const batch = inputs.slice(i, i + EMBEDDING_BATCH_SIZE);
    const vectors = await embed(batch);
    signal?.throwIfAborted();
    if (vectors.length != batch.length) {
      throw new Error("Incomplete page embeddings");
    }
    for (const [offset, vector] of vectors.entries()) {
      if (!vector?.length) {
        throw new Error("Empty page embedding");
      }
      const passage = i + offset - queries.length;
      if (passage < 0) {
        queryVectors.push(vector);
        continue;
      }
      for (const [q, query] of queryVectors.entries()) {
        const score = cosSim(query, vector);
        if (!Number.isFinite(score)) {
          throw new Error("Invalid page embedding");
        }
        rankings[q][ids[passage]] = Math.max(0, score);
      }
    }
  }
  return rankings;
}

function fuseRankings(rankings, count) {
  const matches = rankings.filter(scores => scores.some(Boolean));
  if (matches.length == 1) {
    return matches[0];
  }
  const scores = new Array(count).fill(0);
  for (const ranking of matches) {
    rankedMatches(ranking).forEach((id, rank) => {
      scores[id] += 1 / (RRF_RANK_CONSTANT + rank + 1);
    });
  }
  return scores;
}

/**
 * @param {string[]} texts - Chunk text. Empty entries were
 *   already read and are excluded from retrieval.
 * @param {string[]} queries - Primary query followed by alternate phrasings.
 * @param {object} options
 * @param {RetrievalStrategy} [options.strategy="bm25"]
 * @param {boolean} [options.fuzzy]
 * @param {number} options.maxQueries
 * @param {function(string[]): Promise<number[][]>} [options.embed] - Local batch embedding function.
 * @param {AbortSignal} [options.signal]
 * @returns {Promise<number[]>} BM25 or cosine scores, fused by reciprocal
 *   rank when combining multiple rankings, by chunk ID.
 */
export async function rankPageChunks(texts, queries, options) {
  const { strategy, embed, signal, maxQueries } = options;
  signal?.throwIfAborted();
  const trimmed = queries.map(query => query.trim().slice(0, MAX_QUERY_CHARS));
  const queryList = [...new Set(trimmed.filter(Boolean))];
  if (
    maxQueries <= 0 ||
    !queryList.length ||
    !texts.some(text => text.trim())
  ) {
    return new Array(texts.length).fill(0);
  }

  let rankings;
  if (embed && (strategy == "dense" || strategy == "hybrid")) {
    try {
      rankings = await denseRankings(
        texts,
        queryList.slice(0, maxQueries),
        options
      );
    } catch {
      signal?.throwIfAborted();
      // Keeping partial results would favor the shortest passages.
      ChromeUtils.addProfilerMarker(
        "SmartWindow",
        {},
        "Tool:get_page_content:embedding-fallback"
      );
    }
  }
  if (!rankings || strategy == "hybrid") {
    const lexical = await bm25Rankings(texts, queryList, options);
    rankings = lexical.concat(rankings ?? []);
  }
  signal?.throwIfAborted();
  return fuseRankings(rankings, texts.length);
}
