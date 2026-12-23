/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// @ts-check

/**
 * Ancestors whose label or text tells apart elements that share a name, like
 * the "Add to cart" button of each product.
 */
export const CONTEXT_CONTAINERS = [
  "li",
  "tr",
  "article",
  "section",
  "form",
  "fieldset",
  "dialog",
  "[role=listitem]",
  "[role=row]",
  "[role=article]",
  "[role=region]",
  "[role=form]",
  "[role=group]",
  "[role=dialog]",
  "[aria-label]",
  "[aria-labelledby]",
].join(", ");

// Keep a superset of roleOf's candidates. Role, visibility, names and values
// can change without a DOM mutation and must be read at snapshot time.
const CONTROLS =
  "a,button,summary,input,select,textarea,[role],[contenteditable]";

/** Rebuild on the next read after a burst of mutations. */
const MAX_PENDING_CHANGES = 64;

/** Cache control membership and ancestor paths for one document. */
export class PagePortalIndex {
  #document;
  #observer;
  /** @type {Set<Element>} */
  #controls = new Set();
  /** @type {WeakMap<Element, Element[]>} */
  #ancestors = new WeakMap();
  #active = false;
  /** @type {Set<Element>} */
  #added = new Set();
  #sort = false;

  /** @param {Document} document */
  constructor(document) {
    this.#document = document;
    this.#observer = new document.defaultView.MutationObserver(records =>
      this.#update(records)
    );
  }

  disconnect() {
    this.#observer.disconnect();
    this.#controls.clear();
    this.#added.clear();
    this.#ancestors = new WeakMap();
    this.#active = false;
    this.#sort = false;
  }

  /** @param {MutationRecord[]} records */
  #update(records) {
    if (!records.length) {
      return;
    }
    let removed = false;
    for (const record of records) {
      if (
        records.length + this.#added.size + record.addedNodes.length >
        MAX_PENDING_CHANGES
      ) {
        this.disconnect();
        return;
      }
      if (record.type === "attributes") {
        this.#ancestors = new WeakMap();
        const element = /** @type {Element} */ (record.target);
        if (
          element.getRootNode() !== this.#document ||
          !element.matches(CONTROLS)
        ) {
          this.#controls.delete(element);
        } else if (!this.#controls.has(element)) {
          this.#controls.add(element);
          this.#sort = true;
        }
        continue;
      }
      for (const node of record.removedNodes) {
        if (node.nodeType === node.ELEMENT_NODE) {
          removed = true;
        }
      }
      for (const node of record.addedNodes) {
        if (node.nodeType === node.ELEMENT_NODE) {
          this.#added.add(/** @type {Element} */ (node));
        }
      }
    }
    if (removed) {
      this.#ancestors = new WeakMap();
      for (const group of [this.#controls, this.#added]) {
        for (const element of group) {
          if (element.getRootNode() !== this.#document) {
            group.delete(element);
          }
        }
      }
    }
  }

  #collectAdditions() {
    for (const root of this.#added) {
      if (root.matches(CONTROLS)) {
        this.#controls.add(root);
      }
      for (const element of root.querySelectorAll(CONTROLS)) {
        this.#controls.add(element);
      }
    }
    this.#sort ||= this.#added.size > 0;
    this.#added.clear();
  }

  /** @returns {ReadonlySet<Element> | null} Null requests a composed-tree walk. */
  controls() {
    const doc = this.#document;
    if (
      doc.designMode === "on" ||
      doc.getConnectedShadowRoots().some(root => !root.isUAWidget())
    ) {
      this.disconnect();
      return null;
    }
    this.#update(this.#observer.takeRecords());
    if (!this.#active) {
      this.#controls = new Set(doc.querySelectorAll(CONTROLS));
      this.#observer.observe(doc, {
        subtree: true,
        childList: true,
        attributeFilter: [
          "role",
          "contenteditable",
          "aria-label",
          "aria-labelledby",
        ],
      });
      this.#active = true;
    }
    this.#collectAdditions();
    if (this.#sort) {
      const ordered = [...this.#controls];
      ordered.sort((a, b) =>
        a.compareDocumentPosition(b) & a.DOCUMENT_POSITION_FOLLOWING ? -1 : 1
      );
      this.#controls = new Set(ordered);
      this.#sort = false;
    }
    return this.#controls;
  }

  /**
   * @param {Element} element
   * @returns {Element[]}
   */
  ancestors(element) {
    const cached = this.#ancestors.get(element);
    if (cached) {
      return cached;
    }
    const path = [];
    let current = element.parentElement?.closest(CONTEXT_CONTAINERS);
    while (current && path.length < 3) {
      path.push(current);
      current = current.parentElement?.closest(CONTEXT_CONTAINERS);
    }
    if (this.#active) {
      this.#ancestors.set(element, path);
    }
    return path;
  }
}
