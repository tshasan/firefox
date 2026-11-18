/* Any copyright is dedicated to the Public Domain.
   https://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

const BinaryInputStream = Components.Constructor(
  "@mozilla.org/binaryinputstream;1",
  "nsIBinaryInputStream",
  "setInputStream"
);

// A POST records its body and echoes it; a GET returns the last body recorded.
function handleRequest(request, response) {
  if (request.method == "GET") {
    response.setHeader("Content-Type", "text/plain", false);
    response.write(getState("pageportal-form"));
    return;
  }
  const stream = new BinaryInputStream(request.bodyInputStream);
  const body = stream.readBytes(stream.available());
  setState("pageportal-form", body);
  response.setHeader("Content-Type", "text/html; charset=utf-8", false);
  response.write(
    `<!DOCTYPE html><title>Submitted</title><p>Received ${body}</p>`
  );
}
