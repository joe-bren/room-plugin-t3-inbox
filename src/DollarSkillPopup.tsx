import { useEffect, useMemo, useRef, useState } from "react";
import { useComposer, useRpc, useSettings } from "@cloudroom-dev/plugin-sdk/app";
import { cn } from "@/lib/utils";
import type { t3InboxRpcContract } from "../server";
import type { CompatComposerHandle } from "./draft-store";
import { SparklesIcon } from "./lucide-icons";
import { rankAndFilterSkills, type DollarTriggerMatch, type SkillSummary } from "./shared";
import { syncT3ComposerSettings } from "./t3-composer-enhancer";
import {
  applyDollarSkillReplacement,
  matchDollarSkillTriggerAtOffset,
  stepSkillSelectionIndex,
} from "./t3-composer-markdown";

// Client-side 60s skills cache keyed by projectId+threadId so `$` opens in <1ms.
const clientSkillsCache = new Map<string, { skills: SkillSummary[]; fetchedAt: number }>();
const CLIENT_SKILLS_TTL_MS = 60_000;

function findOwningComposerEditor(
  bannerAnchor: HTMLElement | null,
  composerKey?: string | null,
): HTMLElement | null {
  if (typeof document !== "undefined" && composerKey) {
    const forms = document.querySelectorAll<HTMLElement>("[data-promptbox][data-composer-key]");
    for (let i = 0; i < forms.length; i += 1) {
      const form = forms.item(i);
      if (form && form.getAttribute("data-composer-key") === composerKey) {
        const editor = form.querySelector<HTMLElement>(".ProseMirror[data-cloudroom-composer]");
        if (editor) return editor;
      }
    }
  }
  if (!bannerAnchor) return null;
  let el: HTMLElement | null = bannerAnchor.parentElement;
  for (let depth = 0; depth < 10 && el; depth += 1) {
    const editor = el.querySelector<HTMLElement>(".ProseMirror[data-cloudroom-composer]");
    if (editor) return editor;
    el = el.parentElement;
  }
  return null;
}

/**
 * Resolve the active `$query` trigger at the live caret inside `editorEl` (falling back
 * to end-of-text when caret is at the end). Maps the live DOM caret back to exact UTF-16
 * offsets in Cloudroom's serialized Markdown `composer.text`.
 */
