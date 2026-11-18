/* Any copyright is dedicated to the Public Domain.
   https://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

const PASSWORD = "hunter2-secret";

add_task(async function test_snapshot_elements_and_markdown() {
  const { html } = MLTestUtils.serveHTMLInTab({ browser: gBrowser });
  const { tab, url, cleanup } = await html`
    <title>Snapshot test</title>
    <h1>Welcome to the snapshot test</h1>
    <p>Some intro text.</p>
    <a href="/next">Next page</a>
    <a>Anchor without href</a>
    <button>Sign in</button>
    <label for="email">Email address</label>
    <input id="email" type="email" value="me@example.com" />
    <label>Password <input type="password" value="hunter2-secret" /></label>
    <input type="checkbox" aria-label="Remember me" checked />
    <label><input type="radio" name="plan" /> Plan B</label>
    <button disabled>Disabled action</button>
    <select aria-label="Country">
      <option>France</option>
      <option selected>Japan</option>
    </select>
    <textarea placeholder="Comments"></textarea>
    <div role="button" tabindex="0">Custom button</div>
    <div role="presentation">Not interactive</div>
    <span id="label-source">Labelled by span</span>
    <button aria-labelledby="label-source">x</button>
    <input type="submit" value="Send form" />
    <div style="display: none"><button>Hidden by display</button></div>
    <button style="visibility: hidden">Hidden by visibility</button>
    <button hidden>Hidden by attribute</button>
    <input type="hidden" name="csrf" value="token" />
    <div contenteditable="true">Editable note</div>
    <div id="host"><button>Unslotted light button</button></div>
    <script>
      document.getElementById("host").attachShadow({ mode: "open" }).innerHTML =
        "<button>Shadow button</button>";
    </script>
  `;

  const snapshot = await getSnapshotActor(tab).snapshot();
  const nextHref = new URL("/next", url).href;

  is(snapshot.url, url, "The snapshot reports the document URL.");
  is(snapshot.title, "Snapshot test", "The snapshot reports the title.");

  Assert.deepEqual(
    snapshot.elements.map(({ ref: _ref, ...rest }) => rest),
    [
      { role: "link", name: "Next page", href: nextHref },
      { role: "button", name: "Sign in" },
      {
        role: "textbox",
        inputType: "email",
        name: "Email address",
        value: "me@example.com",
      },
      { role: "textbox", inputType: "password", name: "Password" },
      { role: "checkbox", name: "Remember me", checked: true },
      { role: "radio", name: "Plan B", checked: false },
      { role: "button", name: "Disabled action", disabled: true },
      { role: "combobox", name: "Country", value: "Japan" },
      { role: "textbox", name: "Comments" },
      { role: "button", name: "Custom button" },
      { role: "button", name: "Labelled by span" },
      { role: "button", name: "Send form" },
      { role: "textbox", name: "Editable note" },
      { role: "button", name: "Shadow button" },
    ],
    "Visible interactive elements are reported in document order, hidden and unslotted ones are not."
  );

  const passwordField = snapshot.elements[3];
  ok(!("value" in passwordField), "The password field has no value property.");
  ok(
    !JSON.stringify(snapshot).includes(PASSWORD),
    "The password value appears nowhere in the snapshot."
  );

  ok(
    snapshot.text.includes("Welcome to the snapshot test") &&
      snapshot.text.includes("Some intro text."),
    "The text contains the page content."
  );
  ok(
    !snapshot.text.includes("Hidden by display"),
    "The text leaves out hidden content."
  );
  ok(
    !snapshot.elements.some(({ ref }) => snapshot.text.includes(`[${ref}]`)),
    "The text has no inline refs."
  );

  const refs = snapshot.elements.map(({ ref }) => ref);
  const expectedLines = [
    `[${refs[0]}] link "Next page"`,
    `[${refs[1]}] button "Sign in"`,
    `[${refs[2]}] textbox (email) "Email address" = "me@example.com"`,
    `[${refs[3]}] textbox (password) "Password"`,
    `[${refs[4]}] checkbox "Remember me" (checked)`,
    `[${refs[5]}] radio "Plan B"`,
    `[${refs[6]}] button "Disabled action" (disabled)`,
    `[${refs[7]}] combobox "Country" = "Japan"`,
    `[${refs[8]}] textbox "Comments"`,
    `[${refs[9]}] button "Custom button"`,
    `[${refs[10]}] button "Labelled by span"`,
    `[${refs[11]}] button "Send form"`,
    `[${refs[12]}] textbox "Editable note"`,
    `[${refs[13]}] button "Shadow button"`,
  ];
  is(
    snapshot.markdown,
    `${snapshot.text}\n\n${expectedLines.join("\n")}`,
    "The markdown is the text followed by one line per element, without hrefs."
  );

  await cleanup();
});

add_task(async function test_snapshot_names_types_and_secrets() {
  const { html } = MLTestUtils.serveHTMLInTab({ browser: gBrowser });
  const { tab, cleanup } = await html`
    <a href="/vote"
      ><div title="upvote" style="width: 10px; height: 10px"></div
    ></a>
    <button><span aria-label="Close"></span></button>
    <label
      ><input type="radio" name="variant" /><img alt="Blue variant"
    /></label>
    <input type="date" aria-label="Start date" value="2026-01-02" />
    <input type="file" aria-label="Upload" />
    <input
      autocomplete="cc-number"
      aria-label="Card number"
      value="4111111111111111"
    />
    <input autocomplete="one-time-code" aria-label="Code" value="908172" />
    <input
      autocomplete="new-password"
      aria-label="Pick a password"
      value="typed-secret"
    />
    <label>
      Size
      <select>
        <option>Small</option>
        <option selected>Large</option>
      </select>
    </label>
    <input aria-label="Nickname" value="ziggy" />
  `;

  const snapshot = await getSnapshotActor(tab).snapshot();
  const json = JSON.stringify(snapshot);
  for (const secret of ["4111111111111111", "908172", "typed-secret"]) {
    ok(!json.includes(secret), `The secret ${secret} is not in the snapshot.`);
  }

  const refs = snapshot.elements.map(({ ref }) => ref);
  const expectedLines = [
    `[${refs[0]}] link "upvote"`,
    `[${refs[1]}] button "Close"`,
    `[${refs[2]}] radio "Blue variant"`,
    `[${refs[3]}] textbox (date) "Start date" = "2026-01-02"`,
    `[${refs[4]}] button (file) "Upload"`,
    `[${refs[5]}] textbox "Card number"`,
    `[${refs[6]}] textbox "Code"`,
    `[${refs[7]}] textbox "Pick a password"`,
    `[${refs[8]}] combobox "Size" = "Large"`,
    `[${refs[9]}] textbox "Nickname" = "ziggy"`,
  ];
  is(
    snapshot.markdown,
    [snapshot.text, expectedLines.join("\n")].filter(Boolean).join("\n\n"),
    "Descendant names, input types, withheld secrets and label names are reported."
  );

  await cleanup();
});

add_task(async function test_snapshot_caps_elements() {
  const { html } = MLTestUtils.serveHTMLInTab({ browser: gBrowser });
  const { tab, cleanup } = await html`
    <div id="buttons"></div>
    <script>
      for (let i = 0; i < 160; i++) {
        const button = document.createElement("button");
        button.textContent = "B" + i;
        document.getElementById("buttons").append(button);
      }
    </script>
  `;

  const snapshot = await getSnapshotActor(tab).snapshot();
  Assert.deepEqual(
    snapshot.elements.map(({ name }) => name),
    Array.from({ length: 150 }, (_, i) => `B${i}`),
    "By default the first 150 elements are reported."
  );
  ok(
    snapshot.markdown.endsWith(
      `[${snapshot.elements[149].ref}] button "B149"\n… 10 more elements not shown; use find`
    ),
    "The element list ends with the number of elements left out."
  );

  await cleanup();
});

add_task(async function test_snapshot_refs_are_stable() {
  const { html } = MLTestUtils.serveHTMLInTab({ browser: gBrowser });
  const { tab, cleanup } = await html`
    <button>First</button>
    <a href="/second">Second</a>
    <input type="text" aria-label="Third" />
  `;

  const actor = getSnapshotActor(tab);
  const first = await actor.snapshot();
  const firstRefs = first.elements.map(({ ref }) => ref);
  is(new Set(firstRefs).size, 3, "Each element has its own ref.");

  const second = await actor.snapshot();
  Assert.deepEqual(
    second.elements.map(({ ref }) => ref),
    firstRefs,
    "A second snapshot of the same document reports the same refs."
  );

  await SpecialPowers.spawn(tab.linkedBrowser, [], () => {
    const button = content.document.createElement("button");
    button.textContent = "Inserted";
    content.document.body.prepend(button);
  });

  const third = await actor.snapshot();
  Assert.deepEqual(
    third.elements.map(({ name }) => name),
    ["Inserted", "First", "Second", "Third"],
    "The inserted element is reported first."
  );
  ok(
    !firstRefs.includes(third.elements[0].ref),
    "The inserted element gets a ref no other element had."
  );
  Assert.deepEqual(
    third.elements.slice(1).map(({ ref }) => ref),
    firstRefs,
    "Existing elements keep their refs when the document changes around them."
  );

  await cleanup();
});

add_task(async function test_snapshot_max_text_length() {
  const { html } = MLTestUtils.serveHTMLInTab({ browser: gBrowser });
  const { tab, cleanup } = await html`
    <p>Alpha beta gamma. Delta epsilon zeta eta theta.</p>
  `;

  const actor = getSnapshotActor(tab);
  is(
    (await actor.snapshot()).text,
    "Alpha beta gamma. Delta epsilon zeta eta theta.",
    "Without a limit the whole text is reported."
  );
  is(
    (await actor.snapshot({ maxTextLength: 30 })).text,
    "Alpha beta gamma.",
    "The text is cut at the last sentence end within the limit."
  );
  is(
    (await actor.snapshot({ maxTextLength: 12 })).text,
    "Alpha beta",
    "Without a sentence end, the text is cut at the last space."
  );

  await cleanup();
});

/**
 * @param {object} snapshot
 * @param {string[]} lines The element lines, with `$` where each ref goes.
 * @param {string} message
 */
