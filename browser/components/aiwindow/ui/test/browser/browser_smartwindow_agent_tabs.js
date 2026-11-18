/* Any copyright is dedicated to the Public Domain.
   https://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

/**
 * The agent tab tools, which let the model open pages in isolated tabs through
 * Pageportal and act on them, end to end: the model is scripted with
 * MockEngineManager, the only mock, and everything from the tool call to the
 * page served over HTTP and back to the next model request is real. Modeled on
 * browser_security_chat.js and browser_security_get_open_tabs.js.
 */

/**
 * @type {import("../AIWindowTestUtils.sys.mjs")}
 */
const { MockEngineManager } = ChromeUtils.importESModule(
  "resource://testing-common/AIWindowTestUtils.sys.mjs"
);

const { PromptTestUtils } = ChromeUtils.importESModule(
  "resource://testing-common/PromptTestUtils.sys.mjs"
);

/**
 * @import { ChatConversation } from "../../modules/ChatConversation.sys.mjs"
 */

const TEST_ROOT = getRootDirectory(gTestPath).replace(
  "chrome://mochitests/content",
  "https://example.com"
);
const SHOP_URL = TEST_ROOT + "test_agent_tab_shop.html";
const LOGIN_URL = TEST_ROOT + "test_agent_tab_login.html";
const COOKIE_URL = TEST_ROOT + "test_agent_tab_cookie.sjs";
const USER_PAGE_URL = TEST_ROOT + "test_context_url_page.html";

const AGENT_TOOLS = [
  "open_agent_tab",
  "find_in_agent_tab",
  "act_in_agent_tab",
  "close_agent_tab",
];

add_setup(async function () {
  await SpecialPowers.pushPrefEnv({
    set: [
      ["browser.smartwindow.pageportal.enabled", true],
      ["browser.pageportal.enabled", true],
      ["browser.tabs.groups.enabled", true],
      ["places.semanticHistory.smartwindow.featureGate", false],
    ],
  });
  registerCleanupFunction(() => {
    const prefName = "browser.pageportal.isolatedUserContextId";
    const userContextId = Services.prefs.getIntPref(prefName, 0);
    if (userContextId) {
      ContextualIdentityService.remove(userContextId);
      Services.prefs.clearUserPref(prefName);
    }
    Services.cookies.removeAll();
  });
});

/**
 * Opens a Smart Window with its sidebar on the user's page.
 *
 * @param {string} url
 */
async function setup(url = USER_PAGE_URL) {
  // Install the mock before any Smart Window is opened.
  const mockEngineManager = new MockEngineManager();
  const { win, sidebarBrowser } = await openAIWindowWithSidebar(url);
  return {
    win,
    sidebarBrowser,
    mockEngineManager,
    async cleanup() {
      await mockEngineManager.rejectAllRequests();
      mockEngineManager.cleanupMocks();
      await BrowserTestUtils.closeWindow(win);
    },
  };
}

/**
 * Submits a user message. Without the user's page as context the conversation
 * holds no private data, which is what lets the model act on pages.
 *
 * @param {object} options
 * @param {Window} options.win
 * @param {MozBrowser} options.sidebarBrowser
 * @param {MockEngineManager} options.mockEngineManager
 * @param {string} options.message
 * @param {boolean} [options.withPageContext]
 * @returns {Promise<ChatConversation>}
 */
async function submit({
  win,
  sidebarBrowser,
  mockEngineManager,
  message,
  withPageContext = false,
}) {
  await mockEngineManager.respondTo({
    purpose: "convo-starters-sidebar",
    response: "A suggested conversation starter.",
  });
  const conversation = await TestUtils.waitForCondition(
    () => AIWindow.getActiveConversation(win),
    "The Smart Window has a conversation"
  );
  if (!withPageContext) {
    await SpecialPowers.spawn(sidebarBrowser, [], async () => {
      const smartbar = await ContentTaskUtils.waitForCondition(
        () =>
          content.document
            .querySelector("ai-window")
            ?.shadowRoot?.querySelector("#ai-window-smartbar"),
        "The sidebar smartbar is loaded"
      );
      const chips = smartbar.querySelector(".smartbar-context-chips-header");
      await ContentTaskUtils.waitForMutationCondition(
        chips,
        { childList: true, subtree: true },
        () => chips.websites?.length === 1
      );
      smartbar.removeContextMention(chips.websites[0].url);
    });
  }
  await typeInSmartbar(sidebarBrowser, message);
  await submitSmartbar(sidebarBrowser);
  return conversation;
}

