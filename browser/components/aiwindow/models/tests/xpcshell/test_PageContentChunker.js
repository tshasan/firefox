/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

const {
  DEFAULT_PAGE_STRATEGIES,
  buildChunks,
  fitPageContent,
  isFollowUpRead,
  isPartialRead,
  readPageContent,
} = ChromeUtils.importESModule(
  "moz-src:///browser/components/aiwindow/models/PageContentChunker.sys.mjs"
);

const { PageIndex, rankPageChunks, tokenize } = ChromeUtils.importESModule(
  "moz-src:///browser/components/aiwindow/models/PageContentRetriever.sys.mjs"
);

add_task(async function test_bm25_ignores_embeddings() {
  const texts = ["Window and tab settings.", "The restaurant opens at noon."];
  const queries = ["tab settings"];
  let embedded = false;
  const embed = async inputs => {
    embedded = true;
    return inputs.map(() => [1, 0]);
  };
  const scores = await rankPageChunks(texts, queries, { maxQueries: 1, embed });
  Assert.greater(scores[0], scores[1]);
  Assert.equal(scores[1], 0);
  Assert.deepEqual(
    await rankPageChunks(texts, queries, {
      strategy: "bm25",
      maxQueries: 1,
      embed,
    }),
    scores
  );
  Assert.ok(!embedded, "Neither default nor explicit BM25 uses embeddings.");
});

add_task(async function test_dense_and_hybrid_embed_every_available_chunk() {
  const decoys = Array.from({ length: 30 }, (_, i) => `Hotel booking #${i}.`);
  const room = "Reserve a room for two.";
  const meal = "Ask for a table at seven.";
  const texts = [...decoys, "", "  ", room, meal];
  for (const strategy of ["dense", "hybrid"]) {
    for (const primary of ["hotel booking", "overnight lodging"]) {
      const alternate = "restaurant dining";
      const batches = [];
      const embed = async inputs => {
        batches.push([...inputs]);
        return inputs.map(input => {
          if (input === primary || input === room) {
            return [1, 0, 0];
          }
          if (input === alternate || input === meal) {
            return [0, 1, 0];
          }
          return [0, 0, 1];
        });
      };

      const scores = await rankPageChunks(texts, [primary, alternate], {
        strategy,
        maxQueries: 2,
        embed,
      });
      Assert.deepEqual(
        [...new Set(batches.flat())].sort(),
        [...decoys, room, meal, primary, alternate].sort(),
        `${strategy} sends both queries and every nonblank chunk for "${primary}".`
      );
      Assert.ok(
        batches.every(batch => batch.length <= 24),
        "Batches are bounded."
      );
      Assert.greater(scores.at(-2), 0, "The primary query finds a late match.");
      Assert.greater(
        scores.at(-1),
        0,
        "The alternate finds another late match."
      );
      Assert.deepEqual(
        scores.slice(-4, -2),
        [0, 0],
        "Blank chunks stay excluded."
      );
      if (strategy === "dense" || primary === "overnight lodging") {
        Assert.ok(
          scores.slice(0, decoys.length).every(score => score === 0),
          "Lexical decoys receive no score."
        );
      }
    }
  }
});

add_task(async function test_hybrid_fuses_complementary_ranks() {
  const query = "aurora protocol";
  const texts = [
    "Aurora protocol.",
    "Aurora protocol architecture and operations manual.",
    "Northern lights handbook.",
  ];
  const vectors = new Map([
    [query, [1, 0]],
    [texts[0], [0, 1]],
    [texts[1], [1, 1]],
    [texts[2], [1, 0]],
  ]);
  const rank = strategy =>
    rankPageChunks(texts, [query], {
      strategy,
      maxQueries: 1,
      embed: async inputs => inputs.map(input => vectors.get(input)),
    });
  const bm25 = await rank("bm25");
  Assert.greater(bm25[0], bm25[1]);
  Assert.equal(bm25[2], 0);
  const dense = await rank("dense");
  Assert.greater(dense[2], dense[1]);
  Assert.equal(dense[0], 0);
  const hybrid = await rank("hybrid");
  Assert.greater(hybrid[1], hybrid[0], "The shared hit beats the lexical hit.");
  Assert.greater(hybrid[1], hybrid[2], "The shared hit beats the dense hit.");
});

