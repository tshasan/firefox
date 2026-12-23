/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { setTimeout as sleep } from "node:timers/promises";
import { z } from "zod";

const term = z.string().trim().min(1).max(120);
export const steps = z
  .array(
    z.union([
      z.object({ click: z.string().regex(/^e\d+$/) }).strict(),
      z.object({ find: term }).strict(),
      z.object({ verify: term }).strict(),
      z.object({ extract: term }).strict(),
      z
        .object({
          collect: z.enum([
            "button",
            "link",
            "textbox",
            "checkbox",
            "combobox",
          ]),
          filter: term.optional(),
          offset: z.number().int().min(0).max(150).optional(),
        })
        .strict(),
      z.object({ inspect: z.literal(true) }).strict(),
      z.object({ read: term }).strict(),
      z.object({ page: z.number().int().min(1).max(999) }).strict(),
      z.object({ wait: term }).strict(),
      z.object({ retry: z.literal("Retry"), until: term }).strict(),
      z
        .object({
          lines: term,
          reduce: z.enum(["count", "sum", "min", "max"]).optional(),
        })
        .strict(),
      z.object({ overview: z.literal(true) }).strict(),
    ])
  )
  .min(1)
  .max(5);

export function compact(snapshot) {
  return {
    preview: snapshot.text.slice(0, 800),
    controls: snapshot.elements
      .slice(0, 20)
      .map(({ ref, role, name, context, disabled }) => ({
        ref,
        role,
        name,
        context,
        disabled,
      })),
    more:
      snapshot.elements.length > 20 ||
      snapshot.text.length > 800 ||
      snapshot.markdown.includes("more elements not shown"),
  };
}

function aggregate(text, step) {
  const rows = text
    .split("\n")
    .filter(line => line.toLowerCase().includes(step.lines.toLowerCase()));
  if (!step.reduce) {
    return {
      count: rows.length,
      lines: rows.slice(0, 12).map(line => line.slice(0, 200)),
    };
  }
  if (step.reduce === "count") {
    return { count: rows.length };
  }
  if (!rows.length) {
    throw Error("No matching lines");
  }
  const cents = rows.map(line => {
    const matches = line.match(/-?\d[\d,]*(?:\.\d+)?/g);
    if (
      matches?.length !== 1 ||
      !/^-?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$/.test(matches[0])
    ) {
      throw Error("Expected one decimal amount per line");
    }
    const value = Math.round(Number(matches[0].replaceAll(",", "")) * 100);
    if (!Number.isSafeInteger(value)) {
      throw Error("Amount out of range");
    }
    return value;
  });
  const result = cents.reduce((a, b) => {
    const value = step.reduce === "sum" ? a + b : Math[step.reduce](a, b);
    if (!Number.isSafeInteger(value)) {
      throw Error("Total out of range");
    }
    return value;
  });
  return { count: rows.length, value: result / 100 };
}

function collect(page, step) {
  const offset = step.offset ?? 0;
  const filter = step.filter?.toLowerCase() ?? "";
  const matches = page.elements.filter(
    e =>
      e.role === step.collect &&
      [e.name, e.context].some(v => v?.toLowerCase().includes(filter))
  );
  return {
    inSnapshot: matches.length,
    more:
      offset + 20 < matches.length ||
      page.markdown.includes("more elements not shown"),
    controls: matches
      .slice(offset, offset + 20)
      .map(({ ref, name, context, disabled, checked }) => ({
        ref,
        name,
        context,
        disabled,
        checked,
      })),
  };
}

function excerpt(text, needle) {
  const pos = text.toLowerCase().indexOf(needle.toLowerCase());
  return pos < 0
    ? null
    : text.slice(Math.max(0, pos - 160), pos + needle.length + 320);
}

export function inspect(page) {
  const controls = page.elements
    .slice(0, 32)
    .map(e =>
      [e.ref, e.role, e.name, e.context, e.disabled ? "disabled" : null]
        .filter(Boolean)
        .join(" ")
    );
  return {
    title: page.title,
    text: page.text.slice(0, 1200),
    controls,
    pages: Math.ceil(page.text.length / 12000),
    partial:
      page.text.length > 1200 ||
      page.elements.length > 32 ||
      page.markdown.includes("more elements not shown"),
  };
}

