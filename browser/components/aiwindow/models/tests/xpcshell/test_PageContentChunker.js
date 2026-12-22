/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

const { buildChunks, fitPageContent } = ChromeUtils.importESModule(
  "moz-src:///browser/components/aiwindow/models/PageContentChunker.sys.mjs"
);

const { PageIndex, rankPageChunks, tokenize } = ChromeUtils.importESModule(
  "moz-src:///toolkit/components/pageextractor/PageIndex.sys.mjs"
);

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
      rankPageChunks(
        ["Window settings.", "Restaurant menu."],
        "settiings",
        controller.signal
      ),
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
  Assert.deepEqual(
    await rankPageChunks(texts, "settings tab tab"),
    await rankPageChunks(texts, "tab settings"),
    "Each distinct term contributes once."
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
    "zebra sandbox"
  );
  Assert.deepEqual(
    scores.map(match => match.id),
    [2, 1],
    "Only matching passages are ranked."
  );
  Assert.equal(scores[0].score, 1, "Best match is scaled to 1.");
  Assert.greater(scores[1].score, 0);
  Assert.less(
    scores[1].score,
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
add_task(async function test_query_selects_passages_even_when_the_page_fits() {
  const text = [
    "Winter storage lasts seven days.",
    ...Array.from(
      { length: 45 },
      (_, i) => `Product ${i}. ${"The packaging is recyclable. ".repeat(6)}`
    ),
    "A summer delivery takes five hours.",
  ].join("\n");
  const input = { text, budget: 20000 };
  const first = await fitPageContent({ ...input, query: "winter storage" });
  Assert.stringContains(first, "seven days");
  Assert.ok(!first.includes("five hours"));
  const second = await fitPageContent({ ...input, query: "summer delivery" });
  Assert.stringContains(second, "five hours");
  Assert.ok(!second.includes("seven days"));
  Assert.equal(
    await fitPageContent(input),
    text,
    "An overview keeps the page."
  );
  Assert.equal(
    await fitPageContent({ ...input, query: "xylophone" }),
    text,
    "A failed search still returns the whole page when it fits."
  );
});

add_task(
  async function test_query_does_not_fill_the_budget_with_weak_matches() {
    const text = Array.from(
      { length: 80 },
      (_, i) =>
        `Product ${i}: ${i == 58 ? "Walrus ledger opens tomorrow." : "Listed today."} ${"In stock. ".repeat(16)}`
    ).join("\n");
    const result = await fitPageContent({
      text,
      query: "walrus ledger product",
      budget: 20000,
    });
    Assert.stringContains(result, "opens tomorrow");
    Assert.less(
      result.length,
      text.length / 2,
      "Common terms do not pull in every listing."
    );
  }
);

add_task(async function test_comparison_retrieves_both_distant_matches() {
  const text = pageWithBuriedFact();
  const result = await fitPageContent({
    text,
    query: "walrus ledger zebra-crossing sandbox",
    budget: 20000,
  });
  Assert.stringContains(result, "opened in 1998");
  Assert.stringContains(result, "shipped in version 57");
  Assert.less(result.length, text.length / 2);
});

add_task(async function test_comparison_keeps_a_weaker_query_term() {
  const rows = (plan, count, allowance) =>
    Array.from({ length: count }, (_, i) => {
      const detail = i == 0 && allowance ? allowance : "See the pricing guide";
      return `${plan} plan ${i} storage allowance. ${detail}. `.padEnd(
        205,
        " Regular account information."
      );
    });
  const text = [
    ...rows("Basic", 3, "5 GB"),
    ...rows("Other", 15),
    ...rows("Pro", 42, "200 GB"),
  ].join("\n");
  for (const budget of [500, 20000]) {
    const result = await fitPageContent({
      text,
      query: "Compare Basic and Pro storage",
      budget,
    });
    Assert.stringContains(result, "5 GB");
    Assert.stringContains(
      result,
      "200 GB",
      "The common plan name still gets a match."
    );
    Assert.lessOrEqual(result.length, budget);
    Assert.less(result.length, text.length / 2);
  }
});

add_task(async function test_query_keeps_equally_relevant_listings() {
  const listings = Array.from(
    { length: 30 },
    (_, i) => `Walrus ledger ${i}: ${"Available on request. ".repeat(8)}`
  );
  const text = listings.join("\n");
  const result = await fitPageContent({
    text,
    query: "walrus ledger",
    budget: 20000,
  });
  Assert.equal(result, text, "A broad lookup keeps every relevant listing.");
});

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
  const output = await fitPageContent({ text, query: "Ticker", budget });
  Assert.lessOrEqual(output.length, budget);
  for (const entry of entries) {
    Assert.stringContains(output, entry);
  }
  Assert.ok(!output.includes("Top stories"), "The result skips distant text.");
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

add_task(async function test_fuzzy_matches_typos() {
  const text = pageWithBuriedFact();
  Assert.stringContains(
    await fitPageContent({
      text,
      query: "Where is the walrsu ledgr?",
      budget: 2500,
    }),
    "walrus ledger",
    "Typos are matched to the closest page word."
  );
  Assert.stringContains(
    await fitPageContent({
      text,
      query: "When did the ledgers open?",
      budget: 2500,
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

add_task(async function test_results_fit_budget() {
  const text = pageWithBuriedFact();
  for (let budget = 300; budget <= 4000; budget += 211) {
    for (const query of ["sandbox", "walrsu ledgr", ""]) {
      const output = await fitPageContent({
        text,
        query,
        budget,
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

add_task(async function test_partial_reads_preserve_unicode_boundaries() {
  const text = "A" + "🙂".repeat(549);
  for (const budget of [40, 199, 200]) {
    const content = await fitPageContent({ text, budget });
    Assert.ok(content.isWellFormed());
    Assert.lessOrEqual(content.length, budget);
    const prefix = content.slice(content.indexOf("\n") + 1);
    Assert.greater(prefix.length, 0);
    Assert.ok(text.startsWith(prefix));
  }
});

add_task(async function test_literal_markdown_is_preserved() {
  const example =
    "Aurora syntax: [label](https://example.org/path) [note](#note)";
  const output = await fitPageContent({
    text: pageWithBuriedFact() + "\n" + example,
    query: "Aurora syntax",
    budget: 4000,
  });
  Assert.stringContains(output, example);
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

add_task(async function test_section_context_and_overview() {
  const text = [
    paragraph("lead", 40),
    "Hardware",
    paragraph("processors", 40),
    "Software",
    paragraph("releases", 40),
    "Zirconium was released in May.",
    paragraph("updates", 40),
  ].join("\n");
  const headingOffsets = [text.indexOf("Hardware"), text.indexOf("Software")];
  const input = { text, headingOffsets, budget: 850 };
  const overview = await fitPageContent(input);
  Assert.ok(overview.includes("Hardware\n"));
  Assert.ok(overview.includes("Software\n"));
  Assert.ok(overview.includes("processors"));
  Assert.ok(overview.includes("releases"));
  Assert.lessOrEqual(overview.length, input.budget);

  const match = await fitPageContent({ ...input, query: "Zirconium" });
  Assert.ok(match.includes("Software"));
  Assert.ok(match.includes("Zirconium was released in May."));
  Assert.ok(!match.includes("Hardware"));
  Assert.lessOrEqual(match.length, input.budget);
});
