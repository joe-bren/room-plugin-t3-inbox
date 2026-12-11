// Trusted Cloudroom content script that brings T3 Code's rich Markdown composer experience
// and strict trigger separation (@ files, $ skills only, / commands only) to every chat box.
import {
  filterOutSkillCommandsPayload,
  isProjectCommandsApiUrl,
  isStandaloneHorizontalRuleLine,
} from "./t3-composer-markdown";

const RICH_TEXT_STORAGE_KEY = "room.promptbox.rich-text-editing";
const ATTR_MARKDOWN = "data-t3-markdown-composer";
const ATTR_STRICT_TRIGGERS = "data-t3-strict-triggers";

interface EnhancerSettingsState {
  markdownComposer: boolean;
  strictTriggers: boolean;
}

let currentSettings: EnhancerSettingsState = {
  markdownComposer: true,
  strictTriggers: true,
};
let isMounted = false;
let hasAutoEnabledRichText = false;

function enableCloudroomRichTextOnce() {
  if (typeof window === "undefined" || hasAutoEnabledRichText) return;
  hasAutoEnabledRichText = true;
  try {
    const prev = window.localStorage.getItem(RICH_TEXT_STORAGE_KEY);
    if (prev === "true") return;
    window.localStorage.setItem(RICH_TEXT_STORAGE_KEY, "true");
    // Notify Cloudroom's Jotai storage atom (`room.promptbox.rich-text-editing`) immediately
    // so open composers switch into TipTap rich-text Markdown mode without a page reload.
    window.dispatchEvent(
      new StorageEvent("storage", {
        key: RICH_TEXT_STORAGE_KEY,
        oldValue: prev,
        newValue: "true",
        storageArea: window.localStorage,
      }),
    );
  } catch {
    // Ignore storage/security errors in restricted environments.
  }
}

function applyDocumentAttributes() {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  if (!isMounted) {
    root.removeAttribute(ATTR_MARKDOWN);
    root.removeAttribute(ATTR_STRICT_TRIGGERS);
    return;
  }
  if (currentSettings.markdownComposer) {
    root.setAttribute(ATTR_MARKDOWN, "true");
    enableCloudroomRichTextOnce();
  } else {
    root.removeAttribute(ATTR_MARKDOWN);
  }
  if (currentSettings.strictTriggers) {
    root.setAttribute(ATTR_STRICT_TRIGGERS, "true");
  } else {
    root.removeAttribute(ATTR_STRICT_TRIGGERS);
  }
}

/**
 * Push live plugin settings from React (`useSettings`) into the mounted content script.
 */
export function syncT3ComposerSettings(next: Partial<EnhancerSettingsState>) {
  const prevMarkdown = currentSettings.markdownComposer;
  currentSettings = {
    markdownComposer: next.markdownComposer ?? currentSettings.markdownComposer,
    strictTriggers: next.strictTriggers ?? currentSettings.strictTriggers,
  };
  if (!prevMarkdown && currentSettings.markdownComposer) {
    // User explicitly re-enabled T3 Markdown composer in settings; re-enable Cloudroom rich text.
    hasAutoEnabledRichText = false;
  }
  applyDocumentAttributes();
}

function getRequestUrl(input: RequestInfo | URL): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.toString();
  if (typeof Request !== "undefined" && input instanceof Request) return input.url;
  return "";
}

function isCaretAtEndOfStandaloneHrParagraph(editorEl: HTMLElement): boolean {
  const sel = window.getSelection();
  if (!sel || !sel.isCollapsed || sel.rangeCount === 0) return false;
  const anchorNode = sel.anchorNode;
  if (!anchorNode || !editorEl.contains(anchorNode)) return false;

  const startEl =
    anchorNode.nodeType === Node.ELEMENT_NODE
      ? (anchorNode as HTMLElement)
      : anchorNode.parentElement;
  const paragraph = startEl?.closest("p");
  if (!paragraph || paragraph.parentElement !== editorEl) return false;

  const text = (paragraph.textContent ?? "").replace(/\u200B/g, "");
  if (!isStandaloneHorizontalRuleLine(text)) return false;

  // Verify caret is at (or after) the end of the `---` / `***` / `___` text.
  try {
    const rangeToEnd = document.createRange();
    rangeToEnd.setStart(sel.anchorNode!, sel.anchorOffset);
    rangeToEnd.setEnd(paragraph, paragraph.childNodes.length);
    return rangeToEnd.toString().replace(/\u200B/g, "").trim().length === 0;
  } catch {
    return false;
  }
}

