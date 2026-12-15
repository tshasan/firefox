/* Any copyright is dedicated to the Public Domain.
   http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

const { ChatConversation } = ChromeUtils.importESModule(
  "moz-src:///browser/components/aiwindow/ui/modules/ChatConversation.sys.mjs"
);
const { MLTestUtils } = ChromeUtils.importESModule(
  "resource://testing-common/MLTestUtils.sys.mjs"
);

const CHUNKING_PREF = "browser.smartwindow.pageContent.chunking.enabled";

/**
 * A page longer than one read, with a fact in the middle of its last section.
 *
 * @param {string} [fact]
 * @returns {string}
 */
function longPage(fact = "<p>The walrus ledger opened in 1998.</p>") {
  const paragraph = (topic, n) =>
    Array.from(
      { length: 8 },
      (_, i) => `Sentence ${i} of paragraph ${n} is about ${topic} only.`
    ).join(" ");
  const section = (topic, middle = "") =>
    `<h2>${topic}</h2>` +
    Array.from({ length: 12 }, (_, n) => `<p>${paragraph(topic, n)}</p>`)
      .map((p, n) => (n == 6 ? middle + p : p))
      .join("");
  return `<!DOCTYPE html>
    <html>
    <head><meta charset="utf-8"><title>Example Page</title></head>
    <body>
      <main>
        <h1>Example Page</h1>
        ${section("history")}
        ${section("features")}
        ${section("security")}
        ${section("reception")}
        ${section("archives", fact)}
      </main>
    </body>
    </html>`;
}

function newConversation(question) {
  const conversation = new ChatConversation({
    title: "",
    description: "",
    pageUrl: new URL("https://example.com"),
    pageMeta: {},
  });
  conversation.addUserMessage(question, "", 0);
  return conversation;
}

function readBody(read) {
  return read.slice(read.indexOf("\n\n") + 2);
}

/**
 * Reads a page as Chat does: with follow-up reads, recording the call and its
 * result in the conversation.
 *
 * @param {object} GetPageContent
 * @param {ChatConversation} conversation
 * @param {string} id - The tool call id.
 * @param {object} params - The tool call arguments.
 * @returns {Promise<string>} The content returned for the first URL.
 */
async function readLikeChat(GetPageContent, conversation, id, params) {
  conversation.addAssistantMessage("function", {
    tool_calls: [
      {
        id,
        type: "function",
        function: {
          name: "get_page_content",
          arguments: JSON.stringify(params),
        },
      },
    ],
  });
  const results = await GetPageContent.getPageContent(params, conversation, {
    followUps: true,
  });
  conversation.addToolCallMessage({
    tool_call_id: id,
    body: results.map(result => result.content),
    pageReads: results.map(result => result.coverage),
    name: "get_page_content",
  });
  return results[0].content;
}

add_task(async function test_chunked_read_finds_a_late_fact() {
  const budget = 600;
  await SpecialPowers.pushPrefEnv({
    set: [
      [CHUNKING_PREF, true],
      ["browser.smartwindow.pageContent.firstBudget", budget],
    ],
  });
  const { url_list, GetPageContent, cleanup } =
    await setupGetPageContentTests(longPage());

  const [read] = await GetPageContent.getPageContent(
    { url_list, query: "walrsu ledgr" },
    newConversation("When did the walrus ledger open?")
  );
  Assert.ok(read.ok, "The read succeeds.");
  Assert.stringContains(read.content, "opened in 1998", "Typos are corrected.");
  Assert.lessOrEqual(
    readBody(read.content).length,
    budget,
    "The read fits the budget."
  );

  await cleanup();
  await SpecialPowers.popPrefEnv();
});

/**
 * Read a real HTML document as in browser_dom_extractor.js.
 */
add_task(async function test_match_keeps_neighboring_evidence() {
  const budget = 1000;
  await SpecialPowers.pushPrefEnv({
    set: [
      [CHUNKING_PREF, true],
      ["browser.smartwindow.pageContent.firstBudget", budget],
    ],
  });
  const { url_list, GetPageContent, cleanup } = await setupGetPageContentTests(
    longPage(`
      <p>Use scheduleInvoiceCollection() for automatic orders.</p>
      <p>${"Payments are grouped by account and currency. ".repeat(4)}</p>
      <p>The default delay is 18 hours.</p>
    `)
  );
  const [read] = await GetPageContent.getPageContent(
    { url_list, query: "invoice collection" },
    newConversation("How long before I am charged?")
  );
  const body = readBody(read.content);
  Assert.ok(read.ok, "The read succeeds.");
  Assert.stringContains(
    body,
    "scheduleInvoiceCollection()",
    "The identifier is preserved."
  );
  Assert.stringContains(
    body,
    "18 hours",
    "The evidence following the match is included."
  );
  Assert.lessOrEqual(body.length, budget);

  await cleanup();
  await SpecialPowers.popPrefEnv();
});