add_task(async function test_embedding_failure_falls_back_to_bm25() {
  const texts = [
    "Window and tab settings.",
    ...Array.from({ length: 30 }, (_, i) => `Restaurant menu #${i}.`),
  ];
  const queries = ["tab settings"];
  const bm25 = await rankPageChunks(texts, queries, { maxQueries: 1 });
  Assert.greater(bm25[0], 0);
  for (const strategy of ["dense", "hybrid"]) {
    let batches = 0;
    for (const [reason, embed] of [
      ["no embedder", undefined],
      ["model rejected", () => Promise.reject(new Error("Model unavailable"))],
      [
        "malformed batch",
        async inputs => {
          batches++;
          return batches === 1 ? inputs.map(() => [1, 0]) : [];
        },
      ],
    ]) {
      Assert.deepEqual(
        await rankPageChunks(texts, queries, {
          strategy,
          maxQueries: 1,
          embed,
        }),
        bm25,
        `${strategy} returns BM25 scores with ${reason}.`
      );
    }
    Assert.greater(batches, 1, "A batch failed after valid embeddings.");
  }
});

add_task(async function test_embedding_abort_does_not_fall_back() {
  for (const strategy of ["dense", "hybrid"]) {
    const controller = new AbortController();
    await Assert.rejects(
      rankPageChunks(["Window and tab settings."], ["tab settings"], {
        strategy,
        maxQueries: 1,
        signal: controller.signal,
        embed: async inputs => {
          controller.abort(
            new DOMException("Canceled embedding", "AbortError")
          );
          return inputs.map(() => [1, 0]);
        },
      }),
      /Canceled embedding/
    );
  }
});

// Uses a real in-memory connection as in test_sqlite.js.
add_task(async function test_bm25_abort_stops_typo_correction() {
  const { Sqlite } = ChromeUtils.importESModule(
    "resource://gre/modules/Sqlite.sys.mjs"
  );
  const controller = new AbortController();
  const statementsAfterAbort = [];
  const wrapStorageConnection = Sqlite.wrapStorageConnection;
  try {
    Sqlite.wrapStorageConnection = async options => {
      const db = await wrapStorageConnection(options);
      const execute = db.execute;
      Object.defineProperty(db, "execute", {
        value(sql, ...args) {
          if (controller.signal.aborted) {
            statementsAfterAbort.push(sql);
          }
          const pending = execute.call(this, sql, ...args);
          if (sql.startsWith("SELECT key FROM json_each(:terms)")) {
            controller.abort(new DOMException("Canceled BM25", "AbortError"));
          }
          return pending;
        },
      });
      return db;
    };
    await Assert.rejects(
      rankPageChunks(["Window settings.", "Restaurant menu."], ["settiings"], {
        maxQueries: 1,
        fuzzy: true,
        signal: controller.signal,
      }),
      /Canceled BM25/
    );
    Assert.deepEqual(
      statementsAfterAbort,
      [],
      "No further SQL is queued after cancellation."
    );
  } finally {
    Sqlite.wrapStorageConnection = wrapStorageConnection;
  }
});

add_task(async function test_repeated_query_terms_do_not_add_votes() {
  const texts = ["Window and tab settings.", "The restaurant opens at noon."];
  const primary = "tab settings";
  const queries = [primary, "settings tab tab", "restaurant"];
  const expected = await rankPageChunks(texts, [primary, "restaurant"], {
    maxQueries: 2,
  });
  Assert.greater(expected[1], 0);
  Assert.deepEqual(
    await rankPageChunks(texts, queries, { maxQueries: 3 }),
    expected,
    "Equivalent terms contribute only one ranking."
  );
  Assert.deepEqual(
    await rankPageChunks(texts, queries, { maxQueries: 2 }),
    expected,
    "A duplicate does not consume the slot for a different query."
  );
});

function paragraph(topic, n = 6) {
  return Array.from(
    { length: n },
    (_, i) => `Sentence ${i} is about ${topic} and nothing else.`
  ).join(" ");
}

function pageWithBuriedFact() {
  return [
    paragraph("the introduction"),
    ...Array.from({ length: 20 }, (_, i) => paragraph(`history ${i}`)),
    "The walrus ledger opened in 1998.",
    ...Array.from({ length: 20 }, (_, i) => paragraph(`features ${i}`)),
    "The zebra-crossing sandbox shipped in version 57.",
  ].join("\n");
}

