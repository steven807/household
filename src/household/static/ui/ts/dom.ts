/** Concise, strict-null-safe DOM element accessors. */

export function byId<T extends HTMLElement = HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) {
    throw new Error(`Missing required DOM element #${id}`);
  }
  return el as T;
}

export function maybeById<T extends HTMLElement = HTMLElement>(id: string): T | null {
  return document.getElementById(id) as T | null;
}

export function inputEl(id: string): HTMLInputElement {
  return byId<HTMLInputElement>(id);
}

export function maybeInputEl(id: string): HTMLInputElement | null {
  return maybeById<HTMLInputElement>(id);
}

export function selectEl(id: string): HTMLSelectElement {
  return byId<HTMLSelectElement>(id);
}

export function maybeSelectEl(id: string): HTMLSelectElement | null {
  return maybeById<HTMLSelectElement>(id);
}

export function textareaEl(id: string): HTMLTextAreaElement {
  return byId<HTMLTextAreaElement>(id);
}

export function maybeTextareaEl(id: string): HTMLTextAreaElement | null {
  return maybeById<HTMLTextAreaElement>(id);
}

export function buttonEl(id: string): HTMLButtonElement {
  return byId<HTMLButtonElement>(id);
}

export function maybeButtonEl(id: string): HTMLButtonElement | null {
  return maybeById<HTMLButtonElement>(id);
}