/**
 * Mount the T3 Composer Enhancer content script.
 * Returns a disposer that cleanly restores `window.fetch`, listeners, and HTML attributes.
 */
export function mountT3ComposerEnhancer({ signal }: { signal: AbortSignal }): () => void {
  isMounted = true;
  applyDocumentAttributes();

  // 1. Intercept Cloudroom's `/api/v1/projects/:id/commands` response when `strictTriggers` is on
  //    so `/` shows ONLY commands and `$` owns 100% of skills (matching T3 Code).
  const originalFetch = typeof window !== "undefined" ? window.fetch.bind(window) : null;
  const previousFetch = typeof window !== "undefined" ? window.fetch : null;
  let wrappedFetch: typeof window.fetch | null = null;

  if (typeof window !== "undefined" && originalFetch) {
    wrappedFetch = async function t3StrictTriggersFetch(
      input: RequestInfo | URL,
      init?: RequestInit,
    ): Promise<Response> {
      const response = await originalFetch(input, init);
      if (!currentSettings.strictTriggers || !response.ok) {
        return response;
      }
      const url = getRequestUrl(input);
      if (!isProjectCommandsApiUrl(url)) {
        return response;
      }
      try {
        const cloned = response.clone();
        const json: unknown = await cloned.json();
        const filtered = filterOutSkillCommandsPayload(json);
        if (filtered === json) {
          return response;
        }
        const headers = new Headers(response.headers);
        headers.delete("content-length");
        headers.set("content-type", "application/json; charset=utf-8");
        return new Response(JSON.stringify(filtered), {
          status: response.status,
          statusText: response.statusText,
          headers,
        });
      } catch {
        return response;
      }
    };
    window.fetch = wrappedFetch;
  }

  // 2. Make typing `---` / `***` / `___` + Enter or Space immediately break onto a clean
  //    paragraph below the visual horizontal divider line (instead of submitting on Enter).
  let dispatchingSyntheticSplit = false;
  const onKeyDown = (event: KeyboardEvent) => {
    if (
      dispatchingSyntheticSplit ||
      !currentSettings.markdownComposer ||
      event.isComposing ||
      event.metaKey ||
      event.ctrlKey ||
      event.altKey
    ) {
      return;
    }

    const isEnter = event.key === "Enter" && !event.shiftKey;
    const isSpace = event.key === " " && !event.shiftKey;
    if (!isEnter && !isSpace) return;

    const target = event.target;
    if (!(target instanceof HTMLElement)) return;
    const editorEl = target.closest<HTMLElement>(".ProseMirror[data-cloudroom-composer]");
    if (!editorEl || editorEl.getAttribute("aria-readonly") === "true") return;

    if (!isCaretAtEndOfStandaloneHrParagraph(editorEl)) return;

    event.preventDefault();
    event.stopImmediatePropagation();

    // Dispatch Shift+Enter into Cloudroom's TipTap/ProseMirror composer so its native
    // `splitBlock` command creates a clean new paragraph below the `---` divider line.
    dispatchingSyntheticSplit = true;
    try {
      editorEl.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Enter",
          code: "Enter",
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
    } finally {
      dispatchingSyntheticSplit = false;
    }
  };

  if (typeof document !== "undefined") {
    document.addEventListener("keydown", onKeyDown, { capture: true, signal });
  }

  let disposed = false;
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    isMounted = false;
    applyDocumentAttributes();
    if (typeof document !== "undefined") {
      document.removeEventListener("keydown", onKeyDown, { capture: true });
    }
    if (typeof window !== "undefined" && previousFetch && window.fetch === wrappedFetch) {
      window.fetch = previousFetch;
    }
  };

  signal.addEventListener("abort", dispose, { once: true });
  return dispose;
}
