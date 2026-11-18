/* Any copyright is dedicated to the Public Domain.
   https://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

const READ = {
  verb: "read",
  sessionId: null,
  url: "https://example.com/",
  identity: "isolated",
};
const LOCAL_OPEN = {
  verb: "open",
  sessionId: null,
  url: "http://localhost:3000/",
  identity: "user",
};

add_task(async function test_stop_denies_everything_until_resumed() {
  registerCleanupFunction(() => PagePortalGate.resume());
  Assert.equal(await PagePortalGate.check(READ), "allow", "Reads are allowed");

  const stoppedTopic = TestUtils.topicObserved("pageportal-stopped");
  PagePortalGate.stop();
  await stoppedTopic;
  Assert.ok(PagePortalGate.stopped, "The Gate reports it is stopped");
  Assert.equal(await PagePortalGate.check(READ), "deny", "Reads are denied");
  Assert.equal(
    await PagePortalGate.check(LOCAL_OPEN),
    "deny",
    "Even loopback is denied"
  );

  PagePortalGate.resume();
  Assert.ok(!PagePortalGate.stopped, "The Gate reports it is running");
  Assert.equal(await PagePortalGate.check(READ), "allow", "Reads work again");
});

add_task(async function test_stop_while_prompting_denies() {
  registerCleanupFunction(() => PagePortalGate.resume());
  const url = "https://sub1.test1.example.com/";
  await BrowserTestUtils.withNewTab(url, async browser => {
    const check = PagePortalGate.check({
      verb: "act",
      sessionId: "s1",
      url,
      identity: "isolated",
      action: { action: "fill", ref: "1", value: "hunter2" },
      target: makeTarget({ tag: "input", type: "password", isPassword: true }),
      browsingContext: browser.browsingContext,
    });
    const dialog = await PromptTestUtils.waitForPrompt(browser, {
      modalType: Services.prompt.MODAL_TYPE_TAB,
      promptType: "confirmEx",
    });
    PagePortalGate.stop();
    await PromptTestUtils.handlePrompt(dialog, { buttonNumClick: 0 });
    Assert.equal(
      await check,
      "deny",
      "An answer that arrives after stop() does not let the act through"
    );
  });
});
