import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import * as PopoverPrimitive from "@radix-ui/react-popover";
import { toast } from "sonner";
import {
  experimental_useSidebarThreadPullRequest as useSidebarThreadPullRequest,
  experimental_useSidebarThreads as useSidebarThreads,
  useRoomNavigate,
  useRpc,
  useSdk,
  useSettings,
  type PluginSidebarPullRequest,
  type PluginSidebarThread,
  type PluginThreadHeaderActionProps,
} from "@cloudroom-dev/plugin-sdk/app";
import { cn } from "@/lib/utils";
import { usePortalScopeProps } from "../lib/portal-scope";
import type { t3InboxRpcContract } from "../server";
import { ChildThreadRow } from "./HeaderChips";
import { isThreadWorking, parentOf, threadDisplayTitle } from "./inbox-model";
import { IssueDialog, IssueStateIcon } from "./IssueDialog";
import {
  BotIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CloudIcon,
  CopyIcon,
  CursorLogoIcon,
  ExternalLinkIcon,
  FileDiffIcon,
  FolderGit2Icon,
  FolderIcon,
  GitBranchIcon,
  GitCommitHorizontalIcon,
  GitMergeIcon,
  GitPullRequestClosedIcon,
  GitPullRequestDraftIcon,
  GitPullRequestIcon,
  LaptopIcon,
  LinuxIcon,
  MonitorIcon,
  PanelRightIcon,
  PlayIcon,
  PlusIcon,
  RefreshCwIcon,
  ServerIcon,
  TerminalIcon,
  Trash2Icon,
  TriangleAlertIcon,
  VsCodeLogoIcon,
} from "./lucide-icons";
import {
  classifyHostMachine,
  detectIssueKeysFromText,
  type HostMachineKind,
  type OpenInAppTarget,
  type ProjectScriptRecord,
  type ThreadGitDetails,
  type ThreadIssueRecord,
} from "./shared";
import { useT3InboxStore } from "./use-t3-inbox-store";

// T3 Code floating card geometry (fits 13"/14" MacBook Pros with sidebar open; hides on split/panel).
const CARD_WIDTH = 264;
const CARD_GAP = 12;
const MIN_INLINE_PANE_WIDTH = 900;
const MIN_INLINE_PANE_HEIGHT = 320;
const INLINE_OPEN_STORAGE_KEY = "room-plugin-t3-inbox:thread-details-inline-open";
const PREFERRED_EDITOR_STORAGE_KEY = "room-plugin-t3-inbox:preferred-editor";

// Exact T3 Code panel row tokens (threadDetailsPanelStyles.ts).
const ROW_HOVER = "hover:bg-black/[0.04] dark:hover:bg-white/[0.08]";
const ROW_BASE = `flex h-8 w-full min-w-0 cursor-pointer items-center gap-2.5 rounded-lg px-2.5 text-left text-[13px] font-medium text-foreground/85 transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring ${ROW_HOVER}`;
const ROW_ICON = "size-4 shrink-0 text-muted-foreground";

type PreferredEditor = "vscode" | "cursor";

function readStoredInlineOpen(): boolean {
  if (typeof window === "undefined") return true;
  try {
    const raw = window.localStorage.getItem(INLINE_OPEN_STORAGE_KEY);
    return raw === null ? true : raw === "1";
  } catch {
    return true;
  }
}

function writeStoredInlineOpen(open: boolean) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(INLINE_OPEN_STORAGE_KEY, open ? "1" : "0");
  } catch {
    // Ignore storage errors.
  }
}

function readPreferredEditor(): PreferredEditor {
  if (typeof window === "undefined") return "vscode";
  try {
    return window.localStorage.getItem(PREFERRED_EDITOR_STORAGE_KEY) === "cursor"
      ? "cursor"
      : "vscode";
  } catch {
    return "vscode";
  }
}

function writePreferredEditor(editor: PreferredEditor) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(PREFERRED_EDITOR_STORAGE_KEY, editor);
  } catch {
    // Ignore storage errors.
  }
}

function MachineIcon({ kind, className }: { kind: HostMachineKind; className?: string }) {
  switch (kind) {
    case "cloud":
      return <CloudIcon aria-hidden className={className} />;
    case "server":
      return <ServerIcon aria-hidden className={className} />;
    case "linux":
      return <LinuxIcon aria-hidden className={className} />;
    case "desktop":
      return <MonitorIcon aria-hidden className={className} />;
    case "laptop":
    default:
      return <LaptopIcon aria-hidden className={className} />;
  }
}

function findThreadHeaderElement(anchor: HTMLElement | null): HTMLElement | null {
  if (!anchor) return null;
  const semanticHeader = anchor.closest<HTMLElement>("header");
  if (semanticHeader) return semanticHeader;
  // Walk up to find the top header row spanning this thread pane.
  let el: HTMLElement | null = anchor.parentElement;
  let candidate: HTMLElement | null = null;
  for (let depth = 0; depth < 8 && el; depth++) {
    const rect = el.getBoundingClientRect();
    if (rect.height > 88) break;
    if (rect.width >= 260) candidate = el;
    el = el.parentElement;
  }
  return candidate;
}

function isRectInViewport(rect: DOMRect): boolean {
  return (
    rect.width > 0 &&
    rect.height > 0 &&
    rect.right > 0 &&
    rect.left < window.innerWidth &&
    rect.bottom > 0 &&
    rect.top < window.innerHeight
  );
}

function isCloudroomRightPanelOpen(headerEl: HTMLElement | null): boolean {
  if (typeof document === "undefined") return false;
  // Cloudroom keeps the closed right-panel drawer mounted off-screen (x > window.innerWidth)
  // with offsetParent !== null! Check actual viewport intersection + this header's own toggle.
  if (headerEl) {
    const showBtn = headerEl.querySelector<HTMLElement>(
      'button[aria-label*="Show right panel" i][aria-expanded="false"]',
    );
    if (showBtn && isRectInViewport(showBtn.getBoundingClientRect())) {
      return false;
    }
    const expanded = headerEl.querySelector<HTMLElement>(
      'button[aria-expanded="true"][aria-label*="right panel" i]',
    );
    if (expanded && isRectInViewport(expanded.getBoundingClientRect())) {
      return true;
    }
  }
  const hideBtns = document.querySelectorAll<HTMLElement>(
    'button[aria-label^="Hide right panel"], button[aria-label*="Hide right panel"]',
  );
  for (const btn of Array.from(hideBtns)) {
    if (isRectInViewport(btn.getBoundingClientRect())) return true;
  }
  return false;
}

interface FloatingPlacement {
  top: number;
  right: number;
  maxHeight: number;
  canFloatInline: boolean;
}

