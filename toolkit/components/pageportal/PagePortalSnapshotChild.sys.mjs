/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// @ts-check

/**
 * @import { InteractiveElement, Snapshot, SnapshotOptions } from './PagePortal.d.ts'
 */

import { XPCOMUtils } from "resource://gre/modules/XPCOMUtils.sys.mjs";

const lazy = XPCOMUtils.declareLazy({
  extractTextFromDOM:
    "moz-src:///toolkit/components/pageextractor/DOMExtractor.sys.mjs",
  PagePortalIndex:
    "moz-src:///toolkit/components/pageportal/PagePortalIndex.sys.mjs",
  CONTEXT_CONTAINERS:
    "moz-src:///toolkit/components/pageportal/PagePortalIndex.sys.mjs",
  PagePortalRefs:
    "moz-src:///toolkit/components/pageportal/PagePortalRefs.sys.mjs",
});

const DEFAULT_MAX_ELEMENTS = 150;
const MAX_NAME_LENGTH = 80;
const MAX_VALUE_LENGTH = 200;
const MAX_CONTEXT_LENGTH = 50;
// Stops reading a container's text well past what the context can hold.
const MAX_CONTEXT_SCAN_LENGTH = 500;
const WHITESPACE_REGEX = /\s+/g;

const INTERACTIVE_ROLES = new Set([
  "button",
  "checkbox",
  "combobox",
  "link",
  "listbox",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "option",
  "radio",
  "searchbox",
  "slider",
  "spinbutton",
  "switch",
  "tab",
  "textbox",
  "treeitem",
]);

const CHECKABLE_ROLES = new Set([
  "checkbox",
  "menuitemcheckbox",
  "menuitemradio",
  "radio",
  "switch",
]);

/** @type {Record<string, string | null>} */
const INPUT_ROLES = {
  hidden: null,
  button: "button",
  submit: "button",
  reset: "button",
  image: "button",
  file: "button",
  checkbox: "checkbox",
  radio: "radio",
  range: "slider",
  number: "spinbutton",
  search: "searchbox",
};

const HEADINGS = "h1, h2, h3, h4, h5, h6, [role=heading]";

const LETTER_REGEX = /\p{L}/u;

const BUTTON_INPUT_TYPES = new Set(["button", "submit", "reset"]);

/**
 * Input types the model needs to tell apart from a plain text field, e.g. so it
 * doesn't type into a file picker.
 */
const SHOWN_INPUT_TYPES = new Set([
  "color",
  "date",
  "datetime-local",
  "email",
  "file",
  "month",
  "password",
  "tel",
  "time",
  "url",
  "week",
]);

const SECRET_AUTOCOMPLETE_TOKENS = new Set([
  "current-password",
  "new-password",
  "one-time-code",
]);

/**
 * Elements whose text is their options or contents, not part of a label.
 */
const LABEL_EXCLUDED_ELEMENTS = new Set(["datalist", "select", "textarea"]);

const CONTEXT_EXCLUDED_ELEMENTS = new Set([
  ...LABEL_EXCLUDED_ELEMENTS,
  "noscript",
  "script",
  "style",
  "template",
]);

/**
 * Input types whose value is safe and useful to show. Password is left out on
 * purpose: its value must never leave the content process.
 */
const VALUE_INPUT_TYPES = new Set([
  "color",
  "date",
  "datetime-local",
  "email",
  "month",
  "number",
  "range",
  "search",
  "tel",
  "text",
  "time",
  "url",
  "week",
]);

/**
 * @param {string | null | undefined} text
 * @param {number} maxLength
 */
function normalize(text, maxLength) {
  return (text ?? "")
    .replace(WHITESPACE_REGEX, " ")
    .trim()
    .slice(0, maxLength)
    .trimEnd();
}

/**
 * Cuts at the last sentence end, or failing that the last space, so the model
 * never sees half a word.
 *
 * @param {string} text
 * @param {number | undefined} maxLength
 */