add_task(function test_buildChunks_preserves_source_offsets() {
  const text = [
    "  Run this:",
    ...Array.from({ length: 100 }, (_, i) => `    step${i}();`),
    "",
    "The same prefix. ".repeat(20),
    "🙂".repeat(250),
  ].join("\n");
  const chunks = buildChunks(text, 101);
  Assert.equal(chunks.map(chunk => chunk.text).join(""), text);
  for (const chunk of chunks) {
    Assert.equal(chunk.text, text.slice(chunk.start, chunk.end));
    Assert.lessOrEqual(chunk.text.length, 101);
    Assert.ok(chunk.text.isWellFormed(), "A split preserves surrogate pairs.");
  }
  Assert.stringContains(chunks[0].text, "Run this:\n    step0();");
});

add_task(function test_buildChunks_splits_long_blocks() {
  const chunks = buildChunks(paragraph("one long block", 60), 500);
  Assert.greater(chunks.length, 1);
  Assert.ok(chunks.every(c => c.text.length <= 500));
  Assert.ok(
    chunks.slice(0, -1).every(c => c.text.trimEnd().endsWith(".")),
    "Long blocks split at sentence ends."
  );
});

add_task(function test_buildChunks_splits_cjk_at_sentence_ends() {
  const sentence = "東京タワーは、東京都港区芝公園にある総合電波塔です。";
  const chunks = buildChunks(sentence.repeat(40), 500);
  Assert.greater(chunks.length, 1);
  Assert.ok(
    chunks.every(c => c.text.endsWith("。")),
    "Text without spaces splits at sentence ends."
  );
});

add_task(function test_tokenize() {
  Assert.deepEqual(tokenize("The Firefox 57 Quantum, für Käse!"), [
    "firefox",
    "57",
    "quantum",
    "für",
    "käse",
  ]);
  Assert.deepEqual(
    tokenize("Is there anything beyond that?"),
    ["is", "there", "anything", "beyond", "that"],
    "A query made only of stop words keeps them."
  );
});

add_task(async function test_PageIndex_scores() {
  const scores = await rankPageChunks(
    ["nothing relevant here", "the sandbox is good", "the zebra sandbox"],
    ["zebra sandbox"],
    { maxQueries: 1 }
  );
  Assert.equal(scores[0], 0);
  Assert.equal(scores[2], 1, "Best match is scaled to 1.");
  Assert.greater(scores[1], 0);
  Assert.less(
    scores[1],
    0.1,
    "Matching only the common word scores much lower."
  );
});

add_task(async function test_selectForQuery_finds_late_content() {
  const text = pageWithBuriedFact();
  const query = "When did the zebra-crossing sandbox ship?";
  const output = await fitPageContent({ text, query, budget: 500 });
  Assert.stringContains(output, "version 57", "The late answer is included.");
  Assert.ok(
    !output.includes(query),
    "The query is not repeated as page content."
  );
  Assert.ok(
    !output.includes("introduction"),
    "A focused read skips unrelated filler."
  );
  Assert.lessOrEqual(output.length, 500);
});

// Exercises fitPageContent with extracted text as in test_selectForQuery_finds_late_content.
add_task(async function test_query_naming_a_section_gets_its_entries() {
  const entries = Array.from(
    { length: 30 },
    (_, i) =>
      `Breaking item ${i}: a longer headline about what happened today\n${i + 1} minutes ago`
  );
  const text = [
    "Top stories",
    ...Array.from({ length: 40 }, (_, i) => paragraph(`news story ${i}`)),
    "Ticker",
    ...entries,
  ].join("\n");
  const budget = 6000;
  for (const strategy of ["bm25", "dense", "hybrid"]) {
    const output = await fitPageContent({
      text,
      query: "Ticker",
      budget,
      options: {
        strategy,
        embed: async inputs =>
          inputs.map(input => (input.includes("Ticker") ? [1, 0] : [1, 1])),
      },
    });
    Assert.lessOrEqual(
      output.length,
      budget,
      "The result fits the read budget."
    );
    for (const entry of entries) {
      Assert.stringContains(output, entry, `${strategy} includes the item.`);
    }
    if (strategy == "bm25") {
      Assert.ok(
        !output.includes("Top stories"),
        "The result skips distant text."
      );
    }
  }
});

