/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Per-document registry of element refs, shared by the snapshot and act
 * actors in the content process. Refs are never reused within a document, so a
 * ref to a removed element resolves to null instead of to a newer element.
 *
 * @type {WeakMap<Document, { next: number, byRef: Map<string, WeakRef<Element>>, byElement: WeakMap<Element, string> }>}
 */
const registries = new WeakMap();

function registryFor(document) {
  let registry = registries.get(document);
  if (!registry) {
    registry = { next: 1, byRef: new Map(), byElement: new WeakMap() };
    registries.set(document, registry);
  }
  return registry;
}

export const PagePortalRefs = {
  /**
   * @param {Element} element
   * @returns {string}
   */
  refFor(element) {
    const registry = registryFor(element.ownerDocument);
    let ref = registry.byElement.get(element);
    if (!ref) {
      ref = `e${registry.next++}`;
      registry.byElement.set(element, ref);
      registry.byRef.set(ref, new WeakRef(element));
    }
    return ref;
  },

  /**
   * @param {Document} document
   * @param {string} ref
   * @returns {Element | null}
   */
  resolve(document, ref) {
    const element = registries.get(document)?.byRef.get(ref)?.deref();
    return element?.isConnected ? element : null;
  },
};
