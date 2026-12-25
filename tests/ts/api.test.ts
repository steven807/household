import assert from "node:assert/strict";
import { describe, it, mock } from "node:test";

import { api, isConnectivityError, setUnauthorizedHandler } from "../../src/household/static/ui/ts/api.ts";

describe("api.ts helpers", () => {
  it("detects connectivity errors from network flag and gateway statuses", () => {
    assert.equal(isConnectivityError({ isNetworkError: true }), true);
    assert.equal(isConnectivityError({ status: 0 }), true);
    assert.equal(isConnectivityError({ status: 502 }), true);
    assert.equal(isConnectivityError({ status: 503 }), true);
    assert.equal(isConnectivityError({ status: 504 }), true);
    assert.equal(isConnectivityError({ status: 400 }), false);
    assert.equal(isConnectivityError({ status: 404 }), false);
    assert.equal(isConnectivityError({ status: 409 }), false);
    assert.equal(isConnectivityError(null), false);
    assert.equal(isConnectivityError("boom"), false);
  });

  it("wraps TypeError fetch failures as isNetworkError", async () => {
    const origFetch = globalThis.fetch;
    globalThis.fetch = mock.fn(async () => {
      throw new TypeError("Failed to fetch");
    }) as unknown as typeof fetch;
    try {
      await assert.rejects(
        () => api("/api/tasks"),
        (err: unknown) => {
          const e = err as { isNetworkError?: boolean; message?: string };
          return e.isNetworkError === true && e.message === "Backend unreachable";
        }
      );
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it("invokes unauthorizedHandler on 401 outside /api/auth/*", async () => {
    let calls = 0;
    setUnauthorizedHandler(() => {
      calls += 1;
    });
    const origFetch = globalThis.fetch;
    globalThis.fetch = mock.fn(async () =>
      new Response(JSON.stringify({ detail: "Authentication required" }), {
        status: 401,
        headers: { "Content-Type": "application/json" },
      })
    ) as unknown as typeof fetch;
    try {
      await assert.rejects(() => api("/api/tasks"));
      assert.equal(calls, 1);

      await assert.rejects(() => api("/api/auth/login", { method: "POST" }));
      assert.equal(calls, 1, "auth routes must not trigger session-expired handler");
    } finally {
      globalThis.fetch = origFetch;
      setUnauthorizedHandler(null);
    }
  });

  it("formats FastAPI validation error arrays instead of [object Object]", async () => {
    const origFetch = globalThis.fetch;
    globalThis.fetch = mock.fn(async () =>
      new Response(
        JSON.stringify({
          detail: [
            {
              type: "extra_forbidden",
              loc: ["body", "clear_place"],
              msg: "Extra inputs are not permitted",
            },
          ],
        }),
        {
          status: 422,
          headers: { "Content-Type": "application/json" },
        }
      )
    ) as unknown as typeof fetch;
    try {
      await assert.rejects(
        () => api("/api/projects", { method: "POST", body: "{}" }),
        (err: unknown) => {
          const e = err as { status?: number; message?: string };
          return (
            e.status === 422 &&
            e.message === "clear_place: Extra inputs are not permitted"
          );
        }
      );
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it("formats structured object detail payloads instead of [object Object]", async () => {
    const origFetch = globalThis.fetch;
    globalThis.fetch = mock.fn(async () =>
      new Response(JSON.stringify({ detail: { message: "Conflict detected" } }), {
        status: 409,
        headers: { "Content-Type": "application/json" },
      })
    ) as unknown as typeof fetch;
    try {
      await assert.rejects(
        () => api("/api/tasks/t-1", { method: "PATCH", body: "{}" }),
        (err: unknown) => {
          const e = err as { status?: number; message?: string };
          return e.status === 409 && e.message === "Conflict detected";
        }
      );
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it("returns parsed JSON on 2xx response", async () => {
    const origFetch = globalThis.fetch;
    globalThis.fetch = mock.fn(async () =>
      new Response(JSON.stringify({ status: "ok" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })
    ) as unknown as typeof fetch;
    try {
      const res = await api<{ status: string }>("/api/health");
      assert.deepEqual(res, { status: "ok" });
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});