// Exercises fitPageContent with extracted text as in test_overview_without_headings.
add_task(async function test_overview_reaches_the_end_of_mixed_layout_text() {
  const opening = Array.from({ length: 20 }, (_, i) =>
    `Row ${i} `.padEnd(219, "summary ")
  ).join("\n");
  const tail = Array.from({ length: 40 }, (_, i) =>
    `Tail${i}`.padEnd(220, "z")
  ).join("");
  const budget = 1000;
  const output = await fitPageContent({ text: `${opening}\n${tail}`, budget });

  Assert.lessOrEqual(
    output.length,
    budget,
    "The overview fits the read budget."
  );
  Assert.stringContains(output, "Row 0 ", "The overview reaches the opening.");
  Assert.ok(/Tail(?:8|9|1[0-2])z/.test(output), "The middle is covered.");
  Assert.stringContains(output, "Tail39", "The overview reaches the end.");
});

add_task(async function test_overview_prefers_distinct_paragraphs() {
  const text = Array.from(
    { length: 12 },
    (_, i) => `Topic${i}`.padEnd(220, "x") + `Detail${i}`.padEnd(80, "y")
  ).join("\n");
  const overview = await fitPageContent({ text, budget: 1000 });
  Assert.greaterOrEqual(
    new Set(overview.match(/Topic\d+/g)).size,
    4,
    "Short continuations leave room to sample more paragraphs."
  );
  Assert.stringContains(overview, "Topic11");
});

add_task(async function test_overview_without_headings() {
  const text = Array.from({ length: 40 }, (_, i) =>
    paragraph(`part ${i}`)
  ).join("\n");
  const budget = 1800;
  const overview = await fitPageContent({ text, budget });
  const miss = await fitPageContent({ text, budget, query: "xylophone" });
  Assert.stringContains(miss, "No matches");
  for (const output of [overview, miss]) {
    Assert.lessOrEqual(output.length, budget);
    Assert.stringContains(output, "part 0 ");
    Assert.ok(/part (1[5-9]|2[0-5]) /.test(output), "The middle is covered.");
    Assert.stringContains(output, "part 39 ");
    Assert.stringContains(output, "[…]", "Gaps are marked.");
    Assert.less(output.indexOf("part 0 "), output.indexOf("part 39 "));
  }
});

add_task(async function test_extra_queries_cover_every_part() {
  const text = pageWithBuriedFact();
  const query = "When did the zebra-crossing sandbox ship?";
  const fit = options => fitPageContent({ text, query, budget: 2500, options });

  const single = await fit({});
  Assert.ok(!single.includes("walrus"), "One query misses the other part.");

  const output = await fit({ queries: ["walrus ledger opened", "", "  "] });
  Assert.lessOrEqual(output.length, 2500);
  Assert.stringContains(output, "version 57", "The query is still answered.");
  Assert.stringContains(output, "walrus ledger", "The extra query is too.");
  Assert.less(output.indexOf("walrus ledger"), output.indexOf("version 57"));
});

add_task(async function test_fuzzy_matches_typos() {
  const text = pageWithBuriedFact();
  const fit = options =>
    fitPageContent({
      text,
      query: "Where is the walrsu ledgr?",
      budget: 2500,
      options,
    });
  Assert.stringContains(await fit({}), "No matches", "The miss is explicit.");
  Assert.stringContains(
    await fit({ fuzzy: true }),
    "walrus ledger",
    "Typos are matched to the closest page word."
  );
  Assert.stringContains(
    await fitPageContent({
      text,
      query: "When did the ledgers open?",
      budget: 2500,
      options: {},
    }),
    "walrus ledger",
    "Other forms of a word match."
  );
});

add_task(async function test_correctTypos_swapped_letters() {
  const index = await PageIndex.create([
    "The causes of the war are disputed.",
    "Most cases were settled.",
  ]);
  try {
    Assert.deepEqual(
      await index.correctTypos(["casues", "cuases"]),
      ["causes", "causes"],
      "Swapped letters count as one typo."
    );
  } finally {
    await index.close();
  }
});