function truncate(text, maxLength) {
  if (!maxLength || text.length <= maxLength) {
    return text;
  }
  const cut = text.slice(0, maxLength);
  const sentenceEnd = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("\n"));
  if (sentenceEnd > maxLength / 2) {
    return cut.slice(0, sentenceEnd + 1).trimEnd();
  }
  const space = cut.lastIndexOf(" ");
  return (space > 0 ? cut.slice(0, space) : cut).trimEnd();
}

/**
 * Children in rendering order: a shadow host shows its shadow tree, and a slot
 * shows what is assigned to it, else its fallback content.
 *
 * @param {Element} element
 * @returns {Iterable<Element>}
 */
function renderedChildren(element) {
  const shadowRoot = element.openOrClosedShadowRoot;
  // UA widgets are Firefox's own internals of controls like <input>, and hold
  // the control's raw value, so they must never be walked.
  if (shadowRoot && !shadowRoot.isUAWidget()) {
    return shadowRoot.children;
  }
  if (element.localName === "slot") {
    const assigned = /** @type {HTMLSlotElement} */ (
      element
    ).assignedElements();
    if (assigned.length) {
      return assigned;
    }
  }
  return element.children;
}

/**
 * @param {Element} element
 * @returns {string | null}
 */
function implicitRole(element) {
  switch (element.localName) {
    case "a":
      return element.hasAttribute("href") ? "link" : null;
    case "button":
    case "summary":
      return "button";
    case "input": {
      const { type } = /** @type {HTMLInputElement} */ (element);
      return type in INPUT_ROLES ? INPUT_ROLES[type] : "textbox";
    }
    case "select": {
      const select = /** @type {HTMLSelectElement} */ (element);
      return select.multiple || select.size > 1 ? "listbox" : "combobox";
    }
    case "textarea":
      return "textbox";
  }
  const html = /** @type {HTMLElement} */ (element);
  return html.isContentEditable && !html.parentElement?.isContentEditable
    ? "textbox"
    : null;
}

/**
 * @param {Element} element
 * @returns {string | null}
 */
function roleOf(element) {
  const implicit = implicitRole(element);
  const explicit = element.getAttribute("role")?.trim().split(" ")[0];
  if (explicit && (implicit || INTERACTIVE_ROLES.has(explicit))) {
    return explicit;
  }
  return implicit;
}

/**
 * @param {Node} node
 * @returns {string}
 */
function labelText(node) {
  let text = "";
  for (const child of node.childNodes) {
    if (child.nodeType === child.TEXT_NODE) {
      text += /** @type {Text} */ (child).data;
    } else if (!LABEL_EXCLUDED_ELEMENTS.has(child.localName)) {
      text += labelText(child);
    }
  }
  return text;
}

/**
 * For elements named only by what they contain, e.g. an icon link whose name
 * is in a child's title.
 *
 * @param {Element} element
 * @returns {string}
 */
function descendantName(element) {
  for (const descendant of element.querySelectorAll(
    "[aria-label], [title], [alt]"
  )) {
    const name = normalize(
      descendant.getAttribute("aria-label") ||
        descendant.getAttribute("title") ||
        descendant.getAttribute("alt"),
      MAX_NAME_LENGTH
    );
    if (name) {
      return name;
    }
  }
  return "";
}

/**
 * @param {Element} element
 * @returns {string}
 */
function labelledByName(element) {
  const labelledBy = element.getAttribute("aria-labelledby");
  if (!labelledBy) {
    return "";
  }
  const root = /** @type {Document | ShadowRoot} */ (element.getRootNode());
  return normalize(
    labelledBy
      .split(" ")
      .map(id => id && root.getElementById(id)?.textContent)
      .join(" "),
    MAX_NAME_LENGTH
  );
}

/**
 * @param {Element} element
 * @returns {string}
 */