function assertElementLines(snapshot, lines, message) {
  const refs = snapshot.elements.map(({ ref }) => ref);
  is(
    snapshot.markdown,
    [
      snapshot.text,
      lines.map((line, i) => line.replace("$", refs[i])).join("\n"),
    ]
      .filter(Boolean)
      .join("\n\n"),
    message
  );
}

add_task(async function test_snapshot_context_for_shop_list() {
  const { html } = MLTestUtils.serveHTMLInTab({ browser: gBrowser });
  const { tab, cleanup } = await html`
    <ul>
      <li>Blue mug <b>$12</b> <button>Add to cart</button></li>
      <li>Red mug <b>$14</b> <button>Add to cart</button></li>
    </ul>
    <button>Checkout</button>
  `;

  const snapshot = await getSnapshotActor(tab).snapshot();
  Assert.deepEqual(
    snapshot.elements.map(({ ref: _ref, ...rest }) => rest),
    [
      { role: "button", name: "Add to cart", context: "Blue mug" },
      { role: "button", name: "Add to cart", context: "Red mug" },
      { role: "button", name: "Checkout" },
    ],
    "Buttons that share a name carry their product, the unique one carries no context."
  );
  assertElementLines(
    snapshot,
    [
      `[$] button "Add to cart" (Blue mug)`,
      `[$] button "Add to cart" (Red mug)`,
      `[$] button "Checkout"`,
    ],
    "The markdown tells the two Add to cart buttons apart."
  );

  await cleanup();
});

