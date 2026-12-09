import { useEffect, useMemo, useRef, useState } from "react";
import { useComposer, useRpc } from "@cloudroom-dev/plugin-sdk/app";
import { cn } from "@/lib/utils";
import type { t3InboxRpcContract } from "../server";
import type { CompatComposerHandle } from "./draft-store";
import { SparklesIcon } from "./lucide-icons";
import {
  matchDollarSkillTrigger,
  rankAndFilterSkills,
  type SkillSummary,
} from "./shared";

// Client-side 60s skills cache keyed by projectId so `$` opens in <1ms.
const clientSkillsCache = new Map<string, { skills: SkillSummary[]; fetchedAt: number }>();
const CLIENT_SKILLS_TTL_MS = 60_000;

/**
 * T3-style `$` Skills-only autocomplete popup rendered right above any Cloudroom composer.
 * Type `$` (e.g. `$addy`, `$perf`) in any thread or new-thread composer to search and
 * attach skills with keyboard navigation (↑/↓/Enter/Tab/Esc) or click.
 */
export function DollarSkillPopup() {
  const composer = useComposer() as CompatComposerHandle;
  const rpc = useRpc<typeof t3InboxRpcContract>();

  const text = composer.text ?? "";
  const projectId = composer.scope.kind === "new-thread" ? composer.scope.projectId : null;
  const trigger = useMemo(() => matchDollarSkillTrigger(text), [text]);

  const [dismissedToken, setDismissedToken] = useState<string | null>(null);
  const [skills, setSkills] = useState<SkillSummary[]>(() => {
    const cached = clientSkillsCache.get(projectId ?? "__global__");
    return cached?.skills ?? [];
  });
  const [loading, setLoading] = useState(false);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);

  const currentToken = trigger ? `${trigger.start}:${trigger.query}` : null;
  const isOpen = trigger !== null && currentToken !== dismissedToken;

  // Reset dismissal whenever the trigger vanishes or moves to a new `$` position.
  useEffect(() => {
    if (!trigger && dismissedToken !== null) {
      setDismissedToken(null);
    }
  }, [trigger, dismissedToken]);

  // Lazily fetch & cache skills when `$` opens.
  useEffect(() => {
    if (!isOpen) return;
    const cacheKey = projectId ?? "__global__";
    const cached = clientSkillsCache.get(cacheKey);
    if (cached && Date.now() - cached.fetchedAt < CLIENT_SKILLS_TTL_MS) {
      setSkills(cached.skills);
      return;
    }
    let cancelled = false;
    setLoading(true);
    void rpc
      .call("listSkills", { projectId })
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
  }, [isOpen, projectId, rpc]);

  const filtered = useMemo(
    () => (isOpen && trigger ? rankAndFilterSkills(skills, trigger.query) : []),
    [isOpen, skills, trigger],
  );

  useEffect(() => {
    setSelectedIndex(0);
  }, [trigger?.query, isOpen]);

  // Keep highlighted option scrolled into view.
  useEffect(() => {
    if (!isOpen || !listRef.current) return;
    const activeEl = listRef.current.querySelector<HTMLElement>(`[data-skill-idx="${selectedIndex}"]`);
    activeEl?.scrollIntoView({ block: "nearest" });
  }, [isOpen, selectedIndex]);

  const applySkillRef = useRef<(skill: SkillSummary) => void>(() => {});
  applySkillRef.current = (skill: SkillSummary) => {
    if (!trigger) return;
    const before = text.slice(0, trigger.start);
    const insertion = `/${skill.name}`;
    const nextText = `${before}${insertion} `;

    try {
      if (typeof composer.replace === "function") {
        const existingMentions = (composer.draft?.mentions ?? []).filter(
          (m) => m.to <= trigger.start,
        );
        composer.replace({
          text: nextText,
          mentions: [
            ...existingMentions,
            {
              from: trigger.start,
              to: trigger.start + insertion.length,
              label: insertion,
              kind: "command",
              trigger: "/",
              name: skill.name,
              source: "skill",
              origin: skill.origin === "project" ? "project" : "user",
              argumentHint: null,
            },
          ],
        });
      } else if (typeof composer.setText === "function") {
        composer.setText(nextText);
      }
      composer.focus?.();
    } catch {
      // Ignore if composer unmounted.
    }
  };

  // Capture ArrowUp/ArrowDown/Enter/Tab/Escape before the composer handles Enter-to-send.
  useEffect(() => {
    if (!isOpen) return undefined;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "ArrowDown") {
        if (filtered.length === 0) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        setSelectedIndex((idx) => (idx + 1) % filtered.length);
      } else if (event.key === "ArrowUp") {
        if (filtered.length === 0) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        setSelectedIndex((idx) => (idx - 1 + filtered.length) % filtered.length);
      } else if ((event.key === "Enter" || event.key === "Tab") && !event.shiftKey) {
        const chosen = filtered[selectedIndex];
        if (!chosen) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        applySkillRef.current(chosen);
      } else if (event.key === "Escape") {
        event.preventDefault();
        event.stopImmediatePropagation();
        setDismissedToken(currentToken);
      }
    };

    window.addEventListener("keydown", handleKeyDown, { capture: true });
    return () => {
      window.removeEventListener("keydown", handleKeyDown, { capture: true });
    };
  }, [isOpen, filtered, selectedIndex, currentToken]);

  if (!isOpen || !trigger) return null;

  return (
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
            : `${filtered.length} skill${filtered.length === 1 ? "" : "s"} · ↑↓ · ↵ · esc`}
        </span>
      </div>

      <div ref={listRef} className="max-h-60 overflow-y-auto p-1">
        {filtered.length === 0 ? (
          <div className="px-3 py-4 text-center text-xs text-muted-foreground">
            {loading ? "Loading skills…" : `No skills matching “${trigger.query}”`}
          </div>
        ) : (
          filtered.map((skill, idx) => {
            const active = idx === selectedIndex;
            return (
              <button
                key={skill.name}
                type="button"
                role="option"
                aria-selected={active}
                data-skill-idx={idx}
                onMouseEnter={() => setSelectedIndex(idx)}
                onMouseDown={(e) => {
                  // Prevent stealing focus from the composer editor.
                  e.preventDefault();
                }}
                onClick={() => applySkillRef.current(skill)}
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
                      ${skill.name}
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
  );
}
