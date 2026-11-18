/* Any copyright is dedicated to the Public Domain.
   https://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

// Echoes the Cookie header it received, and sets a cookie when asked to.
function handleRequest(request, response) {
  if (request.queryString == "set") {
    response.setHeader(
      "Set-Cookie",
      "smartwindow=from-user; Path=/; SameSite=Lax",
      false
    );
  }
  const cookie = request.hasHeader("Cookie")
    ? request.getHeader("Cookie")
    : "none";
  response.setHeader("Content-Type", "text/html; charset=utf-8", false);
  response.write(
    `<!DOCTYPE html><title>Cookies</title><p>Cookie: ${cookie}</p>`
  );
}
