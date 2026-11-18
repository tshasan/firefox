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
  PagePortalRefs:
    "moz-src:///toolkit/components/pageportal/PagePortalRefs.sys.mjs",
});

const DEFAULT_MAX_ELEMENTS = 150;
const MAX_NAME_LENGTH = 80;
const MAX_VALUE_LENGTH = 200;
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
function accessibleName(element) {
  const labelledBy = element.getAttribute("aria-labelledby");
  if (labelledBy) {
    const root = /** @type {Document | ShadowRoot} */ (element.getRootNode());
    const name = normalize(
      labelledBy
        .split(" ")
        .map(id => id && root.getElementById(id)?.textContent)
        .join(" "),
      MAX_NAME_LENGTH
    );
    if (name) {
      return name;
    }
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
 * Leaves out `href`: links are clicked by ref, and long ad and tracking URLs
 * would dominate the snapshot's size.
 *
 * @param {InteractiveElement} element
 * @returns {string}
 */
function elementLine({ ref, role, inputType, name, value, checked, disabled }) {
  let line = `[${ref}] ${role}`;
  if (inputType) {
    line += ` (${inputType})`;
  }
  if (name) {
    line += ` ${JSON.stringify(name)}`;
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
 * Reports a page's text and the elements an agent can act on.
 */
export class PagePortalSnapshotChild extends JSWindowActorChild {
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
  }) {
    const { document } = this;
    const root = document.body ?? document.documentElement;
    const { text } = lazy.extractTextFromDOM(document, root, {
      justViewport,
      sourceUrl: document.documentURI,
      sufficientLength: maxTextLength,
      useSimpleText: true,
    });
    const truncatedText = truncate(text, maxTextLength);
    const { elements, omitted } = this.#interactiveElements(
      justViewport,
      maxElements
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
   * @returns {{ elements: InteractiveElement[], omitted: number }}
   */
  #interactiveElements(justViewport, maxElements) {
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
    const visit = element => {
      const role = roleOf(element);
      if (
        role &&
        element.checkVisibility({ visibilityProperty: true }) &&
        (!justViewport || isInViewport(element))
      ) {
        found.push({ element, role });
      }
      for (const child of renderedChildren(element)) {
        visit(child);
      }
    };
    if (document.documentElement) {
      visit(document.documentElement);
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
    return {
      elements: found.map(({ element, role }) => describe(element, role)),
      omitted,
    };
  }
}
