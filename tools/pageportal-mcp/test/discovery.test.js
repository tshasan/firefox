/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, it } from "node:test";
import { discoverEndpoints } from "../src/bidi.js";

const saved = { ...process.env };
afterEach(() => {
  process.env = { ...saved };
});

it("prefers FIREFOX_BIDI_URL over everything else", async () => {
  process.env.FIREFOX_BIDI_URL = "ws://127.0.0.1:1234/session";
  assert.deepEqual(await discoverEndpoints(), ["ws://127.0.0.1:1234/session"]);
});

it("reads the port Firefox wrote into the profile, then falls back to 9222", async () => {
  delete process.env.FIREFOX_BIDI_URL;
  const profile = await mkdtemp(join(tmpdir(), "pageportal-profile-"));
  try {
    await writeFile(
      join(profile, "WebDriverBiDiServer.json"),
      JSON.stringify({ ws_host: "127.0.0.1", ws_port: 40123 })
    );
    process.env.FIREFOX_PROFILE = profile;
    const urls = await discoverEndpoints();
    assert.equal(urls[0], "ws://127.0.0.1:40123/session");
    assert.equal(urls.at(-1), "ws://127.0.0.1:9222/session");
  } finally {
    await rm(profile, { recursive: true });
  }
});
