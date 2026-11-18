/* Any copyright is dedicated to the Public Domain.
   https://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

// Holds its answer until a "?release" request, then answers "?no-content"
// with 204 No Content, "?page" with a page, or "?download" with an attachment.
function handleRequest(request, response) {
  if (request.queryString === "release") {
    getObjectState("page-extractor-held-load", held =>
      held?.wrappedJSObject.release()
    );
    response.setStatusLine(request.httpVersion, "200", "OK");
    return;
  }
  const answers = {
    "no-content": () =>
      response.setStatusLine(request.httpVersion, "204", "No Content"),
    page: () => {
      response.setHeader("Content-Type", "text/html; charset=utf-8", false);
      response.write(
        "<!DOCTYPE html><p>The held page replaced the one that started it.</p>"
      );
    },
    download: () => {
      response.setHeader(
        "Content-Disposition",
        'attachment; filename="held.txt"',
        false
      );
      response.setHeader("Content-Type", "text/plain", false);
      response.write("A download.");
    },
  };
  response.processAsync();
  const held = {
    release: () => {
      answers[request.queryString]();
      response.finish();
    },
    QueryInterface: ChromeUtils.generateQI([]),
  };
  held.wrappedJSObject = held;
  setObjectState("page-extractor-held-load", held);
}