/**
 * Has the model call a tool, and returns the result exactly as the next model
 * request carries it. That request is left pending, so the next callTool or
 * respond answers it.
 *
 * @param {MockEngineManager} mockEngineManager
 * @param {string} toolName
 * @param {object} toolParams
 * @returns {Promise<{ result: string, request: object, respond: Function }>}
 */
async function callTool(mockEngineManager, toolName, toolParams) {
  const id = await mockEngineManager.respondToWithToolCall({
    toolName,
    toolParams,
  });
  const { request, respond } = await mockEngineManager.captureRequest({
    purpose: "chat",
  });
  const message = request.args.findLast(
    m => m.role === "tool" && m.tool_call_id === id
  );
  return { result: JSON.parse(message.content), request, respond };
}

/**
 * The ref of the element line in a tool result that contains `text`, the way
 * a model reads it off the page it was given.
 *
 * @param {string} result
 * @param {string} text
 * @returns {string}
 */
function refIn(result, text) {
  const line = result
    .split("\n")
    .find(l => l.startsWith("[e") && l.includes(text));
  Assert.ok(line, `The page lists an element line with ${text}: ${result}`);
  return line.match(/^\[(e\d+)\]/)[1];
}

/**
 * @param {string} result
 * @returns {string}
 */
function sessionIn(result) {
  return result.match(/^Agent tab (\S+):/)[1];
}

/**
 * @param {Window} win
 * @returns {MozTabbrowserTab[]}
 */
function agentTabs(win) {
  return win.gBrowser.tabs.filter(tab => tab.group?.label === "Agent");
}

/**
 * @param {MozTabbrowserTab} tab
 * @param {string} selector
 * @param {string} property
 */
function readPage(tab, selector, property) {
  return SpecialPowers.spawn(
    tab.linkedBrowser,
    [selector, property],
    (sel, prop) => content.document.querySelector(sel)[prop]
  );
}

/**
 * Counts every prompt that opens until the returned `stop` is called.
 *
 * @returns {{ count: number, stop: Function }}
 */
function countPrompts() {
  const counter = { count: 0 };
  const observer = () => counter.count++;
  Services.obs.addObserver(observer, "common-dialog-loaded");
  counter.stop = () =>
    Services.obs.removeObserver(observer, "common-dialog-loaded");
  return counter;
}

/**
 * Has the model call act_in_agent_tab, and answers the confirmation Firefox
 * shows over the Smart Window the way the user would.
 *
 * @param {Window} win
 * @param {MockEngineManager} mockEngineManager
 * @param {object} toolParams
 * @param {boolean} allow
 * @returns {Promise<{ result: string, message: string, respond: Function }>}
 */
async function actWithConfirmation(win, mockEngineManager, toolParams, allow) {
  const prompt = PromptTestUtils.waitForPrompt(win, {
    modalType: Services.prompt.MODAL_TYPE_WINDOW,
    promptType: "confirmEx",
  });
  const acted = callTool(mockEngineManager, "act_in_agent_tab", toolParams);
  const dialog = await prompt;
  // Fluent isolates each argument with bidi marks.
  const message = dialog.ui.infoBody.textContent.replace(/[⁨⁩]/g, "");
  await PromptTestUtils.handlePrompt(dialog, {
    buttonNumClick: allow ? 0 : 1,
  });
  return { ...(await acted), message };
}

/**
 * Expands the action log as the user would and returns its rows' text.
 *
 * @param {MozBrowser} sidebarBrowser
 * @param {number} count - How many rows to wait for.
 * @returns {Promise<string[]>}
 */
