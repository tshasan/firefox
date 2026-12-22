/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { XPCOMUtils } from "resource://gre/modules/XPCOMUtils.sys.mjs";
import { CountVectorizer } from "chrome://global/content/ml/NLPUtils.sys.mjs";

/** @import { OpenedConnection } from "resource://gre/modules/Sqlite.sys.mjs" */

const lazy = XPCOMUtils.declareLazy({
  Sqlite: "resource://gre/modules/Sqlite.sys.mjs",
});

const MAX_QUERY_CHARS = 200;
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

/** @param {string} term */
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
  /** @type {Promise<void> | undefined} */
  #vocabulary;

  /**
   * @param {mozIStorageAsyncConnection} connection
   * @param {OpenedConnection} db - The Sqlite.sys.mjs wrapper of connection.
   */
  constructor(connection, db) {
    this.#storage = connection;
    this.#db = db;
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
      return new PageIndex(connection, db);
    } catch (error) {
      try {
        await db?.close();
      } finally {
        await new Promise(resolve => connection.asyncClose(resolve));
      }
      throw error;
    }
  }

  /** @param {AbortSignal} [signal] */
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
   * @param {string[]} tokens
   * @returns {Promise<Array<{id: number, score: number, coversNewTerm: boolean}>>}
   */
  async scores(tokens) {
    // FTS5's default rank is negative BM25. Sum the per-term contributions
    // so we also know which terms matched, including stems and accents.
    const rows = await this.#db.execute(
      `SELECT chunks.rowid AS id, -sum(chunks.rank) AS score,
              group_concat(terms.key) AS hits
       FROM json_each(:terms) AS terms CROSS JOIN chunks
       WHERE chunks MATCH terms.value
       GROUP BY chunks.rowid
       ORDER BY score DESC, chunks.rowid`,
      { terms: JSON.stringify(tokens.map(quoteTerm)) }
    );
    const best = rows[0]?.getResultByName("score");
    const covered = new Set();
    const matches = [];
    for (const row of rows) {
      const previous = covered.size;
      for (const term of row.getResultByName("hits").split(",")) {
        covered.add(term);
      }
      matches.push({
        id: row.getResultByName("id"),
        score: row.getResultByName("score") / best,
        coversNewTerm: covered.size > previous,
      });
    }
    return matches;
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
 * @param {string[]} texts
 * @param {string} query
 * @param {AbortSignal} [signal]
 * @returns {ReturnType<PageIndex["scores"]>} Matches in descending score order.
 */
export async function rankPageChunks(texts, query, signal) {
  signal?.throwIfAborted();
  const tokens = [...new Set(tokenize(query.trim().slice(0, MAX_QUERY_CHARS)))];
  if (!tokens.length) {
    return [];
  }
  const index = await PageIndex.create(texts, signal);
  try {
    const corrected = await index.correctTypos(tokens, signal);
    signal?.throwIfAborted();
    const scores = await index.scores([...new Set(corrected)].sort());
    signal?.throwIfAborted();
    return scores;
  } finally {
    await index.close();
  }
}
