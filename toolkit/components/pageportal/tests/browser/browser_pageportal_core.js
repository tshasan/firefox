/* Any copyright is dedicated to the Public Domain.
   https://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

const { ProfilerTestUtils } = ChromeUtils.importESModule(
  "resource://testing-common/ProfilerTestUtils.sys.mjs"
);

add_task(async function test_click_returns_a_snapshot_of_its_effect() {
  const { sessionId, url, title } = await PagePortal.open({ url: CLICK_URL });
  is(url, CLICK_URL, "The session is on the requested page once open resolves");
  is(title, "Click test", "The page's title is reported");

  const before = await PagePortal.snapshot(sessionId);
  ok(before.text.includes("Not clicked"), "The snapshot has the page text");

  const [button] = await PagePortal.find(sessionId, {
    query: "PRESS",
    role: "button",
  });
  ok(button, "find matches the button's name ignoring case");
  Assert.deepEqual(
    await PagePortal.find(sessionId, { query: "press", role: "textbox" }),
    [],
    "find filters by role"
  );

  const result = await PagePortal.act(sessionId, {
    action: "click",
    ref: button.ref,
  });
  ok(result.ok, "The click succeeded");
  ok(!result.navigated, "The click did not navigate");
  ok(
    result.snapshot.text.includes("Clicked once"),
    "The snapshot returned with the result shows the click's effect"
  );
  ok(
    !result.snapshot.text.includes("Not clicked"),
    "The snapshot was taken after the click"
  );

  await PagePortal.close(sessionId);
});

add_task(async function test_act_snapshot_shows_async_effects() {
  const { sessionId } = await PagePortal.open({
    url: TEST_ROOT + "async.html",
  });
  for (const [query, expected] of [
    ["microtask", "Microtask result"],
    ["message", "Message result"],
    ["fetch", "Fetched result"],
  ]) {
    const [button] = await PagePortal.find(sessionId, { query });
    const result = await PagePortal.act(sessionId, {
      action: "click",
      ref: button.ref,
    });
    ok(!result.navigated, `The ${query} click did not navigate`);
    ok(
      result.snapshot.text.includes(expected),
      `The snapshot shows the update the ${query} click queued`
    );
  }
  await PagePortal.close(sessionId);
});

/**
 * PageExtractor's readiness wait runs the page's idle callback, which a
 * background tab only gets about once a second, so a non-navigating act and a
 * read of a page already known to be ready must not go through it.
 */
add_task(async function test_act_and_read_skip_the_readiness_wait() {
  const { sessionId } = await PagePortal.open({ url: CLICK_URL });
  const [button] = await PagePortal.find(sessionId, { query: "press" });

  const waits = async callback => {
    await ProfilerTestUtils.startProfilerForMarkerTests();
    let profile;
    try {
      await callback();
      profile = await ProfilerTestUtils.stopNowAndGetProfile();
    } finally {
      if (Services.profiler.IsActive()) {
        await Services.profiler.StopProfiler();
      }
    }
    return ProfilerTestUtils.getPayloadsOfTypeFromAllThreads(
      profile,
      "PageExtractor"
    ).filter(
      marker =>
        marker.phase === "wait-for-ready" && marker.process === "content"
    );
  };

  let result;
  const actWaits = await waits(async () => {
    result = await PagePortal.act(sessionId, {
      action: "click",
      ref: button.ref,
    });
  });
  ok(result.snapshot.text.includes("Clicked once"), "The click took effect");
  Assert.deepEqual(actWaits, [], "A non-navigating act doesn't wait");

  let read;
  const readWaits = await waits(async () => {
    read = await PagePortal.read({ sessionId });
  });
  ok(read.text.includes("Clicked once"), "read returns the page text");
  is(
    readWaits.length,
    1,
    "read checks readiness once, and getText doesn't wait again on a hidden tab"
  );

  await PagePortal.close(sessionId);
});

add_task(async function test_fill_and_submit_a_form() {
  const { sessionId } = await PagePortal.open({ url: FORM_URL });

  const [field] = await PagePortal.find(sessionId, { query: "full name" });
  ok(field, "The labelled field is found by its label");
  const fill = await PagePortal.act(sessionId, {
    action: "fill",
    ref: field.ref,
    value: "Ada Lovelace",
  });
  ok(fill.ok, "The fill succeeded");
  is(
    fill.snapshot.elements.find(element => element.ref === field.ref).value,
    "Ada Lovelace",
    "The returned snapshot shows the filled value"
  );

  const [submit] = await PagePortal.find(sessionId, {
    query: "send form",
    role: "button",
  });
  const result = await PagePortal.act(sessionId, {
    action: "click",
    ref: submit.ref,
  });
  ok(result.ok, "The submit click succeeded");
  ok(result.navigated, "Submitting the form navigated");
  is(result.snapshot.url, FORM_SUBMIT_URL, "The snapshot is of the response");
  ok(
    result.snapshot.text.includes("Received fullname=Ada+Lovelace"),
    "The response page echoes the submitted field"
  );

  const serverState = await (await fetch(FORM_SUBMIT_URL)).text();
  is(serverState, "fullname=Ada+Lovelace", "The server received the form");

  const stale = await PagePortal.act(sessionId, {
    action: "click",
    ref: submit.ref,
  });
  Assert.equal(
    stale.error,
    "stale-ref",
    "A ref from the replaced document no longer resolves"
  );

  await PagePortal.close(sessionId);
});

add_task(async function test_navigate_and_read() {
  const { sessionId } = await PagePortal.open({ url: CLICK_URL });
  const info = await PagePortal.navigate(sessionId, FORM_URL);
  is(info.url, FORM_URL, "navigate resolves on the new page");
  is(info.title, "Form test", "navigate reports the new page's title");

  const read = await PagePortal.read({ sessionId });
  is(read.url, FORM_URL, "read reports the session's page");
  ok(read.text.includes("Full name"), "read returns the page text");

  const { status } = await PagePortal.wait(sessionId);
  ok(
    ["ready", "hidden"].includes(status),
    `wait on a loaded page resolves at once (${status})`
  );

  await PagePortal.close(sessionId);
});

add_task(async function test_screenshot() {
  const { sessionId } = await PagePortal.open({ url: CLICK_URL });
  const { data, width, height } = await PagePortal.screenshot(sessionId);
  Assert.greater(width, 0, "The screenshot has a width");
  Assert.greater(height, 0, "The screenshot has a height");

  const image = new Image();
  image.src = "data:image/png;base64," + data;
  await image.decode();
  is(image.naturalWidth, width, "The data decodes as a PNG of that width");

  await PagePortal.close(sessionId);
});