async function readActionLog(sidebarBrowser, count) {
  const aiChatBrowser = BrowserTestUtils.querySelectorDeep(
    sidebarBrowser.contentDocument,
    "#aichat-browser"
  );
  return SpecialPowers.spawn(aiChatBrowser, [count], async rowCount => {
    const log = await ContentTaskUtils.waitForCondition(() => {
      const chatContent = content.document.querySelector("ai-chat-content");
      const card = chatContent?.shadowRoot.querySelector("ai-action-result");
      return card?.wrappedJSObject.rows?.length === rowCount && card;
    }, "The action log lists every step");
    await log.wrappedJSObject.updateComplete;
    log.shadowRoot.querySelector(".action-result-header").click();
    await log.wrappedJSObject.updateComplete;
    const labels = [
      ...log.shadowRoot.querySelectorAll(".action-result-expanded-row-label"),
    ];
    await content.document.l10n.translateElements(labels);
    // Fluent isolates each argument with bidi marks.
    return labels.map(label => label.textContent.replace(/[⁨⁩]/g, "").trim());
  });
}

/**
 * @returns {Promise<string[]>} The names of the tools the model is offered.
 */
async function offeredTools() {
  const { win, sidebarBrowser, mockEngineManager, cleanup } = await setup();
  await submit({
    win,
    sidebarBrowser,
    mockEngineManager,
    message: "Sign me up for the shoe shop newsletter.",
  });
  const { request, respond } = await mockEngineManager.captureRequest({
    purpose: "chat",
  });
  respond("Done.");
  await cleanup();
  return request.tools.map(tool => tool.function.name);
}

add_task(async function test_tools_are_offered_only_with_the_pref() {
  await SpecialPowers.pushPrefEnv({
    set: [["browser.smartwindow.pageportal.enabled", false]],
  });
  const withPrefOff = await offeredTools();
  await SpecialPowers.popPrefEnv();
  Assert.ok(
    withPrefOff.includes("get_page_content"),
    "The model is offered its other tools."
  );
  Assert.deepEqual(
    AGENT_TOOLS.filter(name => withPrefOff.includes(name)),
    [],
    "With the pref off, the model is not offered any agent tab tool."
  );

  const withPrefOn = await offeredTools();
  Assert.deepEqual(
    AGENT_TOOLS.filter(name => withPrefOn.includes(name)),
    AGENT_TOOLS,
    "With the pref on, the model is offered all four agent tab tools."
  );
});

add_task(async function test_agent_tab_is_isolated_and_in_the_smart_window() {
  const { win, sidebarBrowser, mockEngineManager, cleanup } = await setup(
    COOKIE_URL + "?set"
  );
  Assert.stringContains(
    await readPage(win.gBrowser.selectedTab, "p", "textContent"),
    "Cookie: none",
    "The user's own tab received the cookie it set only on later requests."
  );

  await submit({
    win,
    sidebarBrowser,
    mockEngineManager,
    message: "Which cookies does this site get?",
  });

  // Another window takes focus, so the most recent browser window is not the
  // one the user is chatting in.
  const otherWindow = await BrowserTestUtils.openNewBrowserWindow();
  await SimpleTest.promiseFocus(otherWindow);

  const { result } = await callTool(mockEngineManager, "open_agent_tab", {
    url: COOKIE_URL,
  });
  Assert.stringContains(
    result,
    "Cookie: none",
    "The model reads the page as a visitor without cookies."
  );
  Assert.ok(
    !result.includes("smartwindow=from-user"),
    "The cookie set in the user's default container is not sent from the agent tab."
  );

  const [tab] = agentTabs(win);
  Assert.equal(
    tab?.linkedBrowser.currentURI.spec,
    COOKIE_URL,
    "The page opens in the Agent tab group of the Smart Window the user chats in."
  );
  Assert.deepEqual(
    agentTabs(otherWindow),
    [],
    "The most recently focused window gets no agent tab."
  );
  Assert.notEqual(
    win.gBrowser.selectedTab,
    tab,
    "The agent tab opens in the background."
  );
  Assert.notEqual(tab.userContextId, 0, "The agent tab is in a container.");
  Assert.equal(
    tab.userContextId,
    Services.prefs.getIntPref("browser.pageportal.isolatedUserContextId"),
    "The agent tab runs in Pageportal's isolated container."
  );

  BrowserTestUtils.removeTab(tab);
  await BrowserTestUtils.closeWindow(otherWindow);
  await cleanup();
});

