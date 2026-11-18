/* Any copyright is dedicated to the Public Domain.
   https://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

const SECRET = "correct-horse-battery-staple";

/**
 * Records every activity payload as Pageportal sent it, raw, so a test can
 * look for text that must never appear in one.
 */
function recordActivity() {
  const payloads = [];
  const observer = (_subject, _topic, data) => payloads.push(data);
  Services.obs.addObserver(observer, "pageportal-activity");
  registerCleanupFunction(() =>
    Services.obs.removeObserver(observer, "pageportal-activity")
  );
  return payloads;
}

add_task(async function test_activity_for_open_act_close() {
  const payloads = recordActivity();
  const before = Date.now();

  const { sessionId } = await PagePortal.open({ url: FORM_URL });
  const { elements } = await PagePortal.snapshot(sessionId);
  const field = elements.find(e => e.role === "textbox");
  const submit = elements.find(e => e.role === "button");
  const fill = await PagePortal.act(sessionId, {
    action: "fill",
    ref: field.ref,
    value: SECRET,
  });
  ok(fill.ok, "The fill went through");
  const click = await PagePortal.act(sessionId, {
    action: "click",
    ref: submit.ref,
  });
  ok(click.navigated, "The click submitted the form");
  ok(
    (await PagePortal.read({ sessionId })).text.includes(SECRET),
    "The page did receive the typed value"
  );
  await PagePortal.close(sessionId);

  const events = payloads.map(data => JSON.parse(data));
  Assert.deepEqual(
    events.map(({ verb, action, role, name, outcome, host }) => ({
      verb,
      action,
      role,
      name,
      outcome,
      host,
    })),
    [
      { verb: "open", outcome: "ok", host: "example.com" },
      {
        verb: "act",
        action: "fill",
        role: "textbox",
        name: "Full name",
        outcome: "ok",
        host: "example.com",
      },
      {
        verb: "act",
        action: "click",
        role: "button",
        name: "Send form",
        outcome: "ok",
        host: "example.com",
      },
      { verb: "close", outcome: "ok", host: "example.com" },
    ].map(e => ({ action: undefined, role: undefined, name: undefined, ...e })),
    "Open, both acts and close were reported in order"
  );
  ok(
    events.every(e => e.sessionId === sessionId),
    "Every event names the session"
  );
  ok(
    events.every(e => e.time >= before && e.time <= Date.now()),
    "Every event has a timestamp"
  );
  ok(
    payloads.every(data => !data.includes(SECRET)),
    "No payload carries the typed value"
  );
});

add_task(async function test_stopped_act_and_user_close_are_reported() {
  const payloads = recordActivity();
  const { sessionId } = await PagePortal.open({ url: CLICK_URL });
  const tab = await tabForSession(sessionId);
  const { elements } = await PagePortal.snapshot(sessionId);

  PagePortalGate.stop();
  registerCleanupFunction(() => PagePortalGate.resume());
  const result = await PagePortal.act(sessionId, {
    action: "click",
    ref: elements.find(e => e.role === "button").ref,
  });
  is(result.error, "stopped", "The act was stopped");
  PagePortalGate.resume();

  BrowserTestUtils.removeTab(tab);

  const events = payloads.map(data => JSON.parse(data));
  Assert.deepEqual(
    events.map(e => `${e.verb}:${e.action ?? ""}:${e.outcome}`),
    ["open::ok", "act:click:stopped", "close::ok"],
    "The stopped act and the user's closing the tab were reported"
  );
});
