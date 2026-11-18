/* Any copyright is dedicated to the Public Domain.
   https://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

add_task(async function test_click_is_trusted() {
  const { tab, browser } = await openActPage();
  const ref = await refFor(browser, "#button");

  const result = await getActActor(browser).perform({ action: "click", ref });

  Assert.deepEqual(result, { ok: true, navigated: false });
  const events = await pageEvents(browser);
  for (const expected of [
    "mousedown:button:true",
    "mouseup:button:true",
    "click:button:true",
  ]) {
    Assert.ok(events.includes(expected), `The page saw ${expected}`);
  }
  Assert.ok(
    !events.some(e => e.endsWith(":false")),
    "The page saw no untrusted events"
  );

  BrowserTestUtils.removeTab(tab);
});

add_task(async function test_link_click_navigates() {
  const { tab, browser } = await openActPage();
  const ref = await refFor(browser, "#link");
  const targetURL = TEST_ROOT + "link_target.html";
  const loaded = BrowserTestUtils.browserLoaded(browser, false, targetURL);

  const result = await getActActor(browser).perform({ action: "click", ref });

  Assert.deepEqual(result, { ok: true, navigated: true });
  await loaded;
  Assert.equal(browser.currentURI.spec, targetURL, "The tab followed the link");

  BrowserTestUtils.removeTab(tab);
});

add_task(async function test_covered_element_is_not_interactable() {
  const { tab, browser } = await openActPage();
  const ref = await refFor(browser, "#covered");

  const result = await getActActor(browser).perform({ action: "click", ref });

  Assert.equal(result.ok, false, "The click was refused");
  Assert.equal(result.error, "not-interactable");
  Assert.stringContains(
    result.message,
    "#overlay",
    "The message names the covering element"
  );
  Assert.ok(
    !(await pageEvents(browser)).some(e => e.startsWith("click:")),
    "Nothing on the page was clicked"
  );

  BrowserTestUtils.removeTab(tab);
});

add_task(async function test_removed_element_is_stale() {
  const { tab, browser } = await openActPage();
  const ref = await refFor(browser, "#doomed");
  await SpecialPowers.spawn(browser, [], () => {
    content.document.getElementById("doomed").remove();
  });
  const actor = getActActor(browser);

  const result = await actor.perform({ action: "click", ref });

  Assert.equal(result.ok, false, "The click was refused");
  Assert.equal(result.error, "stale-ref");
  Assert.strictEqual(
    await actor.describe(ref),
    null,
    "A stale ref describes as null"
  );

  BrowserTestUtils.removeTab(tab);
});

add_task(async function test_scroll_page_and_ref() {
  const { tab, browser } = await openActPage();
  const actor = getActActor(browser);
  const scrollY = () => SpecialPowers.spawn(browser, [], () => content.scrollY);

  const down = await actor.perform({ action: "scroll", direction: "down" });

  Assert.deepEqual(down, { ok: true, navigated: false });
  Assert.greater(await scrollY(), 0, "The page scrolled down");

  const ref = await refFor(browser, "#button");
  await actor.perform({ action: "scroll", ref });
  Assert.equal(await scrollY(), 0, "Scrolling to the top button scrolled up");

  BrowserTestUtils.removeTab(tab);
});