function changes(before, after) {
  if (before.url !== after.url) {
    return inspect(after);
  }
  const old = new Set(before.markdown.split("\n"));
  const added = after.markdown
    .split("\n")
    .filter(line => line.trim() && !old.has(line));
  return {
    changed: before.markdown !== after.markdown,
    added: added.join("\n").slice(0, 1800),
  };
}

export async function executePlan(call, input, initial, concise = false) {
  const plan = steps.parse(input);
  let page = initial ?? (await call("snapshot", {}));
  const origin = new URL(page.url).origin;
  if (!["http:", "https:"].includes(new URL(page.url).protocol)) {
    throw Error("Unsupported page");
  }
  const deadline = Date.now() + 15000;
  let result;
  let commands = 0;
  const send = async (verb, args) => {
    if (++commands > 32 || Date.now() > deadline) {
      throw Error("Plan budget reached");
    }
    return call(verb, args);
  };
  const refresh = async snapshot => {
    page = snapshot ?? (await send("snapshot", {}));
    if (new URL(page.url).origin !== origin) {
      throw Error("Origin changed; inspect the new page");
    }
  };
  let navigated = false;
  const click = async ref => {
    if (navigated) {
      throw Error("Inspect the new document before clicking again");
    }
    const outcome = await send("act", { action: { action: "click", ref } });
    if (!outcome.ok) {
      throw Error(outcome.message || "Action refused");
    }
    navigated = !!outcome.navigated;
    await refresh(outcome.snapshot);
  };
  let beforeClick;
  for (const [index, step] of plan.entries()) {
    if (step.click) {
      beforeClick = page;
      await click(step.click);
      if (concise) {
        result = navigated ? inspect(page) : changes(beforeClick, page);
      } else {
        result = compact(page);
      }
    } else if (step.inspect) {
      result = inspect(page);
    } else if (step.collect) {
      result = collect(page, step);
    } else if (step.extract) {
      result = { excerpt: excerpt(page.text, step.extract) };
    } else if (step.verify) {
      await refresh();
      const evidence = excerpt(page.text, step.verify);
      const existed =
        beforeClick && excerpt(beforeClick.text, step.verify) !== null;
      if (!evidence || existed) {
        return {
          page,
          result: {
            verified: false,
            step: index + 1,
            reason: existed
              ? "Already present before action"
              : "Expected text absent",
            observation: inspect(page),
          },
        };
      }
      result = { verified: true, evidence };
    } else if (step.find) {
      result = (
        await send("find", { query: step.find, contextual: true })
      ).elements.map(({ ref, role, name, context, disabled }) => ({
        ref,
        role,
        name,
        context,
        disabled,
      }));
    } else if (step.read) {
      await refresh(await send("snapshot", { query: step.read }));
      result = { passages: page.passages, controls: page.focusedElements };
    } else if (step.page) {
      const offset = (step.page - 1) * 12000;
      result = page.text.slice(offset, offset + 12000);
    } else if (step.lines) {
      result = aggregate(page.text, step);
    } else if (step.overview) {
      result = compact(page);
    } else {
      const target = (step.wait ?? step.until).toLowerCase();
      let retries = 0;
      const prior =
        concise && (beforeClick || step.retry) ? (beforeClick ?? page) : null;
      const existing = new Set(prior?.text.split("\n"));
      const evidence = () =>
        page.text
          .split("\n")
          .find(
            line => !existing.has(line) && line.toLowerCase().includes(target)
          );
      while (!evidence()) {
        if (step.retry && retries < 3) {
          const matches = page.elements.filter(
            e => e.role === "button" && e.name === step.retry && !e.disabled
          );
          if (matches.length > 1) {
            throw Error("Ambiguous retry button");
          }
          if (matches.length) {
            retries++;
            beforeClick = page;
            await click(matches[0].ref);
            continue;
          }
        }
        await sleep(500);
        await refresh();
      }
      result = prior
        ? { excerpt: excerpt(page.text, evidence().slice(0, 240)) }
        : aggregate(page.text, { lines: target });
    }
  }
  return { page, result };
}
