/* Any copyright is dedicated to the Public Domain.
   http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

const { ChatConversation } = ChromeUtils.importESModule(
  "moz-src:///browser/components/aiwindow/ui/modules/ChatConversation.sys.mjs"
);
const { MLTestUtils } = ChromeUtils.importESModule(
  "resource://testing-common/MLTestUtils.sys.mjs"
);

const { PAGE_CONTENT_CHUNKING_PREF: CHUNKING_PREF } =
  ChromeUtils.importESModule(
    "moz-src:///browser/components/aiwindow/models/Tools.sys.mjs"
  );
const MAX_CONTENT_LENGTH = 20000;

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

add_task(function test_page_tool_takes_only_urls_and_an_optional_query() {
  const { getPageContentToolConfigChunked } = ChromeUtils.importESModule(
    "moz-src:///browser/components/aiwindow/models/Tools.sys.mjs"
  );
  const { parameters } = getPageContentToolConfigChunked().function;
  Assert.deepEqual(Object.keys(parameters.properties).sort(), [
    "query",
    "url_list",
  ]);
  Assert.deepEqual(parameters.required, ["url_list"]);
});

add_task(async function test_chunked_read_finds_a_late_fact() {
  await SpecialPowers.pushPrefEnv({ set: [[CHUNKING_PREF, true]] });
  const { url_list, GetPageContent, cleanup } =
    await setupGetPageContentTests(longPage());

  const [read] = await GetPageContent.getPageContent(
    { url_list, query: "walrsu ledgr" },
    newConversation("When did the walrus ledger open?")
  );
  Assert.ok(read.ok, "The read succeeds.");
  Assert.stringContains(read.content, "opened in 1998", "Typos are corrected.");
  Assert.ok(
    readBody(read.content).split("\n").includes("archives"),
    "The match retains its distant section heading."
  );
  Assert.lessOrEqual(
    readBody(read.content).length,
    MAX_CONTENT_LENGTH,
    "The read fits the budget."
  );

  await cleanup();
  await SpecialPowers.popPrefEnv();
});

/**
 * Read a real HTML document as in browser_dom_extractor.js.
 */
add_task(async function test_match_keeps_neighboring_evidence() {
  await SpecialPowers.pushPrefEnv({ set: [[CHUNKING_PREF, true]] });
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
  Assert.lessOrEqual(body.length, MAX_CONTENT_LENGTH);

  await cleanup();
  await SpecialPowers.popPrefEnv();
});

add_task(async function test_question_can_reach_content_outside_the_article() {
  await SpecialPowers.pushPrefEnv({ set: [[CHUNKING_PREF, true]] });
  const article = Array.from(
    { length: 30 },
    (_, i) =>
      `<p>Chapter ${i}. ${"The application manages daily tasks and reminders. ".repeat(5)}</p>`
  ).join("");
  const { url_list, GetPageContent, cleanup } = await setupGetPageContentTests(`
    <!DOCTYPE html>
    <title>Release notes</title>
    <article><h1>Release notes</h1>${article}</article>
    <aside>
      <p>For older browsers, use this command.</p>
      <pre><code>build --legacy
    [label](https://example.org/path) [note](#note)</code></pre>
      <p><a href="https://example.org/manual">Build manual</a></p>
    </aside>
  `);
  try {
    const question = "How do I build for older browsers?";
    const [overview] = await GetPageContent.getPageContent(
      { url_list },
      newConversation(question)
    );
    Assert.stringContains(overview.content, "Chapter 0");
    Assert.ok(
      !overview.content.includes("older browsers"),
      "Reader Mode omits the aside."
    );

    const conversation = newConversation(question);
    const [focused] = await GetPageContent.getPageContent(
      { url_list, query: "older browsers" },
      conversation
    );
    Assert.stringContains(
      focused.content,
      "build --legacy\n    [label](https://example.org/path) [note](#note)"
    );
    Assert.stringContains(focused.content, "Build manual");
    Assert.ok(!focused.content.includes("https://example.org/manual"));
    Assert.ok(
      !focused.content.includes("Chapter 0"),
      "Distant material stays local."
    );
  } finally {
    await cleanup();
    await SpecialPowers.popPrefEnv();
  }
});

add_task(async function test_overview_covers_the_page() {
  await SpecialPowers.pushPrefEnv({ set: [[CHUNKING_PREF, false]] });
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
  Assert.greater(body.length, 19000, "An overview can use the full allowance.");
  Assert.lessOrEqual(body.length, MAX_CONTENT_LENGTH);

  await cleanup();
  await SpecialPowers.popPrefEnv();
  await SpecialPowers.popPrefEnv();
});

/**
 * Compare a prefix with retrieval on a real tab, as in browser_dom_extractor.js.
 * The live results are mounted outside the original main element.
 */
add_task(async function test_chunking_reads_content_rendered_after_load() {
  const { GetPageContent } = ChromeUtils.importESModule(
    "moz-src:///browser/components/aiwindow/models/Tools.sys.mjs"
  );
  await SpecialPowers.pushPrefEnv({ set: [[CHUNKING_PREF, false]] });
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
          for (let i = 1; i <= (isLong ? 80 : 1); i++) {
            const build = page.createElement("p");
            build.append(`Build ${i} completed. ${log}`);
            if (i == (isLong ? 65 : 1)) {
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
        const read = async id => {
          const name = "get_page_content";
          conversation.addAssistantMessage("function", {
            tool_calls: [
              {
                id,
                type: "function",
                function: { name, arguments: JSON.stringify(params) },
              },
            ],
          });
          const [result] = await GetPageContent.getPageContent(
            params,
            conversation,
            { oncePerTurn: true }
          );
          conversation.addToolCallMessage({
            name,
            tool_call_id: id,
            body: [result.content],
          });
          return result.content;
        };
        const first = await read("initial");
        Assert.stringContains(
          readBody(first),
          "The release codename is Winter Lantern.",
          "The first read finds the original codename."
        );
        Assert.lessOrEqual(readBody(first).length, MAX_CONTENT_LENGTH);
        await SpecialPowers.spawn(tab.linkedBrowser, [], () => {
          content.document.querySelector("#codename").textContent =
            "Summer Beacon";
        });
        Assert.stringContains(await read("repeat"), "already read this turn");
        Assert.stringContains(
          JSON.stringify(conversation.compactChatCompletions()),
          "Winter Lantern",
          "The repeat keeps the first read in the prompt."
        );
        conversation.addUserMessage("What is the updated codename?");
        const second = await read("updated");
        Assert.stringContains(
          readBody(second),
          "The release codename is Summer Beacon.",
          "A new turn reads the current state of the same live tab."
        );
        const prompt = JSON.stringify(conversation.compactChatCompletions());
        Assert.stringContains(prompt, "Summer Beacon");
        Assert.ok(
          !prompt.includes("Winter Lantern"),
          "The stale value is gone."
        );
        Assert.lessOrEqual(readBody(second).length, MAX_CONTENT_LENGTH);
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