add_task(async function test_fill_and_click_reports_what_changed() {
  const { win, sidebarBrowser, mockEngineManager, cleanup } = await setup();
  const conversation = await submit({
    win,
    sidebarBrowser,
    mockEngineManager,
    message: "Subscribe me@example.org to the shoe shop newsletter.",
  });

  const opened = await callTool(mockEngineManager, "open_agent_tab", {
    url: SHOP_URL,
  });
  Assert.stringContains(
    opened.result,
    "Hear about new shoes first.",
    "The model receives the page text."
  );
  Assert.equal(
    conversation.securityProperties.untrustedInput,
    true,
    "Text from the agent tab marks the conversation as holding untrusted input."
  );
  Assert.equal(
    conversation.securityProperties.privateData,
    false,
    "Text from the isolated agent tab is not private data."
  );
  const sessionId = sessionIn(opened.result);
  const [tab] = agentTabs(win);

  const prompts = countPrompts();
  const filled = await callTool(mockEngineManager, "act_in_agent_tab", {
    session_id: sessionId,
    action: "fill",
    ref: refIn(opened.result, 'textbox "Email"'),
    value: "me@example.org",
  });
  Assert.equal(
    await readPage(tab, "#email", "value"),
    "me@example.org",
    "The model's text is typed into the page's field."
  );
  Assert.stringContains(
    filled.result,
    '"Email" = "me@example.org"',
    "The next model turn sees the field's new value."
  );

  const found = await callTool(mockEngineManager, "find_in_agent_tab", {
    session_id: sessionId,
    query: "subscribe",
  });
  const subscribe = refIn(found.result, 'button "Subscribe"');

  const clicked = await callTool(mockEngineManager, "act_in_agent_tab", {
    session_id: sessionId,
    action: "click",
    ref: subscribe,
  });
  Assert.equal(
    await readPage(tab, "#status", "textContent"),
    "Thanks, me@example.org is subscribed.",
    "The click reaches the page."
  );
  Assert.equal(
    clicked.result,
    `clicked ${subscribe}\n\nnew text:\nThanks, me@example.org is subscribed.`,
    "The next model turn receives the outcome and only the text that changed."
  );
  prompts.stop();
  Assert.equal(
    prompts.count,
    0,
    "A conversation without private data acts without asking the user."
  );

  const closed = await callTool(mockEngineManager, "close_agent_tab", {
    session_id: sessionId,
  });
  Assert.equal(closed.result, `closed ${sessionId}`, "The tab is closed.");
  Assert.deepEqual(agentTabs(win), [], "No agent tab is left open.");
  closed.respond("You're subscribed.");

  Assert.deepEqual(
    await readActionLog(sidebarBrowser, 5),
    [
      "Opened example.com in an agent tab",
      "Typed into “Email” on example.com",
      "Looked for “subscribe” on example.com",
      "Clicked “Subscribe” on example.com",
      "Closed the agent tab for example.com",
    ],
    "The action log tells the user what the agent did, step by step."
  );

  await cleanup();
});

add_task(async function test_refused_password_fill_reaches_the_model() {
  const { win, sidebarBrowser, mockEngineManager, cleanup } = await setup();
  await submit({
    win,
    sidebarBrowser,
    mockEngineManager,
    message: "Sign in to the shoe shop.",
  });

  const opened = await callTool(mockEngineManager, "open_agent_tab", {
    url: LOGIN_URL,
  });
  const [tab] = agentTabs(win);

  const prompt = PromptTestUtils.waitForPrompt(tab.linkedBrowser, {
    modalType: Services.prompt.MODAL_TYPE_TAB,
    promptType: "confirmEx",
  });
  const filled = callTool(mockEngineManager, "act_in_agent_tab", {
    session_id: sessionIn(opened.result),
    action: "fill",
    ref: refIn(opened.result, 'textbox (password) "Password"'),
    value: "hunter2",
  });
  const dialog = await prompt;
  Assert.stringContains(
    dialog.ui.infoBody.textContent,
    "example.com",
    "Firefox asks the user before the agent types a password on the site."
  );
  await PromptTestUtils.handlePrompt(dialog, { buttonNumClick: 1 });

  const { result } = await filled;
  Assert.equal(
    result,
    "error denied: The user denied fill. (the user refused this in Firefox; do not retry it)",
    "The model learns that the user refused, and not to retry."
  );
  Assert.equal(
    await readPage(tab, "#password", "value"),
    "",
    "Nothing is typed into the password field."
  );

  BrowserTestUtils.removeTab(tab);
  await cleanup();
});