function accessibleName(element) {
  const labelledBy = labelledByName(element);
  if (labelledBy) {
    return labelledBy;
  }

  const input = /** @type {HTMLInputElement} */ (element);
  const candidates = [
    element.getAttribute("aria-label"),
    ...Array.from(
      input.labels ?? [],
      label =>
        normalize(labelText(label), MAX_NAME_LENGTH) || descendantName(label)
    ),
    element.getAttribute("alt"),
    element.localName === "input" && BUTTON_INPUT_TYPES.has(input.type)
      ? input.value
      : null,
    element.getAttribute("title"),
    element.getAttribute("placeholder"),
    element.textContent,
  ];
  for (const candidate of candidates) {
    const name = normalize(candidate, MAX_NAME_LENGTH);
    if (name) {
      return name;
    }
  }
  return descendantName(element);
}

/**
 * Whether the field holds a secret, such as a password, a card number or a
 * one-time code, whose value must never leave the content process.
 *
 * @param {Element} element
 */
function isSecret(element) {
  if (
    element.localName === "input" &&
    /** @type {HTMLInputElement} */ (element).type === "password"
  ) {
    return true;
  }
  const tokens = (element.getAttribute("autocomplete") ?? "")
    .toLowerCase()
    .split(WHITESPACE_REGEX);
  return tokens.some(
    token => token.startsWith("cc-") || SECRET_AUTOCOMPLETE_TOKENS.has(token)
  );
}

/**
 * @param {Element} element
 * @returns {string | undefined}
 */
function displayedValue(element) {
  if (isSecret(element)) {
    return undefined;
  }
  let value;
  switch (element.localName) {
    case "input": {
      const input = /** @type {HTMLInputElement} */ (element);
      if (VALUE_INPUT_TYPES.has(input.type)) {
        value = input.value;
      }
      break;
    }
    case "textarea":
      value = /** @type {HTMLTextAreaElement} */ (element).value;
      break;
    case "select":
      value = Array.from(
        /** @type {HTMLSelectElement} */ (element).selectedOptions,
        option => option.text
      ).join(", ");
      break;
  }
  return value ? normalize(value, MAX_VALUE_LENGTH) : undefined;
}

/**
 * @param {Element} element
 * @param {string} role
 * @returns {boolean | undefined}
 */
function checkedOf(element, role) {
  if (!CHECKABLE_ROLES.has(role)) {
    return undefined;
  }
  if (element.localName === "input") {
    return /** @type {HTMLInputElement} */ (element).checked;
  }
  return element.getAttribute("aria-checked") === "true";
}

/**
 * @param {Element} element
 * @param {string} role
 * @returns {InteractiveElement}
 */
function describe(element, role) {
  /** @type {InteractiveElement} */
  const described = {
    ref: lazy.PagePortalRefs.refFor(element),
    role,
    name: accessibleName(element),
  };
  if (element.localName === "input") {
    const { type } = /** @type {HTMLInputElement} */ (element);
    if (SHOWN_INPUT_TYPES.has(type)) {
      described.inputType = type;
    }
  }
  const value = displayedValue(element);
  if (value) {
    described.value = value;
  }
  const checked = checkedOf(element, role);
  if (checked !== undefined) {
    described.checked = checked;
  }
  if (
    element.matches(":disabled") ||
    element.getAttribute("aria-disabled") === "true"
  ) {
    described.disabled = true;
  }
  const href = /** @type {HTMLAnchorElement} */ (element).href;
  if (typeof href === "string" && href && !href.startsWith("javascript:")) {
    described.href = href;
  }
  return described;
}

/**
 * Text that has a letter in it, so ranks, prices and separators like "|" are
 * left out, and so are the elements in `skipped`.
 *
 * @param {Node} node
 * @param {Set<Element>} skipped
 * @returns {string}
 */
function contextText(node, skipped) {
  let text = "";
  for (const child of node.childNodes) {
    if (text.length > MAX_CONTEXT_SCAN_LENGTH) {
      break;
    }
    if (child.nodeType === child.TEXT_NODE) {
      const { data } = /** @type {Text} */ (child);
      if (LETTER_REGEX.test(data)) {
        text += ` ${data}`;
      }
    } else if (
      child.nodeType === child.ELEMENT_NODE &&
      !skipped.has(/** @type {Element} */ (child)) &&
      !CONTEXT_EXCLUDED_ELEMENTS.has(child.localName)
    ) {
      text += contextText(child, skipped);
    }
  }
  return text;
}

