/** Leaf HTTP API client helper (no circular UI imports). */

import type { ApiError } from "./types";

let unauthorizedHandler: (() => void) | null = null;

export function setUnauthorizedHandler(fn: (() => void) | null): void {
  unauthorizedHandler = fn;
}

export function isConnectivityError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as ApiError;
  if (e.isNetworkError) return true;
  const status = e.status;
  return status === 502 || status === 503 || status === 504 || status === 0;
}

function formatErrorDetail(detail: unknown): string {
  if (typeof detail === "string") return detail;
  if (Array.isArray(detail)) {
    const parts = detail
      .map((item) => {
        if (typeof item === "string") return item;
        if (item && typeof item === "object") {
          const obj = item as { loc?: unknown; msg?: unknown };
          const loc = Array.isArray(obj.loc)
            ? obj.loc.filter((seg) => seg !== "body").join(".")
            : "";
          const msg = typeof obj.msg === "string" ? obj.msg : "";
          if (loc && msg) return `${loc}: ${msg}`;
          if (msg) return msg;
        }
        return JSON.stringify(item);
      })
      .filter(Boolean);
    return parts.join("; ");
  }
  if (detail && typeof detail === "object") {
    const obj = detail as { message?: unknown; error?: unknown };
    if (typeof obj.message === "string") return obj.message;
    if (typeof obj.error === "string") return obj.error;
    return JSON.stringify(detail);
  }
  return "";
}

export async function api<T = Record<string, unknown>>(
  path: string,
  opts: RequestInit = {},
  timeoutMs?: number
): Promise<T> {
  const method = String(opts.method || "GET").toUpperCase();
  const effectiveTimeout = timeoutMs ?? (method === "GET" ? 2500 : 10000);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), effectiveTimeout);
  try {
    const res = await fetch(path, {
      headers: { "Content-Type": "application/json" },
      signal: controller.signal,
      ...opts,
    });
    if (!res.ok) {
      const errBody = (await res.json().catch(() => ({ detail: res.statusText }))) as {
        detail?: unknown;
      };
      const err = new Error(formatErrorDetail(errBody.detail) || `HTTP ${res.status}`) as ApiError;
      err.status = res.status;
      if (res.status === 401 && !path.startsWith("/api/auth/") && unauthorizedHandler) {
        unauthorizedHandler();
      }
      throw err;
    }
    return (await res.json()) as T;
  } catch (rawErr) {
    const err = rawErr as Error;
    if (err.name === "AbortError" || err instanceof TypeError) {
      const netErr = new Error("Backend unreachable") as ApiError;
      netErr.isNetworkError = true;
      throw netErr;
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

export async function apiText(
  path: string,
  opts: RequestInit = {},
  timeoutMs = 8000
): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(path, {
      signal: controller.signal,
      ...opts,
    });
    if (!res.ok) {
      const errBody = (await res.json().catch(() => ({ detail: res.statusText }))) as {
        detail?: unknown;
      };
      const err = new Error(formatErrorDetail(errBody.detail) || `HTTP ${res.status}`) as ApiError;
      err.status = res.status;
      if (res.status === 401 && !path.startsWith("/api/auth/") && unauthorizedHandler) {
        unauthorizedHandler();
      }
      throw err;
    }
    return await res.text();
  } catch (rawErr) {
    const err = rawErr as Error;
    if (err.name === "AbortError" || err instanceof TypeError) {
      const netErr = new Error("Backend unreachable") as ApiError;
      netErr.isNetworkError = true;
      throw netErr;
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}
