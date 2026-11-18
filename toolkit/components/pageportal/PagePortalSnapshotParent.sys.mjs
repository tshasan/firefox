/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// @ts-check

/**
 * @import { Snapshot, SnapshotOptions } from './PagePortal.d.ts'
 */

/**
 * Asks a page for its text and the elements an agent can act on.
 */
export class PagePortalSnapshotParent extends JSWindowActorParent {
  /**
   * Doesn't wait for the page to be ready: callers run PageExtractor's
   * readiness check first.
   *
   * @param {SnapshotOptions} [options]
   * @returns {Promise<Snapshot>}
   */
  async snapshot(options = {}) {
    return this.sendQuery("PagePortalSnapshot:Snapshot", options);
  }
}