add_task(async function test_follow_up_skips_earlier_results() {
  const text = pageWithBuriedFact();
  const query = "zebra-crossing sandbox";
  const first = await fitPageContent({ text, query, budget: 2500 });
  Assert.stringContains(first, "version 57");
  const followUp = await fitPageContent({
    text,
    query,
    budget: 1000,
    options: { previous: first, queries: ["walrus ledger"] },
  });
  Assert.stringContains(
    followUp,
    "opened in 1998",
    "The extra query finds new evidence."
  );
  Assert.ok(!followUp.includes("version 57"), "Earlier results are skipped.");
  Assert.lessOrEqual(followUp.length, 1000);
  Assert.ok(isFollowUpRead("Content from test:\n\n" + followUp));
  Assert.ok(!isFollowUpRead("Content from test:\n\nExample:\n" + followUp));

  const rest = await fitPageContent({
    text,
    query,
    budget: 1000,
    options: { previous: first },
  });
  Assert.stringContains(
    rest,
    "No matches",
    "The remaining passages do not match."
  );
  Assert.ok(!rest.includes("version 57"));
});

add_task(async function test_overview_continues_without_repeating_passages() {
  const text = Array.from(
    { length: 60 },
    (_, i) => `Record ${i}: ${"Verified details. ".repeat(8)}`
  ).join("\n");
  const first = await fitPageContent({ text, budget: 1500 });
  const more = await fitPageContent({
    text,
    budget: 1000,
    options: { previous: first },
  });
  Assert.stringContains(more, "Record");
  const earlier = new Set(first.match(/Record \d+/g));
  Assert.deepEqual(
    more.match(/Record \d+/g).filter(id => earlier.has(id)),
    []
  );
});

add_task(async function test_default_strategies_fit_budget() {
  const text = pageWithBuriedFact();
  for (let budget = 300; budget <= 4000; budget += 211) {
    for (const query of ["sandbox", "walrsu ledgr", ""]) {
      const output = await fitPageContent({
        text,
        query,
        budget,
        options: {
          ...DEFAULT_PAGE_STRATEGIES,
          queries: ["features", "walrus", "history", "ledger", "another"],
        },
      });
      Assert.greater(output.length, 0);
      Assert.lessOrEqual(
        output.length,
        budget,
        `Fits ${budget} for "${query}"`
      );
    }
  }
});

add_task(async function test_start_at_reads_in_page_order() {
  const text = pageWithBuriedFact();
  const read = (startAt, previous) =>
    fitPageContent({
      text,
      budget: 1000,
      options: { startAt, previous },
    });
  const start = text.indexOf("history 7");
  const first = await read(start);
  const next = Number(first.match(/start_at (\d+)/)[1]);
  Assert.greater(next, start);
  Assert.equal(first.slice(first.indexOf("\n") + 1), text.slice(start, next));
  Assert.lessOrEqual(first.length, 1000);
  const second = await read(next);
  const body = second.slice(second.indexOf("\n") + 1);
  Assert.equal(
    body,
    text.slice(next, next + body.length),
    "The next page starts at the reported offset."
  );
  const end = await read(-300);
  Assert.ok(
    end.endsWith(text.slice(-300)),
    "A negative offset counts from the end."
  );
  Assert.ok(isPartialRead("Content from test:\n\n" + end));

  const top = await read(0);
  const afterTop = Number(top.match(/start_at (\d+)/)[1]);
  const skipped = await read(0, top);
  Assert.ok(
    skipped.startsWith(`[Characters ${afterTop}–`),
    "The header points to the first unseen character."
  );
});

add_task(async function test_start_at_skips_exactly_the_range_already_shown() {
  const text = Array.from({ length: 25 }, (_, i) =>
    `Row ${i} `.padEnd(219, String.fromCharCode(65 + i))
  ).join("\n");
  const first = await readPageContent({
    text,
    budget: 1000,
    options: { startAt: 70 },
  });
  const next = Number(first.content.match(/start_at (\d+)/)[1]);
  Assert.ok(first.content.endsWith(text.slice(70, next)));
  const more = await readPageContent({
    text,
    budget: 1000,
    options: { startAt: 0, previous: first.coverage },
  });
  const end = Number(more.content.match(/start_at (\d+)/)[1]);
  Assert.greater(end, next);
  Assert.equal(
    more.content.slice(more.content.indexOf("\n") + 1),
    text.slice(0, 70) + "\n[…]\n" + text.slice(next, end),
    "The unseen prefix and suffix flank a gap for the first read."
  );
  Assert.lessOrEqual(more.content.length, 1000);
});

