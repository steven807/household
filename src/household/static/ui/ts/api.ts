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
        detail?: string;
      };
      const err = new Error(errBody.detail || `HTTP ${res.status}`) as ApiError;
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