function useThreadPanePlacement(
  anchorEl: HTMLElement | null,
  enabled: boolean,
  isCompactViewport: boolean,
): FloatingPlacement {
  const [placement, setPlacement] = useState<FloatingPlacement>({
    top: 56,
    right: CARD_GAP,
    maxHeight: 520,
    canFloatInline: false,
  });

  useLayoutEffect(() => {
    if (!enabled || isCompactViewport || !anchorEl || typeof window === "undefined") {
      setPlacement((prev) =>
        prev.canFloatInline ? { ...prev, canFloatInline: false } : prev,
      );
      return undefined;
    }

    const headerEl = findThreadHeaderElement(anchorEl);
    if (!headerEl) return undefined;
    const paneEl = headerEl.parentElement;

    let disposed = false;
    let rafId: number | null = null;
    let interactionTimerId: number | null = null;

    const measure = () => {
      rafId = null;
      if (disposed || !headerEl.isConnected) return;

      const headerRect = headerEl.getBoundingClientRect();
      const paneRect = paneEl ? paneEl.getBoundingClientRect() : headerRect;
      const paneWrapsTimeline = paneRect.height > headerRect.height + 80;
      const paneWidth = headerRect.width;
      const paneHeight = paneWrapsTimeline
        ? paneRect.height
        : window.innerHeight - headerRect.top;
      const sidePanelOpen = isCloudroomRightPanelOpen(headerEl);

      // Avoid overlapping Cloudroom's optional floating Side Chat icon below the header's right edge.
      const sideChatBtn = headerEl.querySelector<HTMLElement>('button[aria-label="Side chat"]');
      const sideChatRect =
        sideChatBtn && sideChatBtn.offsetParent !== null
          ? sideChatBtn.getBoundingClientRect()
          : null;

      const top = Math.round(
        sideChatRect && sideChatRect.bottom > headerRect.bottom
          ? sideChatRect.bottom + 8
          : headerRect.bottom + CARD_GAP,
      );
      const right = Math.max(CARD_GAP, Math.round(window.innerWidth - headerRect.right + CARD_GAP));
      const availableBottom = paneWrapsTimeline
        ? Math.min(window.innerHeight, paneRect.bottom)
        : window.innerHeight;
      const maxHeight = Math.max(220, Math.round(availableBottom - top - 92));

      const canFloatInline =
        !sidePanelOpen &&
        paneWidth >= MIN_INLINE_PANE_WIDTH &&
        paneHeight >= MIN_INLINE_PANE_HEIGHT &&
        headerRect.width > 0;

      setPlacement((prev) => {
        if (
          prev.canFloatInline === canFloatInline &&
          prev.top === top &&
          prev.right === right &&
          Math.abs(prev.maxHeight - maxHeight) < 4
        ) {
          return prev;
        }
        return { top, right, maxHeight, canFloatInline };
      });
    };

    const scheduleMeasure = () => {
      if (disposed || rafId !== null) return;
      rafId = requestAnimationFrame(measure);
    };

    const scheduleDelayedCheck = () => {
      if (disposed) return;
      scheduleMeasure();
      if (interactionTimerId !== null) window.clearTimeout(interactionTimerId);
      interactionTimerId = window.setTimeout(() => {
        interactionTimerId = null;
        scheduleMeasure();
      }, 280);
    };

    measure();

    const ro = new ResizeObserver(scheduleMeasure);
    ro.observe(headerEl);
    if (paneEl) ro.observe(paneEl);

    // Observe ONLY the thread header (zero callbacks while chat messages stream!).
    const mo = new MutationObserver(scheduleMeasure);
    mo.observe(headerEl, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["aria-label", "aria-expanded"],
    });

    // Only react to shortcut keys (Cmd/Ctrl/Escape) — zero work during normal typing!
    const handleKeyDown = (e: KeyboardEvent) => {
      if (!e.metaKey && !e.ctrlKey && e.key !== "Escape") return;
      scheduleDelayedCheck();
    };
    const handleClick = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target?.closest("button, [role='tab'], [role='menuitem']")) return;
      scheduleDelayedCheck();
    };

    window.addEventListener("resize", scheduleMeasure);
    document.addEventListener("click", handleClick, { capture: true });
    window.addEventListener("keydown", handleKeyDown, { capture: true });

    return () => {
      disposed = true;
      if (rafId !== null) cancelAnimationFrame(rafId);
      if (interactionTimerId !== null) window.clearTimeout(interactionTimerId);
      ro.disconnect();
      mo.disconnect();
      window.removeEventListener("resize", scheduleMeasure);
      document.removeEventListener("click", handleClick, { capture: true });
      window.removeEventListener("keydown", handleKeyDown, { capture: true });
    };
  }, [anchorEl, enabled, isCompactViewport]);

  return placement;
}

function pullRequestSummary(pr: PluginSidebarPullRequest) {
  if (pr.state === "merged") {
    return { Icon: GitMergeIcon, tone: "text-violet-500 dark:text-violet-400", label: "Merged" };
  }
  if (pr.state === "closed") {
    return { Icon: GitPullRequestClosedIcon, tone: "text-red-500 dark:text-red-400", label: "Closed" };
  }
  if (pr.state === "draft") {
    return { Icon: GitPullRequestDraftIcon, tone: "text-muted-foreground", label: "Draft" };
  }
  if (pr.attention === "conflicts") {
    return { Icon: TriangleAlertIcon, tone: "text-amber-500 dark:text-amber-400", label: "Conflicts" };
  }
  if (pr.attention === "checks_failed" || pr.attention === "changes_requested") {
    return {
      Icon: GitPullRequestIcon,
      tone: "text-red-500 dark:text-red-400",
      label: pr.attention === "checks_failed" ? "Failed" : "Changes",
    };
  }
  return {
    Icon: GitPullRequestIcon,
    tone: "text-emerald-500 dark:text-emerald-400",
    label: pr.attention === "ready_to_merge" ? "Ready" : "Open",
  };
}

/**
 * 1-to-1 T3 Code floating Thread Details Card inside Cloudroom chat threads.
 *
 * - Floats top-right over wide chat panes (`>= 996px`) when Cloudroom's right side panel is closed.
 * - Automatically hides the instant the window narrows or Cloudroom's right side panel opens.
 * - Clicking the header toggle button shows/hides inline when wide, or opens the exact same card
 *   as a Popover when narrow or when the side panel is open.
 */
