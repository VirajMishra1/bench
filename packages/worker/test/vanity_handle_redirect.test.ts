import assert from "node:assert/strict";
import test from "node:test";
import { vanityHandleRedirect } from "../src/lib";

// Regression: five routes across this app registered the vanity "@login"
// form using Hono's ":param" glued directly onto a literal prefix character
// ("/@:login", "/badge/@:login/:slug", "/embed/@:login/:slug",
// "/og/@:login/:slug") — that syntax never matches any request in Hono,
// confirmed by testing an unrelated prefix character too ("/x:login" never
// matches "/xFoo" either). Every one of these vanity URLs — including the
// one dashboard.html's own settings copy advertises to users — silently
// fell through to the SPA fallback instead of redirecting, in every
// environment, since they were written. See vanityHandleRedirect()'s doc
// comment for the full story, including why Hono's regex param-constraint
// syntax looked like a fix but wasn't.

test("bare vanity handle redirects to /u/login", () => {
  assert.equal(vanityHandleRedirect("/@VirajMishra1"), "/u/VirajMishra1");
});

test("bare vanity handle with slug redirects to /u/login/slug", () => {
  assert.equal(vanityHandleRedirect("/@VirajMishra1/research-agent"), "/u/VirajMishra1/research-agent");
});

test("the percent-encoded form Cloudflare's edge delivers also redirects correctly", () => {
  assert.equal(vanityHandleRedirect("/%40VirajMishra1"), "/u/VirajMishra1");
  assert.equal(vanityHandleRedirect("/%40VirajMishra1/research-agent"), "/u/VirajMishra1/research-agent");
});

test("prefixed vanity forms (badge/embed/og) preserve their prefix", () => {
  assert.equal(vanityHandleRedirect("/badge/@VirajMishra1/research-agent"), "/badge/VirajMishra1/research-agent");
  assert.equal(vanityHandleRedirect("/embed/@VirajMishra1/research-agent"), "/embed/VirajMishra1/research-agent");
  assert.equal(vanityHandleRedirect("/og/@VirajMishra1/research-agent"), "/og/VirajMishra1/research-agent");
});

test("prefixed vanity forms also handle the percent-encoded form", () => {
  assert.equal(vanityHandleRedirect("/badge/%40VirajMishra1/research-agent"), "/badge/VirajMishra1/research-agent");
});

test("non-vanity paths return null and are left alone", () => {
  assert.equal(vanityHandleRedirect("/u/VirajMishra1"), null);
  assert.equal(vanityHandleRedirect("/badge/VirajMishra1/research-agent"), null);
  assert.equal(vanityHandleRedirect("/leaderboard"), null);
  assert.equal(vanityHandleRedirect("/"), null);
});

test("a bare @ or %40 with nothing after it is not treated as a valid vanity path", () => {
  assert.equal(vanityHandleRedirect("/@"), null);
  assert.equal(vanityHandleRedirect("/%40"), null);
});
