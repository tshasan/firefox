/* Any copyright is dedicated to the Public Domain.
   https://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

// The Gate remembers grants for the life of the process, so each task uses an
// origin no other task touches.

const CLICK = { action: "click", ref: "1" };

function actRequest(browser, url, identity, target, action = CLICK) {
  return {
    verb: "act",
    sessionId: "s1",
    url,
    identity,
    action,
    target,
    browsingContext: browser.browsingContext,
  };
}

add_task(async function test_user_identity_grant_is_remembered() {
  const url = "https://example.com/";
  await BrowserTestUtils.withNewTab(url, async browser => {
    const [result, message] = await Promise.all([
      PagePortalGate.check(actRequest(browser, url, "user", makeTarget())),
      answerTabPrompt(browser, true),
    ]);
    Assert.equal(result, "allow", "Allowing the prompt allows the act");
    Assert.stringContains(message, "AI agent", "The prompt names the agent");
    Assert.stringContains(message, "example.com", "The prompt names the site");
    Assert.stringContains(message, "click and type", "The prompt names acts");

    const prompts = countPrompts();
    Assert.equal(
      await PagePortalGate.check(
        actRequest(browser, url, "user", makeTarget())
      ),
      "allow",
      "A second act on the granted origin is allowed"
    );
    Assert.equal(
      await PagePortalGate.check({
        verb: "navigate",
        sessionId: "s1",
        url: "https://example.com/other/page",
        identity: "user",
        browsingContext: browser.browsingContext,
      }),
      "allow",
      "Navigating within the granted origin is allowed"
    );
    prompts.stop();
    Assert.equal(prompts.count, 0, "The grant was not asked for again");
  });
});

add_task(async function test_user_identity_refusal_is_remembered() {
  const url = "https://example.org/";
  await BrowserTestUtils.withNewTab(url, async browser => {
    const [result] = await Promise.all([
      PagePortalGate.check({
        verb: "open",
        sessionId: null,
        url,
        identity: "user",
        browsingContext: browser.browsingContext,
      }),
      answerTabPrompt(browser, false),
    ]);
    Assert.equal(result, "deny", "Refusing the prompt denies the open");

    const prompts = countPrompts();
    Assert.equal(
      await PagePortalGate.check(
        actRequest(browser, url, "user", makeTarget())
      ),
      "deny",
      "Later acts on the refused origin are denied"
    );
    prompts.stop();
    Assert.equal(prompts.count, 0, "The refusal was not asked for again");

    Assert.equal(
      await PagePortalGate.check(
        actRequest(browser, url, "isolated", makeTarget())
      ),
      "allow",
      "The refusal is only for the user identity"
    );
  });
});

add_task(async function test_concurrent_requests_share_one_prompt() {
  const url = "https://test1.example.org/";
  await BrowserTestUtils.withNewTab(url, async browser => {
    const prompts = countPrompts();
    const checks = Promise.all([
      PagePortalGate.check(actRequest(browser, url, "user", makeTarget())),
      PagePortalGate.check(actRequest(browser, url, "user", makeTarget())),
    ]);
    await answerTabPrompt(browser, true);
    Assert.deepEqual(await checks, ["allow", "allow"], "Both acts allowed");
    prompts.stop();
    Assert.equal(prompts.count, 1, "Only one prompt was shown");
  });
});

add_task(async function test_open_without_a_tab_prompts_on_the_window() {
  const url = "https://test2.example.org/";
  const [result, message] = await Promise.all([
    PagePortalGate.check({
      verb: "open",
      sessionId: null,
      url,
      identity: "user",
    }),
    answerWindowPrompt(window, true),
  ]);
  Assert.equal(result, "allow", "Allowing the window prompt allows the open");
  Assert.stringContains(message, "test2.example.org", "It names the site");
  Assert.stringContains(message, "open", "It names the action");
});

add_task(async function test_password_asks_every_time() {
  const url = "https://example.net/login";
  const password = makeTarget({
    tag: "input",
    type: "password",
    isPassword: true,
  });
  const fill = { action: "fill", ref: "1", value: "hunter2" };
  await BrowserTestUtils.withNewTab(url, async browser => {
    const request = actRequest(browser, url, "isolated", password, fill);
    let [result, message] = await Promise.all([
      PagePortalGate.check(request),
      answerTabPrompt(browser, true),
    ]);
    Assert.equal(result, "allow", "The first password fill is allowed");
    Assert.stringContains(message, "password", "The prompt names passwords");
    Assert.stringContains(message, "example.net", "The prompt names the site");

    [result] = await Promise.all([
      PagePortalGate.check(request),
      answerTabPrompt(browser, false),
    ]);
    Assert.equal(result, "deny", "The second fill asked again and was refused");
  });
});

add_task(async function test_password_on_a_granted_user_origin_still_asks() {
  const url = "https://test1.example.com/login";
  const password = makeTarget({
    tag: "input",
    type: "password",
    isPassword: true,
  });
  await BrowserTestUtils.withNewTab(url, async browser => {
    const [granted] = await Promise.all([
      PagePortalGate.check(actRequest(browser, url, "user", makeTarget())),
      answerTabPrompt(browser, true),
    ]);
    Assert.equal(granted, "allow", "The origin is granted");

    const [result, message] = await Promise.all([
      PagePortalGate.check(actRequest(browser, url, "user", password)),
      answerTabPrompt(browser, true),
    ]);
    Assert.equal(result, "allow", "The password act is allowed");
    Assert.stringContains(message, "password", "The grant did not cover it");
  });
});

add_task(async function test_payment_field_asks_every_time() {
  const url = "https://test2.example.com/checkout";
  const card = makeTarget({
    tag: "input",
    type: "text",
    autocomplete: "billing cc-number",
  });
  const fill = { action: "fill", ref: "1", value: "4111111111111111" };
  await BrowserTestUtils.withNewTab(url, async browser => {
    const request = actRequest(browser, url, "isolated", card, fill);
    for (let attempt = 0; attempt < 2; attempt++) {
      const [result, message] = await Promise.all([
        PagePortalGate.check(request),
        answerTabPrompt(browser, true),
      ]);
      Assert.equal(result, "allow", "The payment fill is allowed");
      Assert.stringContains(message, "payment", "The prompt names payment");
    }
  });
});

add_task(async function test_cross_origin_form_submission_asks() {
  const url = "https://www.example.com/form";
  const formAction = "https://example.org/collect";
  await BrowserTestUtils.withNewTab(url, async browser => {
    const submit = makeTarget({ tag: "button", type: "submit", formAction });
    let [result, message] = await Promise.all([
      PagePortalGate.check(actRequest(browser, url, "isolated", submit)),
      answerTabPrompt(browser, false),
    ]);
    Assert.equal(result, "deny", "Refusing denies the submit click");
    Assert.stringContains(message, "www.example.com", "It names the page");
    Assert.stringContains(message, "example.org", "It names the destination");

    const field = makeTarget({ tag: "input", type: "email", formAction });
    [result] = await Promise.all([
      PagePortalGate.check(
        actRequest(browser, url, "isolated", field, {
          action: "press",
          key: "Enter",
          ref: "1",
        })
      ),
      answerTabPrompt(browser, true),
    ]);
    Assert.equal(result, "allow", "Enter in a form field asks too");

    const prompts = countPrompts();
    Assert.equal(
      await PagePortalGate.check(
        actRequest(
          browser,
          url,
          "isolated",
          makeTarget({
            tag: "input",
            type: "submit",
            formAction: "https://www.example.com/save",
          })
        )
      ),
      "allow",
      "A same-origin submit is allowed"
    );
    Assert.equal(
      await PagePortalGate.check(
        actRequest(browser, url, "isolated", field, {
          action: "fill",
          ref: "1",
          value: "a@example.com",
        })
      ),
      "allow",
      "Filling a field of a cross-origin form is not a submission"
    );
    prompts.stop();
    Assert.equal(prompts.count, 0, "Neither asked the user");
  });
});
