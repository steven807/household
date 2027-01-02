/** Share / Export modal for copying a single List or Project as Google Docs-ready HTML or Markdown. */

import { apiText } from "./api";
import { maybeById, maybeInputEl, maybeTextareaEl } from "./dom";
import { renderMarkdown } from "./format";
import { app, toast } from "./state";

let currentProjectId: string | null = null;
let currentProjectTitle = "";
let currentMarkdown = "";

function slugifyFilename(title: string): string {
  const slug = String(title || "list")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug || "list";
}

function markdownToDocsHtml(markdown: string): string {
  // Replace Markdown task-list brackets with Unicode checkboxes so they paste
  // cleanly into Google Docs, Apple Notes, Notion, and email clients.
  const prepped = String(markdown || "")
    .replace(/^(\s*[-*]\s+)\[ \]\s+/gm, "$1☐ ")
    .replace(/^(\s*[-*]\s+)\[[xX]\]\s+/gm, "$1☑ ")
    .replace(/^(\s*\d+\.\s+)\[ \]\s+/gm, "$1☐ ")
    .replace(/^(\s*\d+\.\s+)\[[xX]\]\s+/gm, "$1☑ ");
  return `<div>${renderMarkdown(prepped)}</div>`;
}

async function copyTextFallback(text: string): Promise<boolean> {
  if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to execCommand fallback below.
    }
  }
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.setAttribute("readonly", "");
  ta.style.position = "fixed";
  ta.style.opacity = "0";
  document.body.appendChild(ta);
  ta.select();
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch {
    ok = false;
  }
  document.body.removeChild(ta);
  return ok;
}

export async function refreshExportModal(): Promise<void> {
  if (!currentProjectId) return;
  const preview = maybeTextareaEl("export-preview");
  const statusEl = maybeById("export-status");
  const includeCompleted = Boolean(maybeInputEl("export-include-completed")?.checked);
  if (statusEl) statusEl.textContent = "Loading…";
  if (preview) preview.value = "";
  try {
    const url = `/api/projects/${encodeURIComponent(currentProjectId)}/export?clean=true&include_completed=${includeCompleted ? "true" : "false"}`;
    const md = await apiText(url, { headers: { Accept: "text/markdown" } }, 8000);
    currentMarkdown = md;
    if (preview) preview.value = currentMarkdown;
    if (statusEl) statusEl.textContent = "";
  } catch (err) {
    currentMarkdown = "";
    const msg = err instanceof Error ? err.message : "Could not load export.";
    if (statusEl) statusEl.textContent = msg;
  }
}

export function openExportModal(projectId: string): void {
  const modal = maybeById("export-modal");
  if (!modal || !projectId) return;
  const proj = (app.stateCache.projects || []).find((p) => p.id === projectId);
  currentProjectId = projectId;
  currentProjectTitle = proj?.title || "Export";
  const isList = proj?.status === "list";

  const heading = maybeById("export-title");
  if (heading) heading.textContent = `Share ${isList ? "List" : "Project"}`;
  const sub = maybeById("export-subtitle");
  if (sub) sub.textContent = currentProjectTitle;

  const chk = maybeInputEl("export-include-completed");
  if (chk) chk.checked = false;

  modal.classList.add("open");
  void refreshExportModal();
}

export function closeExportModal(): void {
  const modal = maybeById("export-modal");
  if (modal) modal.classList.remove("open");
  currentProjectId = null;
  currentMarkdown = "";
}

export async function copyExportForGoogleDocs(): Promise<void> {
  if (!currentMarkdown) {
    toast("Nothing to copy yet");
    return;
  }
  const html = markdownToDocsHtml(currentMarkdown);
  if (
    navigator.clipboard &&
    typeof navigator.clipboard.write === "function" &&
    typeof ClipboardItem !== "undefined"
  ) {
    try {
      const item = new ClipboardItem({
        "text/html": new Blob([html], { type: "text/html" }),
        "text/plain": new Blob([currentMarkdown], { type: "text/plain" }),
      });
      await navigator.clipboard.write([item]);
      toast("Copied formatted — paste into Google Docs");
      return;
    } catch {
      // Fall back to plain Markdown copy below.
    }
  }
  const ok = await copyTextFallback(currentMarkdown);
  toast(ok ? "Copied Markdown (use Paste from Markdown in Docs)" : "Copy failed");
}

export async function copyExportMarkdown(): Promise<void> {
  if (!currentMarkdown) {
    toast("Nothing to copy yet");
    return;
  }
  const ok = await copyTextFallback(currentMarkdown);
  toast(ok ? "Copied Markdown" : "Copy failed");
}

export function downloadExportMarkdown(): void {
  if (!currentMarkdown) {
    toast("Nothing to download yet");
    return;
  }
  const filename = `${slugifyFilename(currentProjectTitle)}.md`;
  const blob = new Blob([currentMarkdown], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  toast(`Downloaded ${filename}`);
}