/**
 * @param {string | null | undefined} text
 */
function shortContext(text) {
  return truncate(normalize(text, MAX_CONTEXT_SCAN_LENGTH), MAX_CONTEXT_LENGTH);
}

/** @param {Element} container */
function containerLabel(container) {
  return shortContext(
    labelledByName(container) ||
      container.getAttribute("aria-label") ||
      (container.localName === "fieldset"
        ? container.querySelector(":scope > legend")?.textContent
        : null)
  );
}

/**
 * @param {Element} container
 * @param {Set<Element>} skipped
 */
function ancestorLabel(container, skipped) {
  const label = containerLabel(container);
  if (label) {
    return label;
  }
  const heading = container.querySelector(`:scope > :is(${HEADINGS})`);
  return heading ? shortContext(contextText(heading, skipped)) : "";
}

/**
 * The container's label, else its first heading, else for a table row its
 * first cell with text, else its text.
 *
 * @param {Element} container
 * @param {Element} element
 * @param {Set<Element>} skipped Elements whose text is left out, the ones that
 *   share a name with another element.
 * @returns {string}
 */
function containerContext(container, element, skipped) {
  const label = containerLabel(container);
  if (label) {
    return label;
  }
  const heading = container.querySelector(HEADINGS);
  if (heading && !heading.contains(element)) {
    const text = shortContext(contextText(heading, skipped));
    if (text) {
      return text;
    }
  }
  if (
    container.localName === "tr" ||
    container.getAttribute("role") === "row"
  ) {
    for (const cell of container.children) {
      if (!cell.contains(element)) {
        const text = shortContext(contextText(cell, skipped));
        if (text) {
          return text;
        }
      }
    }
  }
  return shortContext(contextText(container, skipped));
}

/**
 * Gives elements that share a role and name the context of their nearest
 * container, so the model can tell them apart. If the containers' contexts
 * are the same, tries once more one container up, then gives up.
 *
 * @param {Element[]} elements
 * @param {InteractiveElement[]} described In the same order as `elements`.
 */
function addContexts(elements, described) {
  /** @type {Map<string, number[]>} */
  const groups = new Map();
  described.forEach(({ role, name }, index) => {
    const key = `${role} ${name}`;
    const group = groups.get(key);
    if (group) {
      group.push(index);
    } else {
      groups.set(key, [index]);
    }
  });
  const duplicates = [...groups.values()].filter(group => group.length > 1);
  const skipped = new Set(duplicates.flat().map(index => elements[index]));

  for (const group of duplicates) {
    let pending = group.map(index => ({
      element: elements[index],
      described: described[index],
      /** @type {Element | null | undefined} */
      container: elements[index],
      context: "",
    }));
    /** @type {Set<string>} */
    const assigned = new Set();
    for (let level = 0; level < 2 && pending.length; level++) {
      /** @type {Map<string, number>} */
      const counts = new Map();
      for (const entry of pending) {
        entry.container = entry.container?.parentElement?.closest(
          lazy.CONTEXT_CONTAINERS
        );
        entry.context = entry.container
          ? containerContext(entry.container, entry.element, skipped)
          : "";
        counts.set(entry.context, (counts.get(entry.context) ?? 0) + 1);
      }
      for (const entry of pending) {
        if (
          entry.context &&
          counts.get(entry.context) === 1 &&
          !assigned.has(entry.context)
        ) {
          entry.described.context = entry.context;
          assigned.add(entry.context);
        }
      }
      pending = pending.filter(entry => !entry.described.context);
    }
  }
}

/**
 * Leaves out `href`: links are clicked by ref, and long ad and tracking URLs
 * would dominate the snapshot's size.
 *
 * @param {InteractiveElement} element
 * @returns {string}
 */