/** Compare retrieval strategies using a real page as in browser_dom_extractor.js. */
add_task(async function test_retrieval_strategy_for_page_tool_calls() {
  const { _embeddingFunctions } = ChromeUtils.importESModule(
    "moz-src:///browser/components/aiwindow/models/Tools.sys.mjs"
  );
  const strategyPref = "browser.smartwindow.pageContent.retrievalStrategy";
  const budget = 600;
  const question = "What is the cancellation price?";
  const query = "cancellation price";
  const fact = "Early termination costs 25 euros.";
  const { url_list, GetPageContent, cleanup } = await setupGetPageContentTests(
    longPage(`<p>${fact} The final invoice will include all charges.
      Contact the office in writing to close your account.
      We will send a confirmation to your email address.</p>`)
  );
  async function read(search, ...prefs) {
    await SpecialPowers.pushPrefEnv({
      set: [
        [CHUNKING_PREF, true],
        ["browser.smartwindow.pageContent.firstBudget", budget],
        ...prefs,
      ],
    });
    try {
      const result = await readLikeChat(
        GetPageContent,
        newConversation(question),
        "call",
        { url_list, query: search }
      );
      return readBody(result);
    } finally {
      await SpecialPowers.popPrefEnv();
    }
  }
  const sandbox = sinon.createSandbox();
  const embed = sandbox
    .stub(_embeddingFunctions, "embedTexts")
    .callsFake(async texts =>
      texts.map(text =>
        text == query || text.includes(fact) ? [1, 0] : [0, 1]
      )
    );
  try {
    const lexical = await read(query);
    Assert.stringContains(lexical, "No matches");
    Assert.ok(!lexical.includes(fact), "The sample misses the answer.");
    Assert.ok(embed.notCalled, "BM25 is the default.");

    for (const strategy of ["dense", "hybrid"]) {
      const pref = [strategyPref, strategy];
      embed.resetHistory();
      Assert.stringContains(await read("", pref), "Sampled passages");
      Assert.ok(embed.notCalled, "An overview needs no embeddings.");
      const answer = await read(query, pref);
      Assert.stringContains(answer, "Matches and context");
      Assert.stringContains(answer, fact, `${strategy} finds the paraphrase.`);
      Assert.lessOrEqual(answer.length, budget);
      Assert.greater(embed.callCount, 1, "The page spans several batches.");
      Assert.equal(
        new Set(embed.args.map(([, options]) => options.signal)).size,
        1,
        "All batches receive the same signal."
      );
    }

    embed.resetHistory();
    const deadline = 100;
    const clock = sandbox.useFakeTimers({
      global: { ...sinon.timers },
      toFake: ["setTimeout", "clearTimeout"],
    });
    sandbox
      .stub(_embeddingFunctions, "startDeadline")
      .callsFake((callback, delay) => {
        const timer = clock.setTimeout(callback, delay);
        return () => clock.clearTimeout(timer);
      });
    const secondBatch = Promise.withResolvers();
    const releaseSecondBatch = Promise.withResolvers();
    embed.onFirstCall().callsFake(async texts => {
      clock.tick(deadline - 1);
      return texts.map(() => [1, 0]);
    });
    embed.onSecondCall().callsFake(async (texts, { signal }) => {
      secondBatch.resolve(signal);
      await releaseSecondBatch.promise;
      return texts.map(() => [1, 0]);
    });
    const pendingRead = read(
      "early termination",
      [strategyPref, "dense"],
      ["browser.smartwindow.pageContent.embeddingTimeoutMs", deadline]
    );
    try {
      const signal = await Promise.race([
        secondBatch.promise,
        pendingRead.then(() => null),
      ]);
      Assert.ok(signal, "The second batch starts before the deadline.");
      Assert.equal(ChromeUtils.getClassName(signal), "AbortSignal");
      Assert.equal(signal, embed.firstCall.args[1].signal);
      Assert.ok(!signal.aborted, "The signal is active one millisecond early.");
      clock.tick(1);
      Assert.ok(signal.aborted, "The signal aborts at the original deadline.");
      if (!signal.aborted) {
        return;
      }
      Assert.stringContains(
        await pendingRead,
        fact,
        "A stall in the second batch falls back to BM25."
      );
      Assert.equal(embed.callCount, 2, "No further batch runs after timeout.");
    } finally {
      releaseSecondBatch.resolve();
      await pendingRead;
    }
  } finally {
    sandbox.restore();
    await cleanup();
  }
});

