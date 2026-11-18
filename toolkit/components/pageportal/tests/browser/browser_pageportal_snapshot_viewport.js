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