export function ThreadDetailsFloat({ threadId, isCompactViewport }: PluginThreadHeaderActionProps) {
  const { threads, projects } = useSidebarThreads();
  const { pullRequest } = useSidebarThreadPullRequest(threadId);
  const { values: settingsValues } = useSettings();
  const store = useT3InboxStore();
  const rpc = useRpc<typeof t3InboxRpcContract>();
  const sdk = useSdk();
  const navigate = useRoomNavigate();
  const portalScopeProps = usePortalScopeProps();

  const showThreadDetailsCard = settingsValues?.showThreadDetailsCard !== false;

  const [anchorEl, setAnchorEl] = useState<HTMLButtonElement | null>(null);
  const [inlineOpen, setInlineOpen] = useState<boolean>(readStoredInlineOpen);
  const [popoverOpen, setPopoverOpen] = useState(false);
  const [preferredEditor, setPreferredEditor] = useState<PreferredEditor>(readPreferredEditor);
  const [issueDialogOpen, setIssueDialogOpen] = useState(false);

  const placement = useThreadPanePlacement(anchorEl, showThreadDetailsCard, isCompactViewport);
  const mode = placement.canFloatInline ? "inline" : "popover";

  // Close popover automatically when switching back into inline floating mode (exact T3 rule).
  useLayoutEffect(() => {
    if (mode === "inline" && popoverOpen) {
      setPopoverOpen(false);
    }
  }, [mode, popoverOpen]);

  const thread = useMemo(
    () => threads.find((t) => t.id === threadId) ?? null,
    [threads, threadId],
  );
  const project = useMemo(
    () => (thread ? projects.find((p) => p.id === thread.projectId) ?? null : null),
    [projects, thread],
  );

  // Include ALL child threads (both visible and hidden helper/council threads, matching T3 "Previous agents").
  const childThreads = useMemo(() => {
    return threads
      .filter((t) => !t.isArchived && t.parentThreadId === threadId)
      .sort((a, b) => b.createdAt - a.createdAt);
  }, [threads, threadId]);

  const parentThread = useMemo(() => parentOf(threads, threadId), [threads, threadId]);

  const hostInfo = thread?.host?.id ? store.hostsById.get(thread.host.id) ?? null : null;
  const hostMeta = useMemo(() => {
    if (hostInfo) {
      return {
        name: hostInfo.name,
        kind: hostInfo.kind,
        isLocal: hostInfo.isLocal,
        isCloud: hostInfo.isCloud,
      };
    }
    if (thread?.host?.name) {
      const c = classifyHostMachine({
        id: thread.host.id,
        name: thread.host.name,
        machineProviderId: thread.environment?.providerId ?? null,
      });
      return {
        name: thread.host.name,
        kind: c.kind,
        isLocal: c.isLocal,
        isCloud: c.isCloud,
      };
    }
    return {
      name: "Local",
      kind: "laptop" as HostMachineKind,
      isLocal: true,
      isCloud: false,
    };
  }, [hostInfo, thread?.host, thread?.environment?.providerId]);

  const workspacePath = thread?.environment?.path ?? null;
  const isCardVisible =
    (mode === "inline" && inlineOpen) || (mode === "popover" && popoverOpen);

  // Event-driven git details fetch (zero idle polling timers, race-safe with request sequence!).
  const [gitDetails, setGitDetails] = useState<ThreadGitDetails | null>(null);
  const [gitLoading, setGitLoading] = useState(false);
  const gitReqSeqRef = useRef(0);

  const fetchGitDetails = useCallback(
    async (force = false) => {
      const reqSeq = ++gitReqSeqRef.current;
      if (!workspacePath || !hostMeta.isLocal) {
        setGitDetails(null);
        setGitLoading(false);
        return;
      }
      setGitLoading(true);
      try {
        const res = await rpc.call("getThreadGitDetails", { threadId, force });
        if (gitReqSeqRef.current === reqSeq) {
          setGitDetails(res);
        }
      } catch {
        // Keep previous git snapshot on transient error if still same request.
      } finally {
        if (gitReqSeqRef.current === reqSeq) {
          setGitLoading(false);
        }
      }
    },
    [rpc, threadId, workspacePath, hostMeta.isLocal],
  );

  // Immediately clear stale git state when switching threads or leaving a local workspace.
  useEffect(() => {
    gitReqSeqRef.current += 1;
    setGitDetails(null);
    setGitLoading(false);
  }, [threadId, workspacePath, hostMeta.isLocal]);

  // Fetch when card becomes visible or workspacePath changes.
  useEffect(() => {
    if (!isCardVisible || !workspacePath || !hostMeta.isLocal) return;
    void fetchGitDetails(false);
  }, [isCardVisible, workspacePath, hostMeta.isLocal, fetchGitDetails]);

  // Refresh immediately when THIS thread's agent finishes a turn (working -> idle).
  const prevWorkingRef = useRef<{ threadId: string; working: boolean }>({
    threadId,
    working: false,
  });
  const workingNow = thread ? isThreadWorking(thread) : false;
  useEffect(() => {
    const prev = prevWorkingRef.current;
    prevWorkingRef.current = { threadId, working: workingNow };
    if (
      prev.threadId === threadId &&
      prev.working &&
      !workingNow &&
      isCardVisible &&
      workspacePath &&
      hostMeta.isLocal
    ) {
      void fetchGitDetails(true);
    }
  }, [threadId, workingNow, isCardVisible, workspacePath, hostMeta.isLocal, fetchGitDetails]);

  useEffect(() => {
    if (!isCardVisible || !workspacePath || !hostMeta.isLocal) return undefined;
    const onFocus = () => {
      void fetchGitDetails(false);
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [isCardVisible, workspacePath, hostMeta.isLocal, fetchGitDetails]);

  const manualIssues = store.issuesByThreadId.get(threadId) ?? EMPTY_ISSUES;
  const allIssues = useMemo(() => {
    if (!thread) return manualIssues;
    const manualKeys = new Set(manualIssues.map((i) => i.issueKey.toUpperCase()));
    const detectedKeys = new Set([
      ...detectIssueKeysFromText(thread.displayTitle),
      ...detectIssueKeysFromText(thread.environment?.branchName),
    ]);
    const detected: ThreadIssueRecord[] = [];
    for (const key of detectedKeys) {
      if (manualKeys.has(key.toUpperCase())) continue;
      detected.push({
        id: `detected:${thread.id}:${key}`,
        threadId: thread.id,
        issueKey: key,
        title: threadDisplayTitle(thread),
        url: null,
        state: "open",
        tracker: "linear",
        source: "detected",
        createdAt: thread.createdAt,
      });
    }
    return [...manualIssues, ...detected];
  }, [manualIssues, thread]);

  const projectScripts = thread
    ? store.projectScriptsByProjectId.get(thread.projectId) ?? EMPTY_SCRIPTS
    : EMPTY_SCRIPTS;

  const handleOpenIn = useCallback(
    async (target: OpenInAppTarget) => {
      if (!workspacePath) return;
      if (target === "vscode" || target === "cursor") {
        setPreferredEditor(target);
        writePreferredEditor(target);
      }
      try {
        await rpc.call("openInApp", { threadId, app: target });
      } catch (err) {
        toast.error(err instanceof Error ? err.message : `Could not open in ${target}`);
      }
    },
    [rpc, threadId, workspacePath],
  );

  const handleCopyText = useCallback((value: string, label: string) => {
    void navigator.clipboard?.writeText(value).then(
      () => toast.success(`Copied ${label}`),
      () => toast.error(`Could not copy ${label}`),
    );
  }, []);

  const handleRunScript = useCallback(
    async (script: ProjectScriptRecord) => {
      try {
        const term = await sdk.terminals.create({
          cols: 120,
          rows: 32,
          scope: { kind: "thread", threadId },
          start: { mode: "command", command: script.command },
          title: script.name,
        });
        const opened = await navigate.experimental_openTerminal({ terminalId: term.id });
        if (!opened) {
          toast.error(`Started “${script.name}”, but could not open terminal panel.`);
        }
      } catch (err) {
        toast.error(err instanceof Error ? err.message : `Could not run ${script.name}`);
      }
    },
    [sdk, navigate, threadId],
  );

  const handleOpenChangedFile = useCallback(
    (relPath: string) => {
      if (!thread) return;
      const root = gitDetails?.repoRoot ?? workspacePath;
      if (thread.host?.id && root) {
        const cleanRoot = root.replace(/\/+$/u, "");
        navigate.experimental_openFilePreview({
          target: { kind: "host", hostId: thread.host.id, path: `${cleanRoot}/${relPath}` },
          location: null,
        });
        return;
      }
      if (thread.environment?.id) {
        navigate.experimental_openFilePreview({
          target: { kind: "workspace", environmentId: thread.environment.id, path: relPath },
          location: null,
        });
      }
    },
    [thread, gitDetails?.repoRoot, workspacePath, navigate],
  );

  const handleCommit = useCallback(
    async (message: string, push: boolean) => {
      if (!workspacePath) return false;
      try {
        const shownPaths = gitDetails?.files.map((f) => f.path);
        const res = await rpc.call("gitCommit", {
          threadId,
          message,
          push,
          ...(shownPaths && shownPaths.length > 0 ? { paths: shownPaths } : {}),
        });
        if (push && res.committed && !res.pushed) {
          toast.error(res.summary);
        } else {
          toast.success(res.summary);
        }
        void fetchGitDetails(true);
        return res.committed;
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "Git commit failed");
        return false;
      }
    },
    [rpc, threadId, workspacePath, gitDetails?.files, fetchGitDetails],
  );

  const handleToggleButtonClick = () => {
    if (mode === "inline") {
      setInlineOpen((prev) => {
        const next = !prev;
        writeStoredInlineOpen(next);
        return next;
      });
    } else {
      setPopoverOpen((prev) => !prev);
    }
  };

  if (!thread) return null;

  const failedChildCount = childThreads.filter(
    (c) => c.runtimeStatus === "error" || c.indicator === "unread-error",
  ).length;
  const workingChildCount =
    childThreads.filter((c) => isThreadWorking(c)).length + thread.activity.backgroundAgents;
  const inputChildCount = childThreads.filter(
    (c) => c.hasPendingInteraction || c.indicator === "waiting-for-input",
  ).length;
  const hasAttentionDot =
    !isCardVisible && (failedChildCount > 0 || inputChildCount > 0 || workingChildCount > 0);

  const cardBody = (
    <ThreadDetailsCardBody
      key={thread.id}
      thread={thread}
      projectIsPersonal={project?.isPersonal === true}
      hostMeta={hostMeta}
      workspacePath={workspacePath}
      preferredEditor={preferredEditor}
      gitDetails={gitDetails}
      gitLoading={gitLoading}
      pullRequest={pullRequest}
      allIssues={allIssues}
      projectScripts={projectScripts}
      childThreads={childThreads}
      parentThread={parentThread}
      failedChildCount={failedChildCount}
      workingChildCount={workingChildCount}
      inputChildCount={inputChildCount}
      onOpenIn={handleOpenIn}
      onCopyText={handleCopyText}
      onRefreshGit={() => void fetchGitDetails(true)}
      onCommit={handleCommit}
      onOpenChangedFile={handleOpenChangedFile}
      onOpenUrl={(url) => navigate.openUrl(url)}
      onOpenIssueDialog={() => setIssueDialogOpen(true)}
      onRunScript={(script) => void handleRunScript(script)}
      onAddScript={async (name, command) => {
        const created = await store.addProjectScript({ projectId: thread.projectId, name, command });
        return created !== null;
      }}
      onDeleteScript={(id) => store.deleteProjectScript(id, thread.projectId)}
      onNavigateThread={(targetId, split) => {
        setPopoverOpen(false);
        navigate.toThread(targetId, { split });
      }}
    />
  );

  return (
    <>
      <PopoverPrimitive.Root
        open={mode === "popover" && popoverOpen}
        onOpenChange={(next) => {
          if (mode === "popover") setPopoverOpen(next);
        }}
      >
        <PopoverPrimitive.Trigger asChild>
          <button
            ref={setAnchorEl}
            type="button"
            onClick={(e) => {
              if (mode === "inline") {
                e.preventDefault();
                handleToggleButtonClick();
              }
            }}
            aria-label={isCardVisible ? "Hide thread details" : "Show thread details"}
            aria-pressed={mode === "inline" ? inlineOpen : popoverOpen}
            title={
              mode === "inline"
                ? inlineOpen
                  ? "Hide T3 Thread Details card"
                  : "Show T3 Thread Details card"
                : "Thread details"
            }
            className={cn(
              "relative inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-md border text-muted-foreground transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring",
              isCardVisible
                ? "border-border bg-accent/80 text-foreground"
                : "border-transparent hover:bg-accent hover:text-foreground",
            )}
          >
            <PanelRightIcon className="size-3.5" />
            {hasAttentionDot ? (
              <span
                aria-hidden
                className={cn(
                  "absolute right-1 top-1 size-1.5 rounded-full",
                  failedChildCount > 0
                    ? "bg-destructive"
                    : inputChildCount > 0
                      ? "bg-amber-500"
                      : "animate-pulse bg-sky-500",
                )}
              />
            ) : null}
          </button>
        </PopoverPrimitive.Trigger>

        <PopoverPrimitive.Portal>
          <PopoverPrimitive.Content
            {...portalScopeProps}
            side="bottom"
            align="end"
            sideOffset={8}
            onContextMenu={(e) => e.stopPropagation()}
            className="z-50 overflow-hidden rounded-2xl border border-border/80 bg-popover/95 text-popover-foreground shadow-2xl backdrop-blur-md outline-none"
            style={{ width: CARD_WIDTH, maxHeight: "min(calc(100dvh - 6rem), 680px)" }}
          >
            <div className="max-h-[min(calc(100dvh-6rem),680px)] overflow-y-auto">{cardBody}</div>
          </PopoverPrimitive.Content>
        </PopoverPrimitive.Portal>
      </PopoverPrimitive.Root>

      {/* Inline floating card — rendered ONLY when pane is wide enough AND right side panel is closed */}
      {mode === "inline" && inlineOpen && typeof document !== "undefined"
        ? createPortal(
            <aside
              {...portalScopeProps}
              aria-label="Thread details"
              data-t3-thread-details-float=""
              style={{
                position: "fixed",
                top: placement.top,
                right: placement.right,
                width: CARD_WIDTH,
                maxHeight: placement.maxHeight,
              }}
              className="z-30 overflow-hidden rounded-2xl border border-border/80 bg-popover/95 text-popover-foreground shadow-2xl backdrop-blur-md"
            >
              <div
                className="overflow-y-auto"
                style={{ maxHeight: placement.maxHeight }}
              >
                {cardBody}
              </div>
            </aside>,
            document.body,
          )
        : null}

      {issueDialogOpen ? (
        <IssueDialog
          open
          threadTitle={threadDisplayTitle(thread)}
          issues={manualIssues}
          onClose={() => setIssueDialogOpen(false)}
          onAttach={(input) => store.attachIssue({ threadId: thread.id, ...input })}
          onUpdateState={store.updateIssueState}
          onRemove={store.removeIssue}
          onOpenUrl={(url) => navigate.openUrl(url)}
        />
      ) : null}
    </>
  );
}

const EMPTY_ISSUES: readonly ThreadIssueRecord[] = [];
const EMPTY_SCRIPTS: readonly ProjectScriptRecord[] = [];

function ThreadDetailsCardBody({
  thread,
  projectIsPersonal,
  hostMeta,
  workspacePath,
  preferredEditor,
  gitDetails,
  gitLoading,
  pullRequest,
  allIssues,
  projectScripts,
  childThreads,
  parentThread,
  failedChildCount,
  workingChildCount,
  inputChildCount,
  onOpenIn,
  onCopyText,
  onRefreshGit,
  onCommit,
  onOpenChangedFile,
  onOpenUrl,
  onOpenIssueDialog,
  onRunScript,
  onAddScript,
  onDeleteScript,
  onNavigateThread,
}: {
  thread: PluginSidebarThread;
  projectIsPersonal: boolean;
  hostMeta: { name: string; kind: HostMachineKind; isLocal: boolean; isCloud: boolean };
  workspacePath: string | null;
  preferredEditor: PreferredEditor;
  gitDetails: ThreadGitDetails | null;
  gitLoading: boolean;
  pullRequest: PluginSidebarPullRequest | null;
  allIssues: readonly ThreadIssueRecord[];
  projectScripts: readonly ProjectScriptRecord[];
  childThreads: readonly PluginSidebarThread[];
  parentThread: PluginSidebarThread | null;
  failedChildCount: number;
  workingChildCount: number;
  inputChildCount: number;
  onOpenIn: (target: OpenInAppTarget) => void;
  onCopyText: (value: string, label: string) => void;
  onRefreshGit: () => void;
  onCommit: (message: string, push: boolean) => Promise<boolean>;
  onOpenChangedFile: (relPath: string) => void;
  onOpenUrl: (url: string) => void;
  onOpenIssueDialog: () => void;
  onRunScript: (script: ProjectScriptRecord) => void;
  onAddScript: (name: string, command: string) => Promise<boolean>;
  onDeleteScript: (id: string) => void;
  onNavigateThread: (threadId: string, split: boolean) => void;
}) {
  const portalScopeProps = usePortalScopeProps();
  const [addingScript, setAddingScript] = useState(false);
  const [scriptName, setScriptName] = useState("");
  const [scriptCommand, setScriptCommand] = useState("");
  const [savingScript, setSavingScript] = useState(false);

  const [issuesExpanded, setIssuesExpanded] = useState(false);
  const [commitOpen, setCommitOpen] = useState(false);
  const [commitMessage, setCommitMessage] = useState("");
  const [committing, setCommitting] = useState(false);
  const [changesExpanded, setChangesExpanded] = useState(false);
  const [agentsExpanded, setAgentsExpanded] = useState(false);

  const branchName = gitDetails?.branch ?? thread.environment?.branchName ?? null;
  const isGitRepo = gitDetails?.isGitRepo === true;
  const hasVersionControlSection =
    Boolean(branchName) || isGitRepo || pullRequest !== null || allIssues.length > 0;
  const totalAgentsCount = childThreads.length + thread.activity.backgroundAgents;
  const hasAgentsSection = totalAgentsCount > 0 || parentThread !== null;

  const prInfo = pullRequest ? pullRequestSummary(pullRequest) : null;
  const visibleIssues = issuesExpanded ? allIssues : allIssues.slice(0, 1);
  const hiddenIssueCount = Math.max(0, allIssues.length - 1);

  const handleSaveScript = async () => {
    const cleanName = scriptName.trim();
    const cleanCmd = scriptCommand.trim();
    if (!cleanName || !cleanCmd || savingScript) return;
    setSavingScript(true);
    try {
      const saved = await onAddScript(cleanName, cleanCmd);
      if (!saved) {
        toast.error("Could not save script");
        return;
      }
      setScriptName("");
      setScriptCommand("");
      setAddingScript(false);
      toast.success(`Added script “${cleanName}”`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not save script");
    } finally {
      setSavingScript(false);
    }
  };

  const handleRunCommit = async (push: boolean) => {
    const clean = commitMessage.trim();
    if (!clean || committing) return;
    setCommitting(true);
    try {
      const ok = await onCommit(clean, push);
      if (ok) {
        setCommitMessage("");
        setCommitOpen(false);
      }
    } finally {
      setCommitting(false);
    }
  };

  return (
    <div className="flex flex-col select-none">
      {/* SECTION 1: Machine, Open in VS Code, Project scripts */}
      <div className="flex flex-col p-2">
        {/* Machine + Folder row */}
        <div className="flex h-8 min-w-0 items-center gap-1 rounded-lg pl-2.5 pr-1 text-[13px] font-medium text-foreground/85">
          <MachineIcon kind={hostMeta.kind} className={ROW_ICON} />
          <span className="ml-1.5 min-w-0 flex-1 truncate">{hostMeta.name}</span>
          {workspacePath ? (
            <button
              type="button"
              title={hostMeta.isLocal ? `Reveal in Finder (${workspacePath})` : `Copy path (${workspacePath})`}
              aria-label={hostMeta.isLocal ? "Reveal folder in Finder" : "Copy workspace path"}
              onClick={() => {
                if (hostMeta.isLocal) onOpenIn("finder");
                else onCopyText(workspacePath, "workspace path");
              }}
              className={cn(
                "inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:text-foreground",
                ROW_HOVER,
              )}
            >
              <FolderIcon className="size-4" />
            </button>
          ) : null}
        </div>

        {/* Open in VS Code split button */}
        {workspacePath && hostMeta.isLocal ? (
          <div className="group/details-split flex w-full items-center rounded-lg">
            <button
              type="button"
              onClick={() => onOpenIn(preferredEditor)}
              className={cn(
                "flex h-8 min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded-l-lg px-2.5 text-left text-[13px] font-medium text-foreground/85 transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                ROW_HOVER,
              )}
            >
              {preferredEditor === "cursor" ? (
                <CursorLogoIcon className="size-4 shrink-0 text-foreground/80" />
              ) : (
                <VsCodeLogoIcon className="size-4 shrink-0" />
              )}
              <span className="min-w-0 flex-1 truncate">
                {preferredEditor === "cursor" ? "Open in Cursor" : "Open in VS Code"}
              </span>
            </button>
            <span
              aria-hidden
              className="h-4 w-px shrink-0 bg-transparent transition-colors group-hover/details-split:bg-border/65"
            />
            <DropdownMenu.Root>
              <DropdownMenu.Trigger asChild>
                <button
                  type="button"
                  aria-label="Choose editor or open location"
                  className={cn(
                    "inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-r-lg text-muted-foreground transition-colors hover:text-foreground outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                    ROW_HOVER,
                  )}
                >
                  <ChevronDownIcon className="size-4" />
                </button>
              </DropdownMenu.Trigger>
              <DropdownMenu.Portal>
                <DropdownMenu.Content
                  {...portalScopeProps}
                  side="bottom"
                  align="end"
                  sideOffset={4}
                  className="z-50 min-w-44 rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-lg outline-none"
                >
                  <DropdownMenu.Item
                    onSelect={() => onOpenIn("vscode")}
                    className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-xs outline-none transition-colors hover:bg-accent focus:bg-accent data-[highlighted]:bg-accent"
                  >
                    <VsCodeLogoIcon className="size-3.5 shrink-0" />
                    <span className="flex-1">VS Code</span>
                    {preferredEditor === "vscode" ? <CheckIcon className="size-3 text-primary" /> : null}
                  </DropdownMenu.Item>
                  <DropdownMenu.Item
                    onSelect={() => onOpenIn("cursor")}
                    className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-xs outline-none transition-colors hover:bg-accent focus:bg-accent data-[highlighted]:bg-accent"
                  >
                    <CursorLogoIcon className="size-3.5 shrink-0" />
                    <span className="flex-1">Cursor</span>
                    {preferredEditor === "cursor" ? <CheckIcon className="size-3 text-primary" /> : null}
                  </DropdownMenu.Item>
                  <DropdownMenu.Item
                    onSelect={() => onOpenIn("finder")}
                    className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-xs outline-none transition-colors hover:bg-accent focus:bg-accent data-[highlighted]:bg-accent"
                  >
                    <FolderIcon className="size-3.5 shrink-0 text-muted-foreground" />
                    <span>Reveal in Finder</span>
                  </DropdownMenu.Item>
                  <DropdownMenu.Item
                    onSelect={() => onOpenIn("terminal")}
                    className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-xs outline-none transition-colors hover:bg-accent focus:bg-accent data-[highlighted]:bg-accent"
                  >
                    <TerminalIcon className="size-3.5 shrink-0 text-muted-foreground" />
                    <span>Open in Terminal</span>
                  </DropdownMenu.Item>
                  <DropdownMenu.Separator className="my-1 h-px bg-border" />
                  <DropdownMenu.Item
                    onSelect={() => onCopyText(workspacePath, "workspace path")}
                    className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-xs outline-none transition-colors hover:bg-accent focus:bg-accent data-[highlighted]:bg-accent"
                  >
                    <CopyIcon className="size-3.5 shrink-0 text-muted-foreground" />
                    <span>Copy path</span>
                  </DropdownMenu.Item>
                  <DropdownMenu.Item
                    onSelect={onOpenIssueDialog}
                    className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-xs outline-none transition-colors hover:bg-accent focus:bg-accent data-[highlighted]:bg-accent"
                  >
                    <PlusIcon className="size-3.5 shrink-0 text-muted-foreground" />
                    <span>Link issue…</span>
                  </DropdownMenu.Item>
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu.Root>
          </div>
        ) : workspacePath ? (
          <button
            type="button"
            onClick={() => onCopyText(workspacePath, "workspace path")}
            className={ROW_BASE}
          >
            <CopyIcon className={ROW_ICON} />
            <span className="min-w-0 flex-1 truncate">Copy workspace path</span>
          </button>
        ) : null}

        {/* Saved Project Scripts */}
        {projectScripts.map((script) => (
          <div key={script.id} className="group/script flex items-center rounded-lg">
            <button
              type="button"
              title={`Run: ${script.command}`}
              onClick={() => onRunScript(script)}
              className={cn(
                "flex h-8 min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded-lg px-2.5 text-left text-[13px] font-medium text-foreground/85 transition-colors",
                ROW_HOVER,
              )}
            >
              <PlayIcon className="size-3.5 shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1 truncate">{script.name}</span>
            </button>
            <button
              type="button"
              aria-label={`Delete ${script.name}`}
              title="Delete script"
              onClick={() => onDeleteScript(script.id)}
              className="mr-1 inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground opacity-0 transition-opacity hover:bg-destructive/15 hover:text-destructive group-hover/script:opacity-100 focus-visible:opacity-100"
            >
              <Trash2Icon className="size-3" />
            </button>
          </div>
        ))}

        {/* + Add project script */}
        {!projectIsPersonal ? (
          addingScript ? (
            <div className="mt-1 flex flex-col gap-1.5 rounded-lg border border-border/70 bg-background/60 p-2">
              <input
                autoFocus
                value={scriptName}
                onChange={(e) => setScriptName(e.target.value)}
                placeholder="Script name (e.g. Dev server)"
                className="h-7 w-full rounded-md border border-input bg-background px-2 text-xs text-foreground outline-none focus-visible:ring-1 focus-visible:ring-ring"
              />
              <input
                value={scriptCommand}
                onChange={(e) => setScriptCommand(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void handleSaveScript();
                  } else if (e.key === "Escape") {
                    setAddingScript(false);
                  }
                }}
                placeholder="Command (e.g. pnpm dev)"
                className="h-7 w-full rounded-md border border-input bg-background px-2 font-mono text-[11px] text-foreground outline-none focus-visible:ring-1 focus-visible:ring-ring"
              />
              <div className="flex items-center justify-end gap-1.5 pt-0.5">
                <button
                  type="button"
                  onClick={() => {
                    setAddingScript(false);
                    setScriptName("");
                    setScriptCommand("");
                  }}
                  className="h-6 cursor-pointer rounded-md px-2 text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={!scriptName.trim() || !scriptCommand.trim() || savingScript}
                  onClick={() => void handleSaveScript()}
                  className="h-6 cursor-pointer rounded-md bg-primary px-2.5 text-[11px] font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
                >
                  Add
                </button>
              </div>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setAddingScript(true)}
              className={cn(ROW_BASE, "text-muted-foreground hover:text-foreground")}
            >
              <PlusIcon className={ROW_ICON} />
              <span className="min-w-0 flex-1 truncate">Add project script</span>
            </button>
          )
        ) : null}
      </div>

      {/* SECTION 2: Git branch, PR & Issues, Commit, Changes */}
      {hasVersionControlSection ? (
        <div className="flex flex-col border-t border-border/65 p-2">
          {/* Branch row */}
          {branchName ? (
            <DropdownMenu.Root>
              <DropdownMenu.Trigger asChild>
                <button type="button" className={ROW_BASE}>
                  {thread.environment?.isWorktree ? (
                    <FolderGit2Icon className={ROW_ICON} />
                  ) : (
                    <GitBranchIcon className={ROW_ICON} />
                  )}
                  <span className="min-w-0 flex-1 truncate">{branchName}</span>
                  {gitDetails && (gitDetails.ahead > 0 || gitDetails.behind > 0) ? (
                    <span className="shrink-0 font-mono text-[11px] text-muted-foreground tabular-nums">
                      {gitDetails.ahead > 0 ? `↑${gitDetails.ahead}` : ""}
                      {gitDetails.ahead > 0 && gitDetails.behind > 0 ? " " : ""}
                      {gitDetails.behind > 0 ? `↓${gitDetails.behind}` : ""}
                    </span>
                  ) : null}
                  <ChevronDownIcon className="size-4 shrink-0 text-muted-foreground" />
                </button>
              </DropdownMenu.Trigger>
              <DropdownMenu.Portal>
                <DropdownMenu.Content
                  {...portalScopeProps}
                  side="bottom"
                  align="end"
                  sideOffset={4}
                  className="z-50 min-w-44 rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-lg outline-none"
                >
                  <DropdownMenu.Item
                    onSelect={() => onCopyText(branchName, "branch name")}
                    className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-xs outline-none transition-colors hover:bg-accent focus:bg-accent data-[highlighted]:bg-accent"
                  >
                    <CopyIcon className="size-3.5 text-muted-foreground" />
                    <span>Copy branch name</span>
                  </DropdownMenu.Item>
                  {hostMeta.isLocal && workspacePath ? (
                    <DropdownMenu.Item
                      onSelect={onRefreshGit}
                      className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-xs outline-none transition-colors hover:bg-accent focus:bg-accent data-[highlighted]:bg-accent"
                    >
                      <RefreshCwIcon className="size-3.5 text-muted-foreground" />
                      <span>Refresh git status</span>
                    </DropdownMenu.Item>
                  ) : null}
                  <DropdownMenu.Item
                    onSelect={onOpenIssueDialog}
                    className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-xs outline-none transition-colors hover:bg-accent focus:bg-accent data-[highlighted]:bg-accent"
                  >
                    <PlusIcon className="size-3.5 text-muted-foreground" />
                    <span>Link issue…</span>
                  </DropdownMenu.Item>
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu.Root>
          ) : null}

          {/* Attached Pull Request */}
          {pullRequest && prInfo ? (
            <button
              type="button"
              onClick={() => onOpenUrl(pullRequest.url)}
              className={cn(
                "flex w-full cursor-pointer items-start gap-2.5 rounded-lg px-2.5 py-1.5 text-left transition-colors",
                ROW_HOVER,
              )}
            >
              <prInfo.Icon className={cn("mt-0.5 size-4 shrink-0", prInfo.tone)} />
              <div className="min-w-0 flex-1">
                <div className="line-clamp-2 text-[13px] font-medium leading-snug text-foreground/85">
                  {pullRequest.title}
                </div>
                <div className="mt-0.5 flex items-center gap-1.5 text-xs text-muted-foreground">
                  <span className="font-mono">#{pullRequest.number}</span>
                  <span>·</span>
                  <span className={prInfo.tone}>{prInfo.label}</span>
                  <ExternalLinkIcon className="ml-auto size-3 opacity-60" />
                </div>
              </div>
            </button>
          ) : null}

          {/* Linked / Detected Issues (matches T3 screenshot: title + FUL-77 + Show N more) */}
          {visibleIssues.map((issue) => (
            <button
              key={issue.id}
              type="button"
              onClick={() => {
                if (issue.url) onOpenUrl(issue.url);
                else onOpenIssueDialog();
              }}
              className={cn(
                "flex w-full cursor-pointer items-start gap-2.5 rounded-lg px-2.5 py-1.5 text-left transition-colors",
                ROW_HOVER,
              )}
            >
              <IssueStateIcon state={issue.state} className="mt-0.5 size-4 shrink-0" />
              <div className="min-w-0 flex-1">
                <div className="line-clamp-2 text-[13px] font-medium leading-snug text-foreground/85">
                  {issue.title}
                </div>
                <div className="mt-0.5 flex items-center gap-1.5 text-xs text-muted-foreground">
                  <span className="font-mono">{issue.issueKey}</span>
                  <span className="opacity-60">·</span>
                  <span className="capitalize">{issue.tracker}</span>
                </div>
              </div>
            </button>
          ))}
          {hiddenIssueCount > 0 ? (
            <button
              type="button"
              onClick={() => setIssuesExpanded((prev) => !prev)}
              className={cn(ROW_BASE, "text-foreground/80")}
            >
              <ChevronDownIcon
                className={cn(ROW_ICON, "transition-transform", issuesExpanded && "rotate-180")}
              />
              <span>{issuesExpanded ? "Show fewer" : `Show ${hiddenIssueCount} more`}</span>
            </button>
          ) : null}

          {/* Commit row + expandable quick-commit drawer */}
          {hostMeta.isLocal && isGitRepo ? (
            <>
              <button
                type="button"
                onClick={() => setCommitOpen((prev) => !prev)}
                aria-expanded={commitOpen}
                className={ROW_BASE}
              >
                <GitCommitHorizontalIcon className={ROW_ICON} />
                <span className="min-w-0 flex-1 truncate">Commit</span>
                <ChevronDownIcon
                  className={cn(
                    "size-4 shrink-0 text-muted-foreground transition-transform",
                    commitOpen && "rotate-180",
                  )}
                />
              </button>
              {commitOpen ? (
                <div className="mb-1 mt-0.5 flex flex-col gap-1.5 rounded-lg border border-border/70 bg-background/60 p-2">
                  <input
                    autoFocus
                    value={commitMessage}
                    onChange={(e) => setCommitMessage(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !e.shiftKey) {
                        e.preventDefault();
                        void handleRunCommit(false);
                      } else if (e.key === "Escape") {
                        setCommitOpen(false);
                      }
                    }}
                    placeholder={
                      gitDetails && gitDetails.dirtyCount > 0
                        ? "Commit message…"
                        : "Working tree is clean"
                    }
                    disabled={!gitDetails || gitDetails.dirtyCount === 0 || committing}
                    className="h-7 w-full rounded-md border border-input bg-background px-2 text-xs text-foreground outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-50"
                  />
                  <div className="flex items-center justify-end gap-1.5">
                    <button
                      type="button"
                      disabled={
                        !commitMessage.trim() ||
                        !gitDetails ||
                        gitDetails.dirtyCount === 0 ||
                        committing
                      }
                      onClick={() => void handleRunCommit(false)}
                      className="h-6 cursor-pointer rounded-md border border-border bg-card px-2 text-[11px] font-medium text-foreground hover:bg-accent disabled:opacity-50"
                    >
                      {gitDetails?.hasStagedChanges ? "Commit staged" : "Stage & Commit"}
                    </button>
                    <button
                      type="button"
                      disabled={
                        !commitMessage.trim() ||
                        !gitDetails ||
                        gitDetails.dirtyCount === 0 ||
                        committing
                      }
                      onClick={() => void handleRunCommit(true)}
                      className="h-6 cursor-pointer rounded-md bg-primary px-2 text-[11px] font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
                    >
                      Commit &amp; Push
                    </button>
                  </div>
                </div>
              ) : null}

              {/* Changes row: Changes Uncommitted +396 -492 */}
              <button
                type="button"
                onClick={() => {
                  if (gitDetails && gitDetails.files.length > 0) {
                    setChangesExpanded((prev) => !prev);
                  } else {
                    onRefreshGit();
                  }
                }}
                aria-expanded={changesExpanded}
                className={ROW_BASE}
              >
                <FileDiffIcon className={ROW_ICON} />
                <span className="shrink-0">Changes</span>
                <span className="min-w-0 flex-1 truncate text-xs font-normal text-muted-foreground">
                  {gitLoading && !gitDetails
                    ? "Checking…"
                    : gitDetails && gitDetails.dirtyCount > 0
                      ? "Uncommitted"
                      : "Clean"}
                </span>
                {gitDetails && (gitDetails.additions > 0 || gitDetails.deletions > 0) ? (
                  <span className="flex shrink-0 items-center gap-1.5 font-mono text-xs font-medium tabular-nums">
                    <span className="text-emerald-500 dark:text-emerald-400">
                      +{gitDetails.additions}
                    </span>
                    <span className="text-red-500 dark:text-red-400">
                      −{gitDetails.deletions}
                    </span>
                  </span>
                ) : null}
              </button>

              {changesExpanded && gitDetails && gitDetails.files.length > 0 ? (
                <ul className="mt-1 flex max-h-48 flex-col gap-0.5 overflow-y-auto px-1 pb-0.5">
                  {gitDetails.files.map((file) => {
                    const lastSlash = file.path.lastIndexOf("/");
                    const fileName = lastSlash >= 0 ? file.path.slice(lastSlash + 1) : file.path;
                    const dirName = lastSlash >= 0 ? file.path.slice(0, lastSlash) : "";
                    const isDeleted = file.status.includes("D");
                    return (
                      <li key={file.path} className="list-none">
                        <button
                          type="button"
                          disabled={isDeleted}
                          title={isDeleted ? `${file.path} (deleted)` : file.path}
                          onClick={() => onOpenChangedFile(file.path)}
                          className={cn(
                            "flex w-full items-center gap-1.5 rounded-md px-1.5 py-1 text-left text-xs transition-colors",
                            isDeleted ? "cursor-default opacity-65" : cn("cursor-pointer", ROW_HOVER),
                          )}
                        >
                          <span
                            className={cn(
                              "w-3.5 shrink-0 text-center font-mono text-[10px] font-semibold",
                              file.status === "?" || file.status.includes("A")
                                ? "text-emerald-500 dark:text-emerald-400"
                                : file.status.includes("D")
                                  ? "text-red-500 dark:text-red-400"
                                  : "text-amber-500 dark:text-amber-400",
                            )}
                          >
                            {file.status.slice(0, 1)}
                          </span>
                          <span className="min-w-0 flex-1 truncate text-foreground/90">
                            {fileName}
                            {dirName ? (
                              <span className="ml-1 text-[10px] text-muted-foreground/75">
                                {dirName}
                              </span>
                            ) : null}
                          </span>
                          {file.additions > 0 || file.deletions > 0 ? (
                            <span className="flex shrink-0 items-center gap-1 font-mono text-[10px] tabular-nums">
                              {file.additions > 0 ? (
                                <span className="text-emerald-500 dark:text-emerald-400">
                                  +{file.additions}
                                </span>
                              ) : null}
                              {file.deletions > 0 ? (
                                <span className="text-red-500 dark:text-red-400">
                                  −{file.deletions}
                                </span>
                              ) : null}
                            </span>
                          ) : null}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              ) : null}
            </>
          ) : null}
        </div>
      ) : null}

      {/* SECTION 3: Previous agents / Subagents (matches T3 screenshot: Bot + Previous agents + 3 failed + 21 + >) */}
      {hasAgentsSection ? (
        <div className="flex flex-col border-t border-border/65 p-2">
          <button
            type="button"
            onClick={() => setAgentsExpanded((prev) => !prev)}
            aria-expanded={agentsExpanded}
            className={ROW_BASE}
          >
            <BotIcon
              className={cn(ROW_ICON, workingChildCount > 0 && "animate-pulse text-sky-400")}
            />
            <span className="min-w-0 flex-1 truncate">Previous agents</span>
            {failedChildCount > 0 ? (
              <span className="shrink-0 text-xs font-medium text-red-500 tabular-nums dark:text-red-400">
                {failedChildCount} failed
              </span>
            ) : workingChildCount > 0 ? (
              <span className="shrink-0 text-xs font-medium text-sky-500 tabular-nums dark:text-sky-400">
                {workingChildCount} working
              </span>
            ) : inputChildCount > 0 ? (
              <span className="shrink-0 text-xs font-medium text-amber-500 tabular-nums dark:text-amber-400">
                {inputChildCount} input
              </span>
            ) : null}
            {totalAgentsCount > 0 ? (
              <span className="shrink-0 text-xs font-medium text-foreground/80 tabular-nums">
                {totalAgentsCount}
              </span>
            ) : null}
            <ChevronRightIcon
              className={cn(
                "size-4 shrink-0 text-muted-foreground transition-transform",
                agentsExpanded && "rotate-90",
              )}
            />
          </button>

          {agentsExpanded ? (
            <div className="mt-1 flex max-h-56 flex-col gap-0.5 overflow-y-auto px-0.5 pb-0.5">
              {parentThread ? (
                <button
                  type="button"
                  onClick={(e) => onNavigateThread(parentThread.id, e.metaKey || e.ctrlKey)}
                  className={cn(
                    "flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-muted-foreground transition-colors hover:text-foreground",
                    ROW_HOVER,
                  )}
                >
                  <ChevronLeftIcon className="size-3.5 shrink-0" />
                  <span className="min-w-0 flex-1 truncate font-medium">
                    Parent: {threadDisplayTitle(parentThread)}
                  </span>
                </button>
              ) : null}
              <ul className="flex flex-col gap-0.5">
                {childThreads.map((child) => (
                  <ChildThreadRow
                    key={child.id}
                    child={child}
                    onSelect={(split) => onNavigateThread(child.id, split)}
                  />
                ))}
                {childThreads.length === 0 && thread.activity.backgroundAgents > 0 ? (
                  <li className="list-none px-2 py-1.5 text-xs text-muted-foreground">
                    {thread.activity.backgroundAgents} background{" "}
                    {thread.activity.backgroundAgents === 1 ? "agent" : "agents"} running
                  </li>
                ) : null}
              </ul>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
