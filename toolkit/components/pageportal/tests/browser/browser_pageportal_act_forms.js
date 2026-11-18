/* Any copyright is dedicated to the Public Domain.
   https://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

add_task(async function test_fill_reaches_a_controlled_input() {
  const { tab, browser } = await openActPage();
  const ref = await refFor(browser, "#name");

  const result = await getActActor(browser).perform({
    action: "fill",
    ref,
    value: "Ada Lovelace",
  });

  Assert.deepEqual(result, { ok: true, navigated: false });
  const { controlled, value } = await SpecialPowers.spawn(browser, [], () => ({
    controlled: content.wrappedJSObject.controlled,
    value: content.document.getElementById("name").value,
  }));
  Assert.equal(controlled, "Ada Lovelace", "The page's state got the text");
  Assert.equal(value, "Ada Lovelace", "The old value was replaced");
  const events = await pageEvents(browser);
  Assert.ok(events.includes("keydown:name:true"), "Keys were trusted");
  Assert.ok(events.includes("input:name:true"), "Input was trusted");

  BrowserTestUtils.removeTab(tab);
});

add_task(async function test_fill_contenteditable() {
  const { tab, browser } = await openActPage();
  const ref = await refFor(browser, "#editor");

  const result = await getActActor(browser).perform({
    action: "fill",
    ref,
    value: "Hello",
  });

  Assert.deepEqual(result, { ok: true, navigated: false });
  Assert.equal(
    await SpecialPowers.spawn(
      browser,
      [],
      () => content.document.getElementById("editor").textContent
    ),
    "Hello",
    "The editable element holds the typed text"
  );
  Assert.ok(
    (await pageEvents(browser)).includes("input:editor:true"),
    "The editor saw a trusted input event"
  );

  BrowserTestUtils.removeTab(tab);
});

add_task(async function test_check_toggles_only_when_needed() {
  const { tab, browser } = await openActPage();
  const ref = await refFor(browser, "#agree");
  const actor = getActActor(browser);
  const isChecked = () =>
    SpecialPowers.spawn(
      browser,
      [],
      () => content.document.getElementById("agree").checked
    );

  const result = await actor.perform({ action: "check", ref, checked: true });

  Assert.deepEqual(result, { ok: true, navigated: false });
  Assert.ok(await isChecked(), "The checkbox is checked");
  let events = await pageEvents(browser);
  Assert.ok(events.includes("click:agree:true"), "A trusted click toggled it");
  Assert.ok(events.includes("change:agree:true"), "Change was trusted");

  const clicks = events.filter(e => e.startsWith("click:agree")).length;
  await actor.perform({ action: "check", ref, checked: true });
  events = await pageEvents(browser);
  Assert.equal(
    events.filter(e => e.startsWith("click:agree")).length,
    clicks,
    "An already checked box is not clicked again"
  );
  Assert.ok(await isChecked(), "The checkbox stays checked");

  BrowserTestUtils.removeTab(tab);
});

add_task(async function test_select_by_visible_text() {
  const { tab, browser } = await openActPage();
  const ref = await refFor(browser, "#color");

  const result = await getActActor(browser).perform({
    action: "select",
    ref,
    value: "Green",
  });

  Assert.deepEqual(result, { ok: true, navigated: false });
  Assert.equal(
    await SpecialPowers.spawn(
      browser,
      [],
      () => content.document.getElementById("color").value
    ),
    "g",
    "The option with that text is selected"
  );
  const events = await pageEvents(browser);
  Assert.ok(events.includes("input:color:true"), "Input was trusted");
  Assert.ok(events.includes("change:color:true"), "Change was trusted");

  BrowserTestUtils.removeTab(tab);
});

add_task(async function test_submit_button_submits_the_form() {
  const { tab, browser } = await openActPage();
  const nameRef = await refFor(browser, "#name");
  const agreeRef = await refFor(browser, "#agree");
  const submitRef = await refFor(browser, "#submit");
  const actor = getActActor(browser);
  await actor.perform({ action: "fill", ref: nameRef, value: "Ada" });
  await actor.perform({ action: "check", ref: agreeRef, checked: true });
  const loaded = BrowserTestUtils.browserLoaded(browser, false, url =>
    url.includes("record_submit.sjs")
  );

  const result = await actor.perform({ action: "click", ref: submitRef });

  Assert.deepEqual(result, { ok: true, navigated: true });
  await loaded;
  const query = await SpecialPowers.spawn(
    browser,
    [],
    () => content.document.getElementById("query").textContent
  );
  const params = new URLSearchParams(query);
  Assert.equal(params.get("name"), "Ada", "The server got the typed name");
  Assert.equal(params.get("agree"), "on", "The server got the checkbox");

  BrowserTestUtils.removeTab(tab);
});

add_task(async function test_describe_flags_a_password_field() {
  const { tab, browser } = await openActPage();
  const actor = getActActor(browser);
  const formAction = TEST_ROOT + "record_submit.sjs";

  Assert.deepEqual(
    await actor.describe(await refFor(browser, "#password")),
    {
      tag: "input",
      type: "password",
      autocomplete: "current-password",
      isPassword: true,
      isFileInput: false,
      formAction,
    },
    "The password field is flagged with its form's absolute action"
  );

  const submit = await actor.describe(await refFor(browser, "#submit"));
  Assert.equal(submit.type, "submit", "A typeless button reports submit");
  Assert.equal(submit.isPassword, false);
  Assert.equal(submit.formAction, formAction);

  const link = await actor.describe(await refFor(browser, "#link"));
  Assert.strictEqual(link.formAction, null, "A link has no form action");

  BrowserTestUtils.removeTab(tab);
});
