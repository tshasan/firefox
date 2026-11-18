/* Any copyright is dedicated to the Public Domain.
   https://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

const CLICK = { action: "click", ref: "1" };
const FILL = { action: "fill", ref: "1", value: "hunter2" };

const ROWS = [
  { verb: "open", url: "about:blank", expected: "deny" },
  { verb: "snapshot", url: "about:config", expected: "deny" },
  {
    verb: "read",
    url: "chrome://browser/content/browser.xhtml",
    expected: "deny",
  },
  {
    verb: "snapshot",
    url: "resource://gre/modules/XPCOMUtils.sys.mjs",
    expected: "deny",
  },
  {
    verb: "act",
    url: "moz-extension://00000000-0000-0000-0000-000000000000/page.html",
    identity: "isolated",
    action: CLICK,
    target: makeTarget(),
    expected: "deny",
  },
  { verb: "read", url: "file:///etc/hosts", expected: "deny" },
  { verb: "open", url: "data:text/html,hello", expected: "deny" },
  { verb: "navigate", url: "javascript:alert(1)", expected: "deny" },
  {
    verb: "screenshot",
    url: "view-source:https://example.com/",
    expected: "deny",
  },
  { verb: "read", url: "not a url", expected: "deny" },
  {
    verb: "act",
    url: "https://example.com/",
    identity: "isolated",
    action: CLICK,
    target: makeTarget({ tag: "input", type: "file", isFileInput: true }),
    expected: "deny",
  },
  {
    verb: "act",
    url: "http://localhost:8000/",
    action: CLICK,
    target: makeTarget({ tag: "input", type: "file", isFileInput: true }),
    expected: "deny",
  },

  { verb: "read", url: "https://example.com/", expected: "allow" },
  { verb: "snapshot", url: "https://example.com/", expected: "allow" },
  // eslint-disable-next-line sdl/no-insecure-url
  { verb: "screenshot", url: "http://example.com/", expected: "allow" },
  {
    verb: "open",
    url: "https://example.com/",
    identity: "isolated",
    expected: "allow",
  },
  {
    verb: "act",
    url: "https://example.com/",
    identity: "isolated",
    action: CLICK,
    target: makeTarget(),
    expected: "allow",
  },
  {
    verb: "act",
    url: "https://example.com/",
    identity: "isolated",
    action: { action: "scroll", direction: "down" },
    expected: "allow",
  },
  {
    verb: "act",
    url: "https://example.com/search",
    identity: "isolated",
    action: { action: "press", key: "Enter", ref: "1" },
    target: makeTarget({
      tag: "input",
      type: "search",
      formAction: "https://example.com/results",
    }),
    expected: "allow",
  },

  { verb: "open", url: "http://localhost:3000/", expected: "allow" },
  // eslint-disable-next-line sdl/no-insecure-url
  { verb: "navigate", url: "http://127.0.0.1:8080/app", expected: "allow" },
  // eslint-disable-next-line sdl/no-insecure-url
  { verb: "open", url: "http://[::1]:5000/", expected: "allow" },
  {
    verb: "act",
    // eslint-disable-next-line sdl/no-insecure-url
    url: "http://app.localhost/login",
    action: FILL,
    target: makeTarget({ tag: "input", type: "password", isPassword: true }),
    expected: "allow",
  },
  {
    verb: "act",
    url: "https://127.0.0.1/checkout",
    action: FILL,
    target: makeTarget({
      tag: "input",
      type: "text",
      autocomplete: "cc-number",
    }),
    expected: "allow",
  },
  {
    verb: "act",
    url: "http://localhost:3000/form",
    action: CLICK,
    target: makeTarget({
      tag: "button",
      type: "submit",
      formAction: "https://example.org/collect",
    }),
    expected: "allow",
  },
];

add_task(async function test_policy_table_without_prompts() {
  await BrowserTestUtils.withNewTab("https://example.com/", async browser => {
    const prompts = countPrompts();
    for (const { expected, ...row } of ROWS) {
      const request = {
        sessionId: "s1",
        identity: "user",
        browsingContext: browser.browsingContext,
        ...row,
      };
      Assert.equal(
        await PagePortalGate.check(request),
        expected,
        `${row.verb} ${row.url} as ${request.identity} with ${JSON.stringify(row.target ?? null)}`
      );
    }
    prompts.stop();
    Assert.equal(prompts.count, 0, "None of these rows asked the user");
  });
});

add_task(async function test_disabled_denies_everything() {
  await SpecialPowers.pushPrefEnv({
    set: [["browser.pageportal.enabled", false]],
  });
  Assert.ok(!PagePortalGate.enabled, "The pref turns Pageportal off");
  Assert.equal(
    await PagePortalGate.check({
      verb: "read",
      sessionId: null,
      url: "https://example.com/",
      identity: "isolated",
    }),
    "deny",
    "A disabled Gate denies even reads"
  );
  await SpecialPowers.popPrefEnv();
  Assert.ok(PagePortalGate.enabled, "Pageportal is on by default");
});
