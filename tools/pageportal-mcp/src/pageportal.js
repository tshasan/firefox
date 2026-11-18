/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The only place that knows Pageportal's WebDriver BiDi command names.
// Results mirror toolkit/components/pageportal/PagePortal.d.ts.

const PREFIX = "moz:pageportal.";

// Safe to resend when the connection dropped before Firefox answered.
const RETRYABLE = new Set([
  "list",
  "read",
  "snapshot",
  "find",
  "wait",
  "screenshot",
]);

/**
 * @param {import("./bidi.js").BidiClient} client
 */
export function pageportal(client) {
  /**
   * @param {"open"|"list"|"navigate"|"read"|"snapshot"|"find"|"act"|"wait"|"screenshot"|"close"} verb
   * @param {object} params
   */
  return async function call(verb, params = {}) {
    try {
      return await client.send(PREFIX + verb, params);
    } catch (e) {
      if (e.code === "connection-lost" && RETRYABLE.has(verb)) {
        return client.send(PREFIX + verb, params);
      }
      throw e;
    }
  };
}
