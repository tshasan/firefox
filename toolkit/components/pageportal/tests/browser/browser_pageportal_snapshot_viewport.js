/* Any copyright is dedicated to the Public Domain.
   https://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

add_task(async function test_snapshot_just_viewport() {
  const { html } = MLTestUtils.serveHTMLInTab({ browser: gBrowser });
  const { tab, cleanup } = await html`
    <style>
      body {
        margin: 0;
      }
      .page {
        height: 100vh;
        margin-bottom: 20px;
      }
    </style>
    <div class="page">
      <p>Top text</p>
      <button>Top button</button>
    </div>
    <div class="page"><p>Middle text</p></div>
    <div class="page" id="bottom">
      <p>Bottom text</p>
      <a href="/bottom">Bottom link</a>
    </div>
  `;

  const actor = getSnapshotActor(tab);
  const names = snapshot => snapshot.elements.map(({ name }) => name);

  const top = await actor.snapshot({ justViewport: true });
  Assert.deepEqual(
    names(top),
    ["Top button"],
    "Only the element in the viewport is reported."
  );
  ok(
    top.text.includes("Top text") && !top.text.includes("Bottom text"),
    "Only the text in the viewport is reported."
  );

  await SpecialPowers.spawn(tab.linkedBrowser, [], () => {
    content.document.getElementById("bottom").scrollIntoView();
  });

  const bottom = await actor.snapshot({ justViewport: true });
  Assert.deepEqual(
    names(bottom),
    ["Bottom link"],
    "The viewport snapshot follows the scroll position."
  );
  ok(
    bottom.text.includes("Bottom text") && !bottom.text.includes("Top text"),
    "The viewport text follows the scroll position."
  );

  Assert.deepEqual(
    names(await actor.snapshot()),
    ["Top button", "Bottom link"],
    "A full snapshot reports every element."
  );

  await cleanup();
});

add_task(async function test_snapshot_cap_prefers_viewport() {
  const { html } = MLTestUtils.serveHTMLInTab({ browser: gBrowser });
  const { tab, cleanup } = await html`
    <button>Top 1</button>
    <button>Top 2</button>
    <div style="height: 150vh"></div>
    <div id="middle">
      <button>Middle 1</button>
      <button>Middle 2</button>
    </div>
    <div style="height: 150vh"></div>
    <button>Bottom 1</button>
  `;

  const actor = getSnapshotActor(tab);
  const names = snapshot => snapshot.elements.map(({ name }) => name);

  const uncapped = await actor.snapshot();
  Assert.deepEqual(
    names(uncapped),
    ["Top 1", "Top 2", "Middle 1", "Middle 2", "Bottom 1"],
    "Under the cap every element is reported."
  );
  ok(
    !uncapped.markdown.includes("more elements not shown"),
    "Under the cap there is no truncation line."
  );

  await SpecialPowers.spawn(tab.linkedBrowser, [], () => {
    content.document.getElementById("middle").scrollIntoView();
  });

  const capped = await actor.snapshot({ maxElements: 3 });
  Assert.deepEqual(
    names(capped),
    ["Top 1", "Middle 1", "Middle 2"],
    "Elements in the viewport are kept first, then the rest in document order."
  );
  const refs = capped.elements.map(({ ref }) => ref);
  is(
    capped.markdown,
    [
      capped.text,
      [
        `[${refs[0]}] button "Top 1"`,
        `[${refs[1]}] button "Middle 1"`,
        `[${refs[2]}] button "Middle 2"`,
        "… 2 more elements not shown; use find",
      ].join("\n"),
    ]
      .filter(Boolean)
      .join("\n\n"),
    "The capped element list ends with the number of elements left out."
  );

  await cleanup();
});