add_task(async function test_partial_reads_preserve_unicode_boundaries() {
  const end = await fitPageContent({
    text: "ABC🙂",
    budget: 1000,
    options: { startAt: -1 },
  });
  Assert.stringContains(end, "[Characters 3–5");
  Assert.ok(
    end.endsWith("🙂"),
    "A negative offset includes the whole character."
  );

  const text = "A" + "🙂".repeat(549);
  for (const budget of [40, 199, 200]) {
    const { content, coverage } = await readPageContent({ text, budget });
    Assert.ok(isPartialRead("Content from test:\n\n" + content));
    Assert.ok(!coverage.complete, "A clipped result is partial.");
    Assert.ok(content.isWellFormed());
    Assert.lessOrEqual(content.length, budget);
    const prefix = content.slice(content.indexOf("\n") + 1);
    Assert.greater(prefix.length, 0);
    const more = await readPageContent({
      text,
      budget: 1500,
      options: { startAt: 0, previous: coverage },
    });
    Assert.equal(
      prefix + more.content.slice(more.content.indexOf("\n") + 1),
      text,
      "The next read resumes without skipping or repeating characters."
    );
    Assert.ok(more.coverage.complete);
  }
});

add_task(async function test_start_at_when_everything_was_shown() {
  const text = pageWithBuriedFact();
  const output = await fitPageContent({
    text,
    budget: 2500,
    options: { previous: text, startAt: 0 },
  });
  Assert.stringContains(output, "already show");
});

add_task(async function test_long_blocks_are_split_without_breaking_links() {
  const linked =
    "Words of a paragraph. ".repeat(34) +
    "It has [private browsing](https://example.com/wiki/Private_browsing) and /\\[\\d+\\]/.";
  const output = await fitPageContent({
    text: Array(20).fill(linked).join("\n"),
    query: "private browsing",
    budget: 4000,
    options: DEFAULT_PAGE_STRATEGIES,
  });
  Assert.ok(!output.includes("]("), "No part of a link's URL is left.");
  Assert.stringContains(output, "It has private browsing and /\\[\\d+\\]/.");
  const more = await fitPageContent({
    text: linked,
    budget: 400,
    options: { ...DEFAULT_PAGE_STRATEGIES, previous: linked },
  });
  Assert.stringContains(
    more,
    "No other part",
    "Link cleanup is consistent across reads."
  );
});

add_task(function test_segmentSentences_keeps_reference_markers() {
  const { segmentSentences } = ChromeUtils.importESModule(
    "moz-src:///browser/components/aiwindow/models/PageContentChunker.sys.mjs"
  );
  const sentences = text => segmentSentences(text).map(s => s.segment);
  Assert.deepEqual(sentences("It has a mode.[30][31] Next one. Last."), [
    "It has a mode.[30][31] ",
    "Next one. ",
    "Last.",
  ]);
  Assert.deepEqual(sentences("Until version 28).[40]"), [
    "Until version 28).[40]",
  ]);
  const text = "First one.[2] Second one.";
  Assert.deepEqual(
    segmentSentences(text).map(({ segment, index }) => [
      segment,
      text.slice(index, index + segment.length),
    ]),
    [
      ["First one.[2] ", "First one.[2] "],
      ["Second one.", "Second one."],
    ],
    "Indexes point at each sentence."
  );
});

add_task(function test_stripSamePageLinks() {
  const { stripSamePageLinks } = ChromeUtils.importESModule(
    "moz-src:///browser/components/aiwindow/models/PageContentChunker.sys.mjs"
  );
  const page = "https://en.wikipedia.org/wiki/Rust_(programming_language)";
  Assert.equal(
    stripSamePageLinks(
      "Released in 2015.[\\[1\\]](https://en.wikipedia.org/wiki/Rust_%28programming_language%29#cite_note-1) " +
        "See [History](#History), [Firefox](https://en.wikipedia.org/wiki/Firefox) " +
        "and [this page](https://en.wikipedia.org/wiki/Rust_(programming_language)",
      page
    ),
    "Released in 2015.[1] See History, [Firefox](https://en.wikipedia.org/wiki/Firefox) " +
      "and [this page](https://en.wikipedia.org/wiki/Rust_(programming_language)",
    "Links to places on the page lose their URL; links to other pages keep it."
  );
});