add_task(async function test_follow_up_reads() {
  await SpecialPowers.pushPrefEnv({ set: [[CHUNKING_PREF, true]] });
  const { url_list, GetPageContent, cleanup } =
    await setupGetPageContentTests(longPage());
  const conversation = newConversation("When did the walrus ledger open?");

  const first = await readLikeChat(GetPageContent, conversation, "call_1", {
    url_list,
    query: "security sandboxing",
  });
  Assert.stringContains(
    first,
    "about security",
    "The first read covers the requested topic."
  );
  Assert.ok(!first.includes("walrus"), "The first read misses the fact.");

  const followUp = await readLikeChat(GetPageContent, conversation, "call_2", {
    url_list,
    query: "walrus ledger",
    max_characters: 1500,
  });
  Assert.stringContains(followUp, "[More of this page");
  Assert.stringContains(followUp, "opened in 1998", "The follow-up finds it.");
  Assert.lessOrEqual(
    readBody(followUp).length,
    1500,
    "The follow-up returns no more than the model asked for."
  );
  const firstLines = new Set(
    first
      .split("\n")
      .filter(line => line.length > 60 && !line.startsWith("Content from"))
  );
  Assert.deepEqual(
    followUp.split("\n").filter(line => firstLines.has(line)),
    [],
    "The follow-up repeats nothing from the first read."
  );

  const capped = await readLikeChat(GetPageContent, conversation, "call_3", {
    url_list,
    query: "appendix",
  });
  Assert.stringContains(
    capped,
    "already read this turn",
    "One follow-up per turn, so the model can't read the page in a loop."
  );

  await cleanup();
  await SpecialPowers.popPrefEnv();
});

add_task(async function test_complete_read_survives_a_focused_lookup() {
  await SpecialPowers.pushPrefEnv({ set: [[CHUNKING_PREF, true]] });
  const { GetPageContent } = ChromeUtils.importESModule(
    "moz-src:///browser/components/aiwindow/models/Tools.sys.mjs"
  );
  const win = await AIWindowTestUtils.openReadyAIWindow();
  try {
    const { html } = MLTestUtils.serveHTMLInTab({ browser: win.gBrowser });
    const { url, cleanup } = await html`
      <title>Reports</title>
      <main>
        <p>The walrus ledger opened in 1998.</p>
        <p>
          ${"The monthly report lists balances and renewal terms. ".repeat(120)}
        </p>
        <p>The Winter Lantern migration begins in February.</p>
      </main>
    `;
    try {
      const conversation = newConversation("When did each event happen?");
      const url_list = [url];
      const first = await readLikeChat(
        GetPageContent,
        conversation,
        "initial",
        {
          url_list,
        }
      );
      Assert.greater(
        readBody(first).length,
        5000,
        "The page exceeds the follow-up budget."
      );
      Assert.stringContains(first, "opened in 1998");
      Assert.stringContains(first, "begins in February");
      const second = await readLikeChat(
        GetPageContent,
        conversation,
        "lookup",
        {
          url_list,
          query: "Winter Lantern migration",
        }
      );
      Assert.stringContains(second, "whole page was already returned");
      const prompt = JSON.stringify(conversation.compactChatCompletions());
      Assert.stringContains(prompt, "opened in 1998");
      Assert.equal(
        prompt.match(/begins in February/g)?.length,
        1,
        "Each fact is sent once."
      );
      Assert.ok(!prompt.includes("snapshot"), "Read coverage stays local.");
    } finally {
      await cleanup();
    }
  } finally {
    await BrowserTestUtils.closeWindow(win);
    await SpecialPowers.popPrefEnv();
  }
});

add_task(async function test_description_follows_the_budgets() {
  await SpecialPowers.pushPrefEnv({
    set: [
      ["browser.smartwindow.pageContent.followUps.budget", 4000],
      ["browser.smartwindow.pageContent.alternateQueries.max", 2],
    ],
  });
  const { getPageContentToolConfigChunked } = ChromeUtils.importESModule(
    "moz-src:///browser/components/aiwindow/models/Tools.sys.mjs"
  );
  const { parameters } = getPageContentToolConfigChunked().function;
  Assert.equal(parameters.properties.max_characters.maximum, 4000);
  Assert.equal(parameters.properties.alternate_queries.maxItems, 2);
  await SpecialPowers.popPrefEnv();
});

