/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// @ts-check

/**
 * @import { ActAction, ActResult, GateTarget } from './PagePortal.d.ts'
 */

/**
 * Acts on a top-level document with trusted input. Callers consult the Gate
 * with what `describe` returns before calling `perform`.
 */
export class PagePortalActParent extends JSWindowActorParent {
  /**
   * @param {string} ref
   * @returns {Promise<GateTarget | null>} null if the ref no longer resolves.
   */
  describe(ref) {
    return this.sendQuery("PagePortalAct:Describe", { ref });
  }

  /**
   * @param {ActAction} action
   * @returns {Promise<ActResult>}
   */
  async perform(action) {
    try {
      return await this.sendQuery("PagePortalAct:Perform", action);
    } catch (error) {
      // The document went away before replying, which an action only does by
      // navigating it, e.g. into another process.
      if (error?.name === "AbortError") {
        return { ok: true, navigated: true };
      }
      throw error;
    }
  }
}
