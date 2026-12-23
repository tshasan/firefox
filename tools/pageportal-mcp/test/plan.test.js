/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import assert from "node:assert/strict";
import { test } from "node:test";
import { compact, executePlan } from "../src/plan.js";

const page = {
  url: "http://localhost/",
  text: "Hardware $2.35\nHardware $1.75\nOther $12",
  elements: [],
  markdown: "",
};
const unexpected = () => assert.fail("Unexpected command");

test("reduces matching decimal lines locally", async () => {
  for (const [reduce, value] of [
    ["sum", 4.1],
    ["min", 1.75],
    ["max", 2.35],
  ]) {
    const { result } = await executePlan(
      unexpected,
      [{ lines: "hardware", reduce }],
      page
    );
    assert.deepEqual(result, { count: 2, value });
  }
  await assert.rejects(
    executePlan(unexpected, [{ lines: "row", reduce: "sum" }], {
      ...page,
      text: "Row 1 $4",
    }),
    /one decimal/
  );
});

test("invalid plans fail before any actions", async () => {
  for (const plan of [
    [{ click: "e1" }, { eval: "x" }],
    Array(6).fill({ overview: true }),
    [{ retry: "Submit", until: "done" }],
  ]) {
    await assert.rejects(executePlan(unexpected, plan, page));
  }
});

test("stops on refusal, navigation or origin changes", async () => {
  for (const result of [
    { ok: false, message: "denied" },
    { ok: true, navigated: true, snapshot: page },
    { ok: true, snapshot: { ...page, url: "https://example.org" } },
  ]) {
    let count = 0;
    await assert.rejects(
      executePlan(
        async () => {
          count++;
          return result;
        },
        [{ click: "e1" }, { click: "e2" }],
        page
      )
    );
    assert.equal(count, 1);
  }
});

test("retries use fresh refs and stop when evidence appears", async () => {
  const calls = [];
  const call = async (verb, { action }) => {
    assert.equal(verb, "act");
    calls.push(action.ref);
    return {
      ok: true,
      snapshot:
        calls.length === 3
          ? page
          : {
              ...page,
              text: "Failed",
              elements: [
                {
                  name: "Retry",
                  role: "button",
                  ref: "e" + (calls.length + 1),
                },
              ],
            },
    };
  };
  const { result } = await executePlan(
    call,
    [
      { click: "e1" },
      { retry: "Retry", until: "Hardware" },
      { lines: "Hardware", reduce: "count" },
    ],
    page
  );
  assert.deepEqual(calls, ["e1", "e2", "e3"]);
  assert.deepEqual(result, { count: 2 });
});

test("compact overview omits values and bounds controls", () => {
  const summary = compact({
    ...page,
    elements: Array(25).fill({ value: "private", name: "Field" }),
  });
  assert.equal(summary.controls.length, 20);
  assert.ok(summary.more);
  assert.ok(!JSON.stringify(summary).includes("private"));
});

test("verify rejects stale evidence and stops the remaining batch", async () => {
  const verbs = [];
  const call = async verb => {
    verbs.push(verb);
    return verb === "act" ? { ok: true, snapshot: page } : page;
  };
  const { result } = await executePlan(
    call,
    [{ click: "e1" }, { verify: "Hardware" }, { click: "e2" }],
    page,
    true
  );
  assert.equal(result.verified, false);
  assert.deepEqual(verbs, ["act", "snapshot"]);
});

test("verify checks fresh evidence after an action", async () => {
  const call = async verb =>
    verb === "act"
      ? { ok: true, snapshot: page }
      : { ...page, text: "Order complete" };
  const { result } = await executePlan(
    call,
    [{ click: "e1" }, { verify: "Complete" }],
    page,
    true
  );
  assert.equal(result.verified, true);
  assert.match(result.evidence, /Order complete/);
});

test("local collection excludes unrelated controls and field values", async () => {
  const input = {
    ...page,
    elements: [
      { role: "textbox", ref: "e1", name: "Email", value: "secret" },
      { role: "button", name: "Email" },
    ],
  };
  const { result } = await executePlan(
    unexpected,
    [{ collect: "textbox", filter: "email" }],
    input
  );
  assert.equal(result.inSnapshot, 1);
  assert.ok(!JSON.stringify(result).includes("secret"));
  assert.equal(
    (await executePlan(unexpected, [{ extract: "missing" }], input)).result
      .excerpt,
    null
  );
});

test("a retry ignores instructions already mentioning the target", async () => {
  const original = { ...page, text: "Look for a reference" };
  const ready = {
    ...original,
    text: original.text + "\nArchive reference\nAR-42",
  };
  const { result } = await executePlan(
    async verb => {
      assert.equal(verb, "snapshot");
      return ready;
    },
    [{ retry: "Retry", until: "reference" }],
    original,
    true
  );
  assert.match(result.excerpt, /AR-42/);
});
