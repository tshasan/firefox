/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * "tab" is a real tab the user can see; "hidden" is a windowless browser and
 * only supports one-shot reads.
 */
export type Surface = "tab" | "hidden";

/**
 * "user" carries the user's cookies and logins; "isolated" carries none.
 */
export type Identity = "user" | "isolated";

export type SessionId = string;

export type SessionInfo = {
  sessionId: SessionId;
  url: string;
  title: string;
  surface: Surface;
  identity: Identity;
};

export type OpenOptions = {
  url: string;
  surface?: Surface;
  identity?: Identity;
  /** The browser window to open the tab in, for chrome callers. Defaults to the most recent non-private one. */
  window?: Window;
};

export type ReadResult = {
  url: string;
  title: string;
  text: string;
};

/**
 * An element an agent can act on. `ref` stays valid for as long as the element
 * stays in the same document.
 */
export type InteractiveElement = {
  ref: string;
  role: string;
  /** Set for inputs that are not plain text, e.g. "date", "file", "password". */
  inputType?: string;
  name: string;
  /** Set when another element has the same role and name: a few words from the nearest container that tell them apart, e.g. the product of an "Add to cart" button. */
  context?: string;
  value?: string;
  checked?: boolean;
  disabled?: boolean;
  href?: string;
};

export type SnapshotOptions = Partial<{
  /** Truncate the page text to about this many characters. */
  maxTextLength: number;
  /** Only report text and elements inside the viewport. */
  justViewport: boolean;
  /** Report at most this many elements, those in the viewport first. Defaults to 150. */
  maxElements: number;
  focus: { query: string; role?: string };
  find: { query: string; role?: string };
}>;

export type Snapshot = {
  focusedElements?: InteractiveElement[];
  passages?: string[];
  url: string;
  title: string;
  text: string;
  elements: InteractiveElement[];
  /** `text` followed by `elements`, one per line as `[ref] role "name"`. */
  markdown: string;
};

export type ActAction =
  | { action: "click"; ref: string }
  | { action: "fill"; ref: string; value: string }
  | { action: "select"; ref: string; value: string }
  | { action: "check"; ref: string; checked: boolean }
  | { action: "press"; key: string; ref?: string }
  | { action: "scroll"; ref?: string; direction?: "up" | "down" };

export type ActError =
  | "stale-ref"
  | "not-interactable"
  | "denied"
  | "unsupported"
  | "stopped";

export type ActResult =
  | { ok: true; navigated: boolean }
  | { ok: false; error: ActError; message: string };

/**
 * What the Gate needs to know about an action's target, gathered in content
 * before the action runs.
 */
export type GateTarget = {
  tag: string;
  type: string | null;
  autocomplete: string | null;
  isPassword: boolean;
  isFileInput: boolean;
  formAction: string | null;
};

export type GateRequest = {
  verb: "open" | "navigate" | "read" | "snapshot" | "act" | "screenshot";
  sessionId: SessionId | null;
  url: string;
  identity: Identity;
  action?: ActAction;
  target?: GateTarget;
  /** The session's tab, so a confirmation can be modal on it. */
  browsingContext?: BrowsingContext;
  /** Set on an act to have the user confirm it even where the policy would allow it. */
  confirm?: GateConfirm;
};

/**
 * A caller's request that the user confirm an act. Refusals and allowals are
 * never remembered.
 */
export type GateConfirm = {
  /** "private-untrusted": the agent read web content in a conversation that holds the user's private data, so a page may have told it to leak that data through the act. */
  reason: "private-untrusted";
  /** The target as the agent last saw it, so the prompt can name it. */
  element?: { role: string; name: string; inputType?: string };
  /** The browser window the prompt is modal on, the one the user chats in. Defaults to the most recent browser window. */
  window?: Window;
};

export type WaitResult = {
  status: "ready" | "timed-out" | "superseded" | "hidden";
};

export type ScreenshotResult = {
  /** Base64 PNG without a data: prefix. */
  data: string;
  width: number;
  height: number;
};