export function elementLine({
  ref,
  role,
  inputType,
  name,
  context,
  value,
  checked,
  disabled,
}) {
  let line = `[${ref}] ${role}`;
  if (inputType) {
    line += ` (${inputType})`;
  }
  if (name) {
    line += ` ${JSON.stringify(name)}`;
  }
  if (context) {
    line += ` (${context})`;
  }
  if (value) {
    line += ` = ${JSON.stringify(value)}`;
  }
  if (checked) {
    line += " (checked)";
  }
  if (disabled) {
    line += " (disabled)";
  }
  return line;
}

/**
 * @param {Array<{element: Element, role: string}>} found
 * @param {NonNullable<SnapshotOptions["find"]>} filter
 * @param {number} limit
 * @param {import("./PagePortalIndex.sys.mjs").PagePortalIndex} index
 * @returns {InteractiveElement[]}
 */
function rankedElements(found, filter, limit, index) {
  const query = filter.query.trim().normalize("NFKC").toLowerCase();
  const terms = [...new Set(query.split(/\s+/u))];
  if (!query || terms.length > 32) {
    return [];
  }
  const skipped = new Set(found.map(item => item.element));
  const contexts = new Map();
  const outerLabels = new Map();
  const matches = [];
  for (const { element, role } of found) {
    if (filter.role && filter.role !== role) {
      continue;
    }
    const name = accessibleName(element).normalize("NFKC").toLowerCase();
    const labels = [];
    for (const [depth, container] of index.ancestors(element).entries()) {
      const cache = depth ? outerLabels : contexts;
      if (!cache.has(container)) {
        cache.set(
          container,
          depth
            ? ancestorLabel(container, skipped)
            : containerContext(container, element, skipped)
        );
      }
      const text = cache.get(container);
      if (text && !labels.includes(text)) {
        labels.push(text);
      }
    }
    const context = labels.reverse().join(" > ");
    const label = context.normalize("NFKC").toLowerCase();
    const numbers = (name + " " + label).match(/\p{N}+/gu);
    if (
      !terms.every(term =>
        /^\p{N}+$/u.test(term)
          ? numbers?.includes(term)
          : name.includes(term) || label.includes(term)
      )
    ) {
      continue;
    }
    let score = terms.filter(term => name.includes(term)).length / terms.length;
    if (name.includes(query)) {
      score = name === query ? 3 : 2;
    }
    matches.push({ element, role, context, score });
  }
  matches.sort((a, b) => b.score - a.score);
  return matches.slice(0, limit).map(({ element, role, context }) => {
    const result = describe(element, role);
    delete result.value;
    if (context) {
      result.context = context;
    }
    return result;
  });
}

/**
 * @param {string} text
 * @param {string} query
 * @returns {string[]}
 */
function relevantPassages(text, query) {
  const terms = [
    ...new Set(query.normalize("NFKC").toLowerCase().trim().split(/\s+/u)),
  ];
  if (!terms[0] || terms.length > 32) {
    return [];
  }
  const hits = [];
  for (let start = 0; start < text.length; start += 480) {
    const block = text
      .slice(start, start + 640)
      .normalize("NFKC")
      .toLowerCase();
    const words = new Set(block.match(/[\p{L}\p{N}]+/gu));
    if (terms.some(term => /^\p{N}+$/u.test(term) && !words.has(term))) {
      continue;
    }
    const count = terms.filter(term => words.has(term)).length;
    if (count && count >= terms.length / 2) {
      hits.push({ start, count });
    }
  }
  hits.sort((a, b) => b.count - a.count);
  const best = hits[0];
  if (!best) {
    return [];
  }
  const second = hits.find(hit => Math.abs(hit.start - best.start) >= 960);
  return (second ? [best, second] : [best]).map(({ start }) =>
    text.slice(Math.max(0, start - 120), start + 760).trim()
  );
}

/**
 * Reports a page's text and the elements an agent can act on.
 */
export class PagePortalSnapshotChild extends JSWindowActorChild {
  /** @type {import("./PagePortalIndex.sys.mjs").PagePortalIndex | undefined} */
  #index;