function resolveCaretDollarTrigger(
  text: string,
  editorEl: HTMLElement | null,
): DollarTriggerMatch | null {
  if (!text) return null;

  if (typeof window === "undefined" || !editorEl) {
    return matchDollarSkillTriggerAtOffset(text, text.length);
  }

  const sel = window.getSelection();
  if (!sel || !sel.isCollapsed || sel.rangeCount === 0 || !sel.anchorNode) {
    return null;
  }
  if (!editorEl.contains(sel.anchorNode)) {
    // Another composer (e.g. a sibling split pane) holds focus — do not open here.
    return null;
  }

  // Fast path: caret at the very end of the editor.
  try {
    const afterRange = document.createRange();
    afterRange.setStart(sel.anchorNode, sel.anchorOffset);
    afterRange.setEnd(editorEl, editorEl.childNodes.length);
    if (afterRange.toString().replace(/\u200B/g, "").length === 0) {
      return matchDollarSkillTriggerAtOffset(text, text.length);
    }
  } catch {
    // Fall through to block-relative lookup.
  }

  // General path: caret anywhere in a multiline Markdown document (middle of paragraph,
  // inside headings, bullet/numbered lists, or blockquotes).
  try {
    const startEl =
      sel.anchorNode.nodeType === Node.ELEMENT_NODE
        ? (sel.anchorNode as HTMLElement)
        : sel.anchorNode.parentElement;
    const blockEl = startEl?.closest<HTMLElement>("p, h1, h2, h3, h4, h5, h6, li");
    if (!blockEl || !editorEl.contains(blockEl)) {
      return matchDollarSkillTriggerAtOffset(text, text.length);
    }

    const beforeInBlock = document.createRange();
    beforeInBlock.setStart(blockEl, 0);
    beforeInBlock.setEnd(sel.anchorNode, sel.anchorOffset);
    const blockPrefix = beforeInBlock.toString().replace(/\u200B/g, "");

    const localMatch = /(?:^|[\s\n(\[{])\$([a-zA-Z0-9_.:-]*)$/.exec(blockPrefix);
    if (!localMatch) return null;
    const query = localMatch[1] ?? "";
    if (query.length > 0 && /^\d+$/.test(query)) return null;

    // Count how many times `$query` (as a trigger token) appeared in the DOM before the caret
    // so we pick the exact corresponding occurrence in serialized `text`.
    const beforeEntireDoc = document.createRange();
    beforeEntireDoc.setStart(editorEl, 0);
    beforeEntireDoc.setEnd(sel.anchorNode, sel.anchorOffset);
    const fullPrefix = beforeEntireDoc.toString().replace(/\u200B/g, "");
    const token = `$${query}`;

    let occurrenceIndex = 0;
    let searchPos = 0;
    while (true) {
      const idx = fullPrefix.indexOf(token, searchPos);
      if (idx === -1) break;
      const prevChar = idx > 0 ? fullPrefix[idx - 1] ?? "" : "";
      if (idx === 0 || /[\s\n(\[{]/.test(prevChar)) {
        occurrenceIndex += 1;
      }
      searchPos = idx + 1;
    }

    // Find the matching occurrence in `composer.text`.
    let seen = 0;
    let textSearch = 0;
    let matchedOffset = -1;
    while (true) {
      const idx = text.indexOf(token, textSearch);
      if (idx === -1) break;
      const prevChar = idx > 0 ? text[idx - 1] ?? "" : "";
      if (idx === 0 || /[\s\n(\[{]/.test(prevChar)) {
        seen += 1;
        if (seen === occurrenceIndex) {
          matchedOffset = idx + token.length;
          break;
        }
      }
      textSearch = idx + 1;
    }

    if (matchedOffset >= 0) {
      return matchDollarSkillTriggerAtOffset(text, matchedOffset);
    }
  } catch {
    // Fallback to end-of-text matcher if DOM range fails.
  }

  return matchDollarSkillTriggerAtOffset(text, text.length);
}

/**
 * T3-style `$` Skills-only autocomplete popup rendered right above any Cloudroom composer.
 * Type `$` (e.g. `$addy`, `$perf`) anywhere in a thread or new-thread prompt to search and
 * attach any installed skill with keyboard navigation (↑/↓/Enter/Tab/Esc) or click.
 */
export function DollarSkillPopup() {
  const composer = useComposer() as CompatComposerHandle;
  const rpc = useRpc<typeof t3InboxRpcContract>();
  const { values: settingsValues } = useSettings();

  const markdownComposerEnabled = settingsValues?.t3MarkdownComposer !== false;
  const strictTriggersEnabled = settingsValues?.t3StrictTriggers !== false;

  // Keep the content script synchronized with live plugin settings.
  useEffect(() => {
    syncT3ComposerSettings({
      markdownComposer: markdownComposerEnabled,
      strictTriggers: strictTriggersEnabled,
    });
  }, [markdownComposerEnabled, strictTriggersEnabled]);

  const anchorRef = useRef<HTMLDivElement>(null);
  const [selectionTick, setSelectionTick] = useState(0);
  const composerKey = typeof composer.key === "string" ? composer.key : null;
  const isOpenRef = useRef(false);

  // Re-evaluate caret position when moving the cursor inside the composer (or leaving it while open).
  useEffect(() => {
    if (typeof document === "undefined") return undefined;
    const onSelectionChange = () => {
      const editorEl = findOwningComposerEditor(anchorRef.current, composerKey);
      if (!editorEl) return;
      const active = document.activeElement;
      const inEditor = active === editorEl || (active !== null && editorEl.contains(active));
      const inPopup = active !== null && anchorRef.current !== null && anchorRef.current.contains(active);
      if (inEditor || (isOpenRef.current && !inPopup)) {
        setSelectionTick((n) => (n + 1) % 1_000_000);
      }
    };
    document.addEventListener("selectionchange", onSelectionChange);
    return () => {
      document.removeEventListener("selectionchange", onSelectionChange);
    };
  }, [composerKey]);

  const text = composer.text ?? "";
  const projectId =
    composer.scope.kind === "new-thread"
      ? composer.scope.projectId
      : composer.scope.kind === "side-chat"
        ? composer.scope.projectId
        : null;
  const threadId =
    composer.scope.kind === "thread" || composer.scope.kind === "queued-message"
      ? composer.scope.threadId
      : composer.scope.kind === "side-chat"
        ? composer.scope.parentThreadId
        : null;
  const cacheKey = `${projectId ?? "__global__"}:${threadId ?? ""}`;

  const trigger = useMemo(() => {
    void selectionTick;
    return resolveCaretDollarTrigger(
      text,
      findOwningComposerEditor(anchorRef.current, composerKey),
    );
  }, [text, selectionTick, composerKey]);

  const [dismissedToken, setDismissedToken] = useState<string | null>(null);
  const [skills, setSkills] = useState<SkillSummary[]>(() => {
    const cached = clientSkillsCache.get(cacheKey);
    return cached?.skills ?? [];
  });
  const [loading, setLoading] = useState(false);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const lastPointerRef = useRef<{ x: number; y: number } | null>(null);
  const appliedOnMouseDownRef = useRef(false);

  const currentToken = trigger ? `${trigger.start}:${trigger.query}` : null;
  const isOpen = trigger !== null && currentToken !== dismissedToken;
  isOpenRef.current = isOpen;

  // Reset dismissal whenever the trigger vanishes or moves to a new `$` position.
  useEffect(() => {
    if (!trigger && dismissedToken !== null) {
      setDismissedToken(null);
    }
  }, [trigger, dismissedToken]);

  // Lazily fetch & cache ALL skills (project + user + cloudroom + builtin) when `$` opens.
  useEffect(() => {
    if (!isOpen) return;
    const cached = clientSkillsCache.get(cacheKey);
    if (cached && Date.now() - cached.fetchedAt < CLIENT_SKILLS_TTL_MS) {
      setSkills(cached.skills);
      return;
    }
    let cancelled = false;
    setLoading(true);
    void rpc
      .call("listSkills", { projectId, threadId })
      .then((res) => {
        if (cancelled) return;
        clientSkillsCache.set(cacheKey, { skills: res.skills, fetchedAt: Date.now() });
        setSkills(res.skills);
      })
      .catch(() => {
        // Ignore transient fetch errors.
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [isOpen, cacheKey, projectId, threadId, rpc]);

  const filtered = useMemo(
    () => (isOpen && trigger ? rankAndFilterSkills(skills, trigger.query) : []),
    [isOpen, skills, trigger],
  );

  const activeIndex = filtered.length === 0 ? 0 : Math.min(selectedIndex, filtered.length - 1);

  useEffect(() => {
    setSelectedIndex(0);
  }, [trigger?.query, isOpen]);

  // Keep highlighted option scrolled into view.
  useEffect(() => {
    if (!isOpen || !listRef.current) return;
    const activeEl = listRef.current.querySelector<HTMLElement>(`[data-skill-idx="${activeIndex}"]`);
    activeEl?.scrollIntoView({ block: "nearest" });
  }, [isOpen, activeIndex]);

  const filteredRef = useRef(filtered);
  filteredRef.current = filtered;
  const activeIndexRef = useRef(activeIndex);
  activeIndexRef.current = activeIndex;
  const currentTokenRef = useRef(currentToken);
  currentTokenRef.current = currentToken;
  const composerKeyRef = useRef(composerKey);
  composerKeyRef.current = composerKey;

  const applySkillRef = useRef<(skill: SkillSummary) => void>(() => {});
  applySkillRef.current = (skill: SkillSummary) => {
    if (!trigger) return;
    const replaced = applyDollarSkillReplacement({
      text,
      mentions: composer.draft?.mentions ?? [],
      trigger,
      skill,
    });

    try {
      if (typeof composer.replace === "function") {
        composer.replace({
          text: replaced.text,
          mentions: replaced.mentions,
        });
      } else if (typeof composer.setText === "function") {
        composer.setText(replaced.text);
      }
      composer.focus?.();
      requestAnimationFrame(() => {
        const editorEl = findOwningComposerEditor(anchorRef.current, composerKeyRef.current);
        if (editorEl && document.activeElement !== editorEl && !editorEl.contains(document.activeElement)) {
          editorEl.focus();
        }
      });
    } catch (error) {
      console.error("[t3-inbox] Failed to apply selected skill:", error);
    }
  };

  // Capture ArrowUp/ArrowDown/Enter/Tab/Escape before Cloudroom's composer or Tab focus navigation runs.
  useEffect(() => {
    if (!isOpen) return undefined;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.metaKey || event.ctrlKey || event.altKey) {
        return;
      }

      const editorEl = findOwningComposerEditor(anchorRef.current, composerKeyRef.current);
      if (
        event.target instanceof HTMLElement &&
        editorEl &&
        !editorEl.contains(event.target) &&
        !anchorRef.current?.contains(event.target) &&
        (event.target.isContentEditable ||
          event.target.tagName === "INPUT" ||
          event.target.tagName === "TEXTAREA" ||
          event.target.tagName === "SELECT")
      ) {
        return;
      }

      const list = filteredRef.current;
      if (event.key === "ArrowDown" && !event.shiftKey) {
        if (list.length === 0) return;
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        setSelectedIndex((idx) => stepSkillSelectionIndex(idx, list.length, 1));
      } else if (event.key === "ArrowUp" && !event.shiftKey) {
        if (list.length === 0) return;
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        setSelectedIndex((idx) => stepSkillSelectionIndex(idx, list.length, -1));
      } else if ((event.key === "Tab" || event.key === "Enter") && !event.shiftKey) {
        const chosen = list[activeIndexRef.current];
        if (!chosen) return;
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        applySkillRef.current(chosen);
      } else if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        setDismissedToken(currentTokenRef.current);
      }
    };

    window.addEventListener("keydown", handleKeyDown, { capture: true });
    return () => {
      window.removeEventListener("keydown", handleKeyDown, { capture: true });
    };
  }, [isOpen]);

  return (
    <div ref={anchorRef}>
      {isOpen && trigger ? (
        <div
          role="listbox"
          aria-label="Attach skill"
          className="mb-1.5 overflow-hidden rounded-xl border border-border bg-popover text-popover-foreground shadow-lg"
        >
          <div className="flex items-center justify-between border-b border-border/70 px-3 py-1.5 text-[11px] text-muted-foreground">
            <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
              <SparklesIcon className="size-3 text-amber-500" />
              <span>Skills</span>
              {trigger.query ? (
                <span className="font-mono text-muted-foreground">${trigger.query}</span>
              ) : null}
            </span>
            <span className="tabular-nums opacity-75">
              {loading && filtered.length === 0
                ? "Loading…"
                : `${filtered.length} skill${filtered.length === 1 ? "" : "s"} · ↑↓ · tab / ↵ · esc`}
            </span>
          </div>

          <div ref={listRef} className="max-h-60 overflow-y-auto p-1">
            {filtered.length === 0 ? (
              <div className="px-3 py-4 text-center text-xs text-muted-foreground">
                {loading
                  ? "Searching workspace skills…"
                  : `No skills matching “${trigger.query}”. Try / to browse commands.`}
              </div>
            ) : (
              filtered.map((skill, idx) => {
                const active = idx === activeIndex;
                return (
                  <button
                    key={skill.name}
                    type="button"
                    role="option"
                    aria-selected={active}
                    data-skill-idx={idx}
                    onMouseMove={(e) => {
                      const prev = lastPointerRef.current;
                      if (prev && prev.x === e.clientX && prev.y === e.clientY) return;
                      lastPointerRef.current = { x: e.clientX, y: e.clientY };
                      if (activeIndexRef.current !== idx) {
                        setSelectedIndex(idx);
                      }
                    }}
                    onMouseDown={(e) => {
                      if (e.button !== 0 || e.metaKey || e.ctrlKey || e.altKey) return;
                      // Prevent stealing focus from the composer and apply immediately (matching Cloudroom's MentionMenu).
                      e.preventDefault();
                      e.stopPropagation();
                      appliedOnMouseDownRef.current = true;
                      applySkillRef.current(skill);
                    }}
                    onClick={(e) => {
                      if (appliedOnMouseDownRef.current) {
                        appliedOnMouseDownRef.current = false;
                        return;
                      }
                      e.preventDefault();
                      e.stopPropagation();
                      applySkillRef.current(skill);
                    }}
                    className={cn(
                      "flex w-full cursor-pointer items-start justify-between gap-3 rounded-lg px-2.5 py-1.5 text-left transition-colors outline-none",
                      active
                        ? "bg-accent text-accent-foreground"
                        : "text-popover-foreground hover:bg-accent hover:text-accent-foreground",
                    )}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate font-mono text-xs font-medium">
                          /{skill.name.replace(/^[/\$]+/, "")}
                        </span>
                      </div>
                      {skill.description ? (
                        <p
                          className={cn(
                            "mt-0.5 truncate text-[11px]",
                            active ? "text-accent-foreground/80" : "text-muted-foreground",
                          )}
                        >
                          {skill.description}
                        </p>
                      ) : null}
                    </div>
                    <span
                      className={cn(
                        "mt-0.5 shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium capitalize",
                        active
                          ? "bg-background/25 text-accent-foreground"
                          : "bg-muted text-muted-foreground",
                      )}
                    >
                      {skill.origin}
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}