add_task(async function test_private_and_untrusted_conversation_asks_to_act() {
  const { win, sidebarBrowser, mockEngineManager, cleanup } = await setup();
  const conversation = await submit({
    win,
    sidebarBrowser,
    mockEngineManager,
    message: "Subscribe me@example.org to the shoe shop newsletter.",
    withPageContext: true,
  });

  const opened = await callTool(mockEngineManager, "open_agent_tab", {
    url: SHOP_URL,
  });
  Assert.equal(
    conversation.securityProperties.privateData,
    true,
    "The user's page as context makes the conversation private."
  );
  Assert.equal(
    conversation.securityProperties.untrustedInput,
    true,
    "The agent tab's text makes it untrusted."
  );
  const [tab] = agentTabs(win);
  const fill = {
    session_id: sessionIn(opened.result),
    action: "fill",
    ref: refIn(opened.result, 'textbox "Email"'),
    value: "me@example.org",
  };

  // The prompt must show over the Smart Window the user chats in, even when
  // another window was focused more recently and the agent tab is not
  // selected.
  const otherWindow = await BrowserTestUtils.openNewBrowserWindow();
  await SimpleTest.promiseFocus(otherWindow);
  Assert.notEqual(
    win.gBrowser.selectedTab,
    tab,
    "The agent tab is in the background."
  );

  const refused = await actWithConfirmation(
    win,
    mockEngineManager,
    fill,
    false
  );
  Assert.stringContains(
    refused.message,
    "An AI agent wants to type “me@example.org” into the textbox “Email” on example.com.",
    "The prompt names the value that would leave, the element and the site."
  );
  Assert.stringContains(
    refused.message,
    "your private data",
    "The prompt tells the user why it asks."
  );
  Assert.equal(
    refused.result,
    "error denied: The user denied fill. (the user refused this in Firefox; do not retry it)",
    "The model learns that the user refused, and not to retry."
  );
  Assert.equal(
    await readPage(tab, "#email", "value"),
    "",
    "Nothing is typed into the page."
  );

  const allowed = await actWithConfirmation(win, mockEngineManager, fill, true);
  Assert.equal(
    await readPage(tab, "#email", "value"),
    "me@example.org",
    "Once the user allows it, the model's text is typed into the page."
  );
  Assert.stringContains(
    allowed.result,
    '"Email" = "me@example.org"',
    "The next model turn sees the field's new value."
  );

  const reopened = await callTool(mockEngineManager, "open_agent_tab", {
    url: LOGIN_URL,
  });
  // The model sees URLs as tokens, so the URL comes back as one.
  Assert.stringMatches(
    reopened.result,
    /^error blocked: Opening §url_token: \S+§ is not allowed because of untrusted and private content in the conversation\. \(do not retry; tell the user\)$/,
    "It still cannot load a page the user never opened or mentioned."
  );
  Assert.deepEqual(agentTabs(win), [tab], "No second agent tab was opened.");

  BrowserTestUtils.removeTab(tab);
  await BrowserTestUtils.closeWindow(otherWindow);
  await cleanup();
});

add_task(async function test_private_and_untrusted_password_fill_asks_once() {
  const { win, sidebarBrowser, mockEngineManager, cleanup } = await setup();
  await submit({
    win,
    sidebarBrowser,
    mockEngineManager,
    message: "Sign in to the shoe shop.",
    withPageContext: true,
  });
  const opened = await callTool(mockEngineManager, "open_agent_tab", {
    url: LOGIN_URL,
  });
  const [tab] = agentTabs(win);

  const prompts = countPrompts();
  const { message } = await actWithConfirmation(
    win,
    mockEngineManager,
    {
      session_id: sessionIn(opened.result),
      action: "fill",
      ref: refIn(opened.result, 'textbox (password) "Password"'),
      value: "hunter2",
    },
    true
  );
  prompts.stop();
  Assert.stringContains(
    message,
    "An AI agent wants to type into a password field on example.com.",
    "The prompt names the password field and the site."
  );
  Assert.ok(
    !message.includes("hunter2"),
    "The prompt does not show the password."
  );
  Assert.equal(
    await readPage(tab, "#password", "value"),
    "hunter2",
    "Once the user allows it, the password is typed."
  );
  Assert.equal(prompts.count, 1, "The user is asked once, not twice.");

  BrowserTestUtils.removeTab(tab);
  await cleanup();
});