  didDestroy() {
    this.#index?.disconnect();
    this.#index = undefined;
  }

  receiveMessage({ name, data }) {
    if (name === "PagePortalSnapshot:Snapshot") {
      return this.#snapshot(data);
    }
    return undefined;
  }

  /**
   * @param {SnapshotOptions} options
   * @returns {Snapshot}
   */
  #snapshot({
    maxTextLength,
    justViewport,
    maxElements = DEFAULT_MAX_ELEMENTS,
    find,
    focus,
  }) {
    const { document } = this;
    const root = document.body ?? document.documentElement;
    const { text } = find
      ? { text: "" }
      : lazy.extractTextFromDOM(document, root, {
          justViewport,
          sourceUrl: document.documentURI,
          sufficientLength: maxTextLength,
          useSimpleText: true,
        });
    const truncatedText = truncate(text, maxTextLength);
    const { elements, omitted, focusedElements } = this.#interactiveElements(
      justViewport,
      maxElements,
      focus,
      find
    );
    const lines = elements.map(elementLine);
    if (omitted) {
      lines.push(`… ${omitted} more elements not shown; use find`);
    }
    const markdown = [truncatedText, lines.join("\n")]
      .filter(Boolean)
      .join("\n\n");
    return {
      url: document.URL,
      title: document.title,
      text: truncatedText,
      ...(focus && {
        focusedElements,
        passages: relevantPassages(truncatedText, focus.query),
      }),
      elements,
      markdown,
    };
  }

  /**
   * Over `maxElements`, keeps the elements in the viewport, then fills up with
   * the rest in document order. The result stays in document order.
   *
   * @param {boolean | undefined} justViewport
   * @param {number} maxElements
   * @param {SnapshotOptions["focus"]} [focus]
   * @param {SnapshotOptions["find"]} [find]
   * @returns {{ elements: InteractiveElement[], omitted: number, focusedElements?: InteractiveElement[] }}
   */
  #interactiveElements(justViewport, maxElements, focus, find) {
    const { document } = this;
    const viewport = document.defaultView.visualViewport;
    const isInViewport = element => {
      const rect = element.getBoundingClientRect();
      return (
        rect.bottom > viewport.offsetTop &&
        rect.top < viewport.offsetTop + viewport.height &&
        rect.right > viewport.offsetLeft &&
        rect.left < viewport.offsetLeft + viewport.width
      );
    };

    /** @type {Array<{ element: Element, role: string }>} */
    let found = [];
    const collect = element => {
      const role = roleOf(element);
      if (
        role &&
        element.checkVisibility({ visibilityProperty: true }) &&
        (!justViewport || isInViewport(element))
      ) {
        found.push({ element, role });
      }
    };
    if (focus || find) {
      this.#index ??= new lazy.PagePortalIndex(document);
    }
    const candidates = this.#index?.controls();
    if (candidates) {
      for (const element of candidates) {
        collect(element);
      }
    } else if (document.documentElement) {
      const visit = element => {
        collect(element);
        for (const child of renderedChildren(element)) {
          visit(child);
        }
      };
      visit(document.documentElement);
    }

    if (find) {
      return {
        elements: rankedElements(found, find, maxElements, this.#index),
        omitted: 0,
      };
    }

    const focusedElements = focus
      ? rankedElements(found, focus, 5, this.#index)
      : undefined;
    if (focus && maxElements === 0) {
      return { elements: [], omitted: found.length, focusedElements };
    }
    const omitted = Math.max(0, found.length - maxElements);
    if (omitted) {
      const inViewport = justViewport
        ? found
        : found.filter(({ element }) => isInViewport(element));
      const kept = new Set(inViewport.slice(0, maxElements));
      for (const candidate of found) {
        if (kept.size >= maxElements) {
          break;
        }
        kept.add(candidate);
      }
      found = found.filter(candidate => kept.has(candidate));
    }
    const elements = found.map(({ element, role }) => describe(element, role));
    addContexts(
      found.map(({ element }) => element),
      elements
    );
    return { elements, omitted, focusedElements };
  }
}