add_task(async function test_snapshot_context_for_table_rows() {
  const { html } = MLTestUtils.serveHTMLInTab({ browser: gBrowser });
  const { tab, cleanup } = await html`
    <table>
      <tr>
        <td>Alice</td>
        <td>alice@example.com</td>
        <td><a href="/edit/1">Edit</a></td>
      </tr>
      <tr>
        <td>Bob</td>
        <td>bob@example.com</td>
        <td><a href="/edit/2">Edit</a></td>
      </tr>
    </table>
  `;

  assertElementLines(
    await getSnapshotActor(tab).snapshot(),
    [`[$] link "Edit" (Alice)`, `[$] link "Edit" (Bob)`],
    "Each Edit link carries the first cell of its row."
  );

  await cleanup();
});

add_task(async function test_snapshot_context_for_hacker_news() {
  const { html } = MLTestUtils.serveHTMLInTab({ browser: gBrowser });
  const story = (id, title, user, comments) => `
    <tr class="athing">
      <td><span class="rank">${id}.</span></td>
      <td>
        <a href="/vote?id=${id}"
          ><div title="upvote" style="width: 10px; height: 10px"></div
        ></a>
      </td>
      <td>
        <span class="titleline"
          ><a href="/story/${id}">${title}</a>
          <span>(<a href="/from?site=github.com">github.com</a>)</span></span
        >
      </td>
    </tr>
    <tr>
      <td colspan="2"></td>
      <td>
        <span>57 points</span> by <a href="/user?id=${user}">${user}</a>
        <a href="/item?id=${id}">6 hours ago</a> |
        <a href="/hide?id=${id}">hide</a> |
        <a href="/item?id=${id}">${comments} comments</a>
      </td>
    </tr>
  `;
  const { tab, cleanup } = await html`
    <table>
      ${story(1, "Unauthenticated remote code execution in Nginx", "alice", 12)}
      ${story(2, "Show HN: A tiny Lisp in 200 lines", "bob", 3)}
    </table>
  `;

  assertElementLines(
    await getSnapshotActor(tab).snapshot(),
    [
      `[$] link "upvote" (Unauthenticated remote code execution in Nginx)`,
      `[$] link "Unauthenticated remote code execution in Nginx"`,
      `[$] link "github.com" (Unauthenticated remote code execution in Nginx)`,
      `[$] link "alice"`,
      `[$] link "6 hours ago" (57 points by alice 12 comments)`,
      `[$] link "hide" (57 points by alice 12 comments)`,
      `[$] link "12 comments"`,
      `[$] link "upvote" (Show HN: A tiny Lisp in 200 lines)`,
      `[$] link "Show HN: A tiny Lisp in 200 lines"`,
      `[$] link "github.com" (Show HN: A tiny Lisp in 200 lines)`,
      `[$] link "bob"`,
      `[$] link "6 hours ago" (57 points by bob 3 comments)`,
      `[$] link "hide" (57 points by bob 3 comments)`,
      `[$] link "3 comments"`,
    ],
    "Repeated links carry their story, unique ones carry nothing."
  );

  await cleanup();
});

add_task(async function test_snapshot_context_walks_up_once() {
  const { html } = MLTestUtils.serveHTMLInTab({ browser: gBrowser });
  const { tab, cleanup } = await html`
    <section aria-label="Wishlist">
      <ul>
        <li>Mug <button>Move</button></li>
      </ul>
    </section>
    <section aria-label="Saved">
      <ul>
        <li>Mug <button>Move</button></li>
      </ul>
    </section>
    <section>
      <h2>Cart</h2>
      <ul>
        <li>Mug <button>Remove</button></li>
        <li>Mug <button>Remove</button></li>
      </ul>
    </section>
  `;

  const snapshot = await getSnapshotActor(tab).snapshot();
  assertElementLines(
    snapshot,
    [
      `[$] button "Move" (Wishlist)`,
      `[$] button "Move" (Saved)`,
      `[$] button "Remove"`,
      `[$] button "Remove"`,
    ],
    "Identical items fall back to their section, and identical sections leave no context."
  );
  ok(
    !snapshot.elements.slice(2).some(element => "context" in element),
    "Duplicates whose containers are identical have no context property."
  );

  await cleanup();
});
