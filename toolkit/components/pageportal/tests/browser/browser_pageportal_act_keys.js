/* Any copyright is dedicated to the Public Domain.
   https://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

add_task(async function test_press_enter_submits() {
  const { tab, browser } = await openActPage();
  const ref = await refFor(browser, "#name");
  const loaded = BrowserTestUtils.browserLoaded(browser, false, url =>
    url.includes("record_submit.sjs")
  );

  const result = await getActActor(browser).perform({
    action: "press",
    key: "Enter",
    ref,
  });

  Assert.deepEqual(result, { ok: true, navigated: true });
  await loaded;
  const query = await SpecialPowers.spawn(
    browser,
    [],
    () => content.document.getElementById("query").textContent
  );
  Assert.equal(
    new URLSearchParams(query).get("name"),
    "old",
    "Enter in the field submitted its form"
  );

  BrowserTestUtils.removeTab(tab);
});

add_task(async function test_press_goes_to_the_focused_element() {
  const { tab, browser } = await openActPage();
  await SpecialPowers.spawn(browser, [], () => {
    content.document.getElementById("password").focus();
  });

  const result = await getActActor(browser).perform({
    action: "press",
    key: "Escape",
  });

  Assert.deepEqual(result, { ok: true, navigated: false });
  Assert.ok(
    (await pageEvents(browser)).includes("keydown:password:true"),
    "The focused field saw a trusted keydown"
  );

  BrowserTestUtils.removeTab(tab);
});

add_task(async function test_press_unknown_key() {
  const { tab, browser } = await openActPage();

  const result = await getActActor(browser).perform({
    action: "press",
    key: "NotAKey",
  });

  Assert.equal(result.ok, false, "The key was refused");
  Assert.equal(result.error, "unsupported");

  BrowserTestUtils.removeTab(tab);
});