add_task(
  async function test_overview_covers_the_page_with_the_same_budget_as_prefix() {
    const budget = 3000;
    await SpecialPowers.pushPrefEnv({
      set: [
        [CHUNKING_PREF, false],
        ["browser.smartwindow.pageContent.firstBudget", budget],
        ["browser.smartwindow.pageContent.maxCharacters", budget],
      ],
    });
    const { url_list, GetPageContent, cleanup } =
      await setupGetPageContentTests(longPage());
    const conversation = newConversation("What is this page about?");
    const [prefix] = await GetPageContent.getPageContent(
      { url_list },
      conversation
    );

    await SpecialPowers.pushPrefEnv({ set: [[CHUNKING_PREF, true]] });
    const [overview] = await GetPageContent.getPageContent(
      { url_list },
      conversation
    );

    Assert.ok(prefix.ok && overview.ok, "Both reads succeed.");
    Assert.ok(
      !prefix.content.includes("about archives"),
      "The prefix misses the end."
    );
    for (const topic of ["history", "security", "archives"]) {
      Assert.stringContains(overview.content, `about ${topic}`);
    }
    const body = readBody(overview.content);
    Assert.lessOrEqual(body.length, budget);

    await cleanup();
    await SpecialPowers.popPrefEnv();
    await SpecialPowers.popPrefEnv();
  }
);

/**
 * Compare a prefix with retrieval on a real tab, as in browser_dom_extractor.js.
 * The live results are mounted outside the original main element.
 */
add_task(async function test_chunking_reads_content_rendered_after_load() {
  const { GetPageContent } = ChromeUtils.importESModule(
    "moz-src:///browser/components/aiwindow/models/Tools.sys.mjs"
  );
  const budget = 600;
  const followUpBudget = 1000;
  await SpecialPowers.pushPrefEnv({
    set: [
      [CHUNKING_PREF, false],
      ["browser.smartwindow.pageContent.firstBudget", budget],
      ["browser.smartwindow.pageContent.maxCharacters", budget],
    ],
  });
  const win = await AIWindowTestUtils.openReadyAIWindow();
  try {
    const { html } = MLTestUtils.serveHTMLInTab({ browser: win.gBrowser });
    const { tab, url, cleanup } = await html`
      <title>Projects</title>
      <main>The projects dashboard reports build and release status.</main>
      <div id="results"></div>
    `;
    const question = "What is the release codename?";
    const params = { url_list: [url], query: "release codename" };

    try {
      for (const long of [false, true]) {
        await SpecialPowers.spawn(tab.linkedBrowser, [long], isLong => {
          const page = content.document;
          const results = page.querySelector("#results");
          results.replaceChildren();
          const log =
            "The compiler archived its logs and the installer passed verification. ".repeat(
              3
            );
          for (let i = 1; i <= (isLong ? 24 : 1); i++) {
            const build = page.createElement("p");
            build.append(`Build ${i} completed. ${log}`);
            if (i == (isLong ? 17 : 1)) {
              const codename = page.createElement("span");
              codename.id = "codename";
              codename.textContent = "Winter Lantern";
              build.append("The release codename is ", codename, ". ");
            }
            build.append(log.trimEnd());
            results.append(build);
          }
        });

        const [prefix] = await GetPageContent.getPageContent(
          params,
          newConversation(question)
        );
        Assert.ok(prefix.ok, "The prefix read succeeds.");
        Assert.equal(
          readBody(prefix.content).includes("Winter Lantern"),
          !long,
          "Only the short dashboard fits the codename into the prefix."
        );

        await SpecialPowers.pushPrefEnv({ set: [[CHUNKING_PREF, true]] });
        const conversation = newConversation(question);
        const first = await readLikeChat(
          GetPageContent,
          conversation,
          "initial",
          params
        );
        Assert.stringContains(
          readBody(first),
          "The release codename is Winter Lantern.",
          "The first read finds the original codename."
        );
        Assert.lessOrEqual(readBody(first).length, budget);
        await SpecialPowers.spawn(tab.linkedBrowser, [], () => {
          content.document.querySelector("#codename").textContent =
            "Summer Beacon";
        });
        const second = await readLikeChat(
          GetPageContent,
          conversation,
          "update",
          {
            ...params,
            ...(!long && { start_at: 0 }),
            max_characters: followUpBudget,
          }
        );
        Assert.stringContains(
          readBody(second),
          "The release codename is Summer Beacon.",
          "Reading the same URL in the same turn sees the new value, even after a complete read."
        );
        Assert.ok(
          !readBody(second).includes("Winter Lantern"),
          "The old value is absent."
        );
        Assert.lessOrEqual(readBody(second).length, followUpBudget);
        if (!long) {
          Assert.stringContains(readBody(second), "[Characters 0–");
        }
        const prompt = JSON.stringify(conversation.compactChatCompletions());
        Assert.stringContains(prompt, "Summer Beacon");
        Assert.ok(
          !prompt.includes("Winter Lantern"),
          "The model sees only the updated value."
        );
        await SpecialPowers.popPrefEnv();
      }
    } finally {
      await cleanup();
    }
  } finally {
    await BrowserTestUtils.closeWindow(win);
    await SpecialPowers.popPrefEnv();
  }
});
