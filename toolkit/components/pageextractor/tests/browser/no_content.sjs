/* Any copyright is dedicated to the Public Domain.
   https://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

// A navigation answered with 204 No Content leaves the current document in
// place.
function handleRequest(request, response) {
  response.setStatusLine(request.httpVersion, "204", "No Content");
}
