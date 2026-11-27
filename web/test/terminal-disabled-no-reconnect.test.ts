/*
 * A Windows host (and the config/env kill switch) answers /terminal/pty's
 * WebSocket upgrade with a 403 before any socket exists — server/src/index.ts,
 * server/src/terminal.ts TERMINAL_DISABLED_REASON. A browser WebSocket reads
 * that as a plain dropped connection, so a session that never checked kept
 * opening one and retrying it for two minutes behind the grey "not available
 * on Windows yet" overlay that had already said why.
 *
 * `classifyTerminalProbe` is what tells that refusal apart from every other
 * one a plain GET to the same route can get back (an enabled host's 426, a
 * 401, a CSRF block) — see probeTerminalDisabled in src/lib/api.ts.
 * `maySessionConnect` is the gate every first-connect and every reconnect
 * reads once that probe has answered "disabled" — see TerminalPanel.tsx.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { classifyTerminalProbe, probeTerminalDisabled } from "../src/lib/api.ts";
import { maySessionConnect, __setTerminalKnownDisabledForTest } from "../src/components/TerminalPanel.tsx";

describe("classifyTerminalProbe", () => {
  test("the server's exact disabled body", () => {
    expect(classifyTerminalProbe(403, JSON.stringify({ error: "terminal is disabled" }))).toBe("disabled");
  });

  test("an enabled host's answer to a non-upgrade GET", () => {
    expect(classifyTerminalProbe(426, "upgrade failed")).toBe("enabled-or-unknown");
  });

  test("a wrong or rotated token", () => {
    expect(classifyTerminalProbe(401, JSON.stringify({ ok: false, error: "unauthorized" }))).toBe("enabled-or-unknown");
  });

  test("a 403 for a different reason is not read as disabled", () => {
    expect(classifyTerminalProbe(403, JSON.stringify({ ok: false, error: "cross-origin write blocked" }))).toBe("enabled-or-unknown");
  });

  test("a body that is not JSON does not throw", () => {
    expect(classifyTerminalProbe(403, "not json")).toBe("enabled-or-unknown");
  });
});

describe("probeTerminalDisabled", () => {
  const realFetch = globalThis.fetch;
  afterEach(() => { globalThis.fetch = realFetch; });

  test("a connection that never reached the server reads as offline, not disabled", async () => {
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (!url.endsWith("/terminal/pty")) return realFetch(input as RequestInfo, init);
      throw Object.assign(new TypeError("Failed to fetch"), { cause: { code: "ECONNREFUSED" } });
    }) as typeof fetch;
    expect(await probeTerminalDisabled()).toBe("offline");
  });
});

// `bun test` shares one process across every file in the suite, so the gate
// a prior test set must not leak into the next — see AGENTS.md.
describe("maySessionConnect", () => {
  afterEach(() => { __setTerminalKnownDisabledForTest(false); });

  test("nobody has probed yet: the first attempt goes through", () => {
    expect(maySessionConnect()).toBe(true);
  });

  test("once a probe has read the server's disabled answer, nothing may open a socket", () => {
    __setTerminalKnownDisabledForTest(true);
    expect(maySessionConnect()).toBe(false);
    // Every caller that could restart the loop — Enter, run-in-shell, the
    // Reconnect button, a scheduled retry — asks this same gate before
    // opening or scheduling anything, so a false answer here is the whole
    // guarantee that none of them can restart it.
  });
});
