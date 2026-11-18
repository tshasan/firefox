/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { readdir, readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import WebSocket from "ws";

const DEFAULT_URL = "ws://127.0.0.1:9222/session";
const SERVER_FILE = "WebDriverBiDiServer.json";

export class PortalError extends Error {
  /**
   * @param {string} code
   *     A WebDriver BiDi error code, an ActError, or one of ours.
   * @param {string} message
   */
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function profileRoots() {
  const home = homedir();
  switch (process.platform) {
    case "darwin":
      return [join(home, "Library/Application Support/Firefox/Profiles")];
    case "win32":
      return [
        join(
          process.env.APPDATA ?? join(home, "AppData/Roaming"),
          "Mozilla/Firefox/Profiles"
        ),
      ];
    default:
      return [
        join(home, ".mozilla/firefox"),
        join(home, ".config/mozilla/firefox"),
        join(home, "snap/firefox/common/.mozilla/firefox"),
      ];
  }
}

async function readServerFile(profileDir) {
  const path = join(profileDir, SERVER_FILE);
  try {
    const [text, info] = await Promise.all([
      readFile(path, "utf8"),
      stat(path),
    ]);
    const { ws_host, ws_port } = JSON.parse(text);
    return { url: `ws://${ws_host}:${ws_port}/session`, mtime: info.mtimeMs };
  } catch {
    return null;
  }
}

/**
 * WebDriver BiDi URLs to try, best first. Firefox writes WebDriverBiDiServer.json
 * into the profile while the Remote Agent listens and removes it on stop, so a
 * file left behind by a crash is skipped when nothing answers.
 *
 * @returns {Promise<string[]>}
 */
export async function discoverEndpoints() {
  if (process.env.FIREFOX_BIDI_URL) {
    return [process.env.FIREFOX_BIDI_URL];
  }
  const profiles = [];
  if (process.env.FIREFOX_PROFILE) {
    profiles.push(process.env.FIREFOX_PROFILE);
  }
  for (const root of profileRoots()) {
    try {
      for (const entry of await readdir(root, { withFileTypes: true })) {
        if (entry.isDirectory()) {
          profiles.push(join(root, entry.name));
        }
      }
    } catch {}
  }
  const found = (await Promise.all(profiles.map(readServerFile)))
    .filter(Boolean)
    .sort((a, b) => b.mtime - a.mtime)
    .map(f => f.url);
  return [...new Set([...found, DEFAULT_URL])];
}

function openSocket(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    ws.once("open", () => resolve(ws));
    ws.once("error", reject);
  });
}

/**
 * One WebDriver BiDi session over one WebSocket, opened on first use and
 * reopened on the next call after the socket drops.
 */
export class BidiClient {
  #discover;
  #ws = null;
  #connecting = null;
  #nextId = 1;
  #pending = new Map();
  #sessionURL = null;

  /**
   * @param {() => Promise<string[]>} [discover]
   */
  constructor(discover = discoverEndpoints) {
    this.#discover = discover;
  }

  async #connect() {
    // Firefox keeps a BiDi session after its socket drops and allows only one,
    // so rejoin it rather than asking for a new one.
    if (this.#sessionURL) {
      try {
        const ws = await openSocket(this.#sessionURL);
        this.#attach(ws);
        this.#ws = ws;
        return;
      } catch {
        this.#sessionURL = null;
      }
    }
    const urls = await this.#discover();
    for (const url of urls) {
      let ws;
      try {
        ws = await openSocket(url);
      } catch {
        continue;
      }
      this.#attach(ws);
      try {
        // session.new waits for the user to answer Firefox's connection prompt.
        const { sessionId } = await this.#request(ws, "session.new", {
          capabilities: {},
        });
        this.#sessionURL = `${url}/${sessionId}`;
      } catch (e) {
        ws.close();
        throw e;
      }
      this.#ws = ws;
      return;
    }
    throw new PortalError(
      "firefox-not-listening",
      `nothing answered at ${urls.join(", ")}. Ask the user to open Firefox, ` +
        "set remote.experimental.dynamicstart.enabled to true in about:config, " +
        "then click Turn on in the Remote control toolbar panel"
    );
  }

  #attach(ws) {
    ws.on("message", data => {
      let msg;
      try {
        msg = JSON.parse(data.toString());
      } catch {
        return;
      }
      const pending = this.#pending.get(msg.id);
      if (!pending) {
        return;
      }
      this.#pending.delete(msg.id);
      if (msg.type === "error") {
        pending.reject(new PortalError(msg.error, msg.message ?? ""));
      } else {
        pending.resolve(msg.result);
      }
    });
    ws.on("close", () => {
      if (this.#ws === ws) {
        this.#ws = null;
      }
      for (const { reject } of this.#pending.values()) {
        reject(
          new PortalError("connection-lost", "Firefox closed the connection")
        );
      }
      this.#pending.clear();
    });
    ws.on("error", () => {});
  }

  #request(ws, method, params) {
    const id = this.#nextId++;
    return new Promise((resolve, reject) => {
      this.#pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }), err => {
        if (err && this.#pending.delete(id)) {
          reject(new PortalError("connection-lost", err.message));
        }
      });
    });
  }

  async #ensureConnected() {
    if (this.#ws?.readyState === WebSocket.OPEN) {
      return;
    }
    this.#connecting ??= this.#connect().finally(() => {
      this.#connecting = null;
    });
    await this.#connecting;
  }

  /**
   * @param {string} method
   * @param {object} params
   * @returns {Promise<any>}
   */
  async send(method, params) {
    await this.#ensureConnected();
    return this.#request(this.#ws, method, params);
  }

  /**
   * Ends the BiDi session so the next client isn't refused by Firefox's
   * one-session limit.
   */
  async close() {
    const ws = this.#ws;
    if (ws?.readyState === WebSocket.OPEN) {
      await Promise.race([
        this.#request(ws, "session.end", {}).catch(() => {}),
        new Promise(resolve => setTimeout(resolve, 1000)),
      ]);
    }
    this.#sessionURL = null;
    ws?.close();
  }
}
