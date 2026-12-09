import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { createPortal } from "react-dom";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import * as PopoverPrimitive from "@radix-ui/react-popover";
import { toast } from "sonner";
import {
  ThreadChat,
  experimental_useSidebarThreadPullRequest as useSidebarThreadPullRequest,
  experimental_useSidebarThreads as useSidebarThreads,
  useRoomContext,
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
import { useActiveDraftId } from "./draft-store";
import { isThreadWorking, parentOf, threadDisplayTitle } from "./inbox-model";
import { IssueDialog, IssueStateIcon } from "./IssueDialog";
import {
  BotIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  CircleDashedIcon,
  CloudIcon,
  Columns2Icon,
  CopyIcon,
  CursorLogoIcon,
  ExternalLinkIcon,
  FileDiffIcon,
  FinderLogoIcon,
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
  MessageCircleQuestionIcon,
  MonitorIcon,
  PlayIcon,
  PlusIcon,
  RefreshCwIcon,
  SearchIcon,
  ServerIcon,
  SquareMenuIcon,
  TerminalIcon,
  Trash2Icon,
  TriangleAlertIcon,
  VsCodeLogoIcon,
  XIcon,
} from "./lucide-icons";
import {
  classifyHostMachine,
  detectIssueKeysFromText,
  type ChildAgentSummary,
  type GitRefItem,
  type HostMachineKind,
  type OpenInAppTarget,
  type ProjectScriptRecord,
  type ThreadGitDetails,
  type ThreadIssueRecord,
} from "./shared";
import { useT3InboxStore } from "./use-t3-inbox-store";

// Floating card geometry:
// Cloudroom's centered chat column is ~768px wide. Requiring >= 1140px guarantees comfortable
// right-side breathing room for the 264px card without overlapping chat messages.
// Below 1140px OR whenever Cloudroom's right side panel opens, the inline card hides and the
// "Thread details" button takes over cleanly in the header.
const CARD_WIDTH = 264;
const CARD_GAP = 12;
const MIN_INLINE_PANE_WIDTH = 1140;
const MIN_INLINE_PANE_HEIGHT = 340;
const INLINE_OPEN_STORAGE_KEY = "room-plugin-t3-inbox:thread-details-inline-open";
const PREFERRED_OPEN_TARGET_STORAGE_KEY = "room-plugin-t3-inbox:preferred-editor";
const HIDE_SIDE_CHAT_STYLE_ID = "t3-inbox-hide-side-chat";
let hideSideChatRefCount = 0;

/**
 * Globally hides Cloudroom's floating "Side chat" header action across ALL threads
 * (main threads, hidden child/subagent threads, and split panes) via a ref-counted
 * stylesheet so there is zero flicker and zero DOM mutation race condition.
 */
export function useHideCloudroomSideChatButton(enabled: boolean) {
  useEffect(() => {
    if (!enabled || typeof document === "undefined") return undefined;
    hideSideChatRefCount += 1;
    if (!document.getElementById(HIDE_SIDE_CHAT_STYLE_ID)) {
      const style = document.createElement("style");
      style.id = HIDE_SIDE_CHAT_STYLE_ID;
      style.textContent = [
        'header button[aria-label="Side chat"],',
        '[data-thread-header-pane-actions] button[aria-label="Side chat"] {',
        "  display: none !important;",
        "}",
      ].join("\n");
      document.head.appendChild(style);
    }
    return () => {
      hideSideChatRefCount = Math.max(0, hideSideChatRefCount - 1);
      if (hideSideChatRefCount === 0) {
        document.getElementById(HIDE_SIDE_CHAT_STYLE_ID)?.remove();
      }
    };
  }, [enabled]);
}

// Exact T3 Code panel row tokens (threadDetailsPanelStyles.ts).
const ROW_HOVER = "hover:bg-black/[0.04] dark:hover:bg-white/[0.08]";
const ROW_BASE = `flex h-8 w-full min-w-0 cursor-pointer items-center gap-2.5 rounded-lg px-2.5 text-left text-[13px] font-medium text-foreground/85 transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring ${ROW_HOVER}`;
const ROW_ICON = "size-4 shrink-0 text-muted-foreground";

type PreferredOpenTarget = "vscode" | "cursor" | "finder";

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

function readPreferredOpenTarget(): PreferredOpenTarget {
  if (typeof window === "undefined") return "vscode";
  try {
    const raw = window.localStorage.getItem(PREFERRED_OPEN_TARGET_STORAGE_KEY);
    if (raw === "cursor" || raw === "finder" || raw === "vscode") return raw;
    return "vscode";
  } catch {
    return "vscode";
  }
}

function writePreferredOpenTarget(target: PreferredOpenTarget) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(PREFERRED_OPEN_TARGET_STORAGE_KEY, target);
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

function isElementOnScreen(el: HTMLElement): boolean {
  if (!el.isConnected || el.offsetParent === null) return false;
  if (el.closest("[hidden], [aria-hidden='true'], [inert]")) return false;
  const style = window.getComputedStyle(el);
  if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") {
    return false;
  }
  return isRectInViewport(el.getBoundingClientRect());
}

function isCloudroomRightPanelOpen(headerEl: HTMLElement | null): boolean {
  if (typeof document === "undefined") return false;
  // Cloudroom keeps closed right-panel drawers mounted off-screen (x > window.innerWidth)
  // with offsetParent !== null; check visible on-screen "Hide right panel" / right panel
  // toolbar FIRST so an open right panel ALWAYS collapses the floating card immediately.
  const openIndicators = document.querySelectorAll<HTMLElement>(
    'button[aria-label^="Hide right panel"], button[aria-label*="Hide right panel" i], [role="toolbar"][aria-label="Right panel views"]',
  );
  for (const el of Array.from(openIndicators)) {
    if (isElementOnScreen(el)) return true;
  }
  if (headerEl) {
    const expanded = headerEl.querySelector<HTMLElement>(
      'button[aria-expanded="true"][aria-label*="right panel" i]',
    );
    if (expanded && isElementOnScreen(expanded)) {
      return true;
    }
  }
  return false;
}

function isElementVisiblyUncovered(el: HTMLElement, rect: DOMRect): boolean {
  if (!el.isConnected || el.offsetParent === null) return false;
  if (!isRectInViewport(rect)) return false;
  if (el.closest("[hidden], [aria-hidden='true'], [inert]")) return false;
  const style = window.getComputedStyle(el);
  if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") {
    return false;
  }
  // Check that another stacked route/panel (like the New Thread compose panel or Settings)
  // is not covering this cached background thread pane.
  const probeX = Math.min(window.innerWidth - 2, Math.max(2, rect.left + rect.width * 0.5));
  const probeY = Math.min(window.innerHeight - 2, Math.max(2, rect.top + rect.height * 0.5));
  const topHit = document.elementFromPoint(probeX, probeY);
  if (topHit && !el.contains(topHit) && !topHit.contains(el)) {
    // Allow our own portaled controls/popovers if they happen to sit over the probe point.
    if (!topHit.closest("[data-room-portaled-overlay]")) {
      return false;
    }
  }
  return true;
}

interface FloatingPlacement {
  top: number;
  right: number;
  maxHeight: number;
  canFloatInline: boolean;
  sidePanelOpen: boolean;
}

function useThreadPanePlacement(
  anchorEl: HTMLElement | null,
  enabled: boolean,
  isCompactViewport: boolean,
  routeKey: string,
): FloatingPlacement {
  const [placement, setPlacement] = useState<FloatingPlacement>({
    top: 56,
    right: CARD_GAP,
    maxHeight: 520,
    canFloatInline: false,
    sidePanelOpen: false,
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
      const paneVisible = isElementVisiblyUncovered(headerEl, headerRect);
      if (!paneVisible) {
        setPlacement((prev) => (prev.canFloatInline ? { ...prev, canFloatInline: false } : prev));
        return;
      }

      const paneRect = paneEl ? paneEl.getBoundingClientRect() : headerRect;
      const paneWrapsTimeline = paneRect.height > headerRect.height + 80;
      const paneWidth = headerRect.width;
      const paneHeight = paneWrapsTimeline
        ? paneRect.height
        : window.innerHeight - headerRect.top;
      const sidePanelOpen = isCloudroomRightPanelOpen(headerEl);

      const top = Math.round(headerRect.bottom + CARD_GAP);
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
          prev.sidePanelOpen === sidePanelOpen &&
          prev.top === top &&
          prev.right === right &&
          Math.abs(prev.maxHeight - maxHeight) < 4
        ) {
          return prev;
        }
        return { top, right, maxHeight, canFloatInline, sidePanelOpen };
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

    const io = new IntersectionObserver(scheduleMeasure, { threshold: [0, 0.5, 1] });
    io.observe(headerEl);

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
      if (!target?.closest("button, a, [role='tab'], [role='menuitem']")) return;
      scheduleDelayedCheck();
    };

    window.addEventListener("resize", scheduleMeasure);
    window.addEventListener("popstate", scheduleDelayedCheck);
    document.addEventListener("click", handleClick, { capture: true });
    window.addEventListener("keydown", handleKeyDown, { capture: true });

    return () => {
      disposed = true;
      if (rafId !== null) cancelAnimationFrame(rafId);
      if (interactionTimerId !== null) window.clearTimeout(interactionTimerId);
      ro.disconnect();
      io.disconnect();
      mo.disconnect();
      window.removeEventListener("resize", scheduleMeasure);
      window.removeEventListener("popstate", scheduleDelayedCheck);
      document.removeEventListener("click", handleClick, { capture: true });
      window.removeEventListener("keydown", handleKeyDown, { capture: true });
    };
  }, [anchorEl, enabled, isCompactViewport, routeKey]);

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

function isChildAgentWorking(child: ChildAgentSummary): boolean {
  return (
    child.status === "active" ||
    child.status === "starting" ||
    child.status === "stopping" ||
    child.runtimeStatus === "provisioning" ||
    child.runtimeStatus === "waiting-for-host"
  );
}

/**
 * 1-to-1 T3 Code floating Thread Details Card inside Cloudroom chat threads.
 *
 * - Floats top-right over wide chat panes (`>= 1140px`) when Cloudroom's right side panel is closed.
 * - Automatically hides whenever the window narrows or Cloudroom's right side panel opens,
 *   showing a clean "Thread details" button in the header that pops open the card on demand.
 */
export function ThreadDetailsFloat({
  threadId,
  projectId,
  isCompactViewport,
}: PluginThreadHeaderActionProps) {
  const { threads, projects } = useSidebarThreads();
  const { pullRequest } = useSidebarThreadPullRequest(threadId);
  const { values: settingsValues } = useSettings();
  const roomContext = useRoomContext();
  const activeComposeDraftId = useActiveDraftId();
  const store = useT3InboxStore();
  const rpc = useRpc<typeof t3InboxRpcContract>();
  const sdk = useSdk();
  const navigate = useRoomNavigate();
  const portalScopeProps = usePortalScopeProps();

  const cardFeatureEnabled = settingsValues?.showThreadDetailsCard !== false;
  useHideCloudroomSideChatButton(cardFeatureEnabled);

  // Cloudroom keeps prior thread panes mounted in the background when navigating to
  // New Thread (/plugins/t3-inbox/compose/...), Settings, or a child/other thread!
  // Only the CURRENTLY FOCUSED thread (`roomContext.threadId === threadId`) may render
  // document.body floating portals — preventing a cached parent thread card from bleeding
  // over a child thread or its open right side panel.
  const isOnActiveThreadRoute =
    activeComposeDraftId === null && roomContext.threadId === threadId;
  const showThreadDetailsCard = cardFeatureEnabled && isOnActiveThreadRoute;

  const [anchorEl, setAnchorEl] = useState<HTMLButtonElement | null>(null);
  const [inlineOpen, setInlineOpen] = useState<boolean>(readStoredInlineOpen);
  const [popoverOpen, setPopoverOpen] = useState(false);
  const [preferredTarget, setPreferredTarget] = useState<PreferredOpenTarget>(readPreferredOpenTarget);
  const [issueDialogOpen, setIssueDialogOpen] = useState(false);
  const [inspectedSubagentId, setInspectedSubagentId] = useState<string | null>(null);

  // Close inspected subagent side popup & popover whenever switching threads or leaving the thread route!
  useEffect(() => {
    setInspectedSubagentId(null);
    setPopoverOpen(false);
  }, [threadId, isOnActiveThreadRoute, roomContext.threadId]);

  const placement = useThreadPanePlacement(
    anchorEl,
    showThreadDetailsCard,
    isCompactViewport,
    `${roomContext.threadId ?? "none"}:${activeComposeDraftId ?? "none"}`,
  );
  const mode = placement.canFloatInline ? "inline" : "popover";

  // Close popover automatically when transitioning back into inline floating mode (exact T3 rule).
  useLayoutEffect(() => {
    if (mode === "inline" && popoverOpen) {
      setPopoverOpen(false);
    }
  }, [mode, popoverOpen]);

  const thread = useMemo(
    () => threads.find((t) => t.id === threadId) ?? null,
    [threads, threadId],
  );
  const effectiveProjectId = thread?.projectId ?? projectId ?? null;
  const project = useMemo(
    () => (effectiveProjectId ? projects.find((p) => p.id === effectiveProjectId) ?? null : null),
    [projects, effectiveProjectId],
  );

  // Fetch ALL child/subagent threads from server (includes hidden Council/worker threads & archived!).
  const [serverChildren, setServerChildren] = useState<readonly ChildAgentSummary[]>(EMPTY_CHILDREN);
  const childrenReqSeqRef = useRef(0);

  const fetchThreadChildren = useCallback(async () => {
    const seq = ++childrenReqSeqRef.current;
    try {
      const res = await rpc.call("listThreadChildren", { threadId });
      if (childrenReqSeqRef.current === seq) {
        setServerChildren(res.children);
      }
    } catch {
      // Keep prior snapshot on transient error.
    }
  }, [rpc, threadId]);

  useEffect(() => {
    childrenReqSeqRef.current += 1;
    setServerChildren(EMPTY_CHILDREN);
    void fetchThreadChildren();
  }, [threadId, fetchThreadChildren]);

  // Merge server children (hidden + archived + open) with live sidebar children so active statuses
  // update in real time without losing hidden/Council subagents!
  const childAgents = useMemo<ChildAgentSummary[]>(() => {
    const byId = new Map<string, ChildAgentSummary>();
    for (const c of serverChildren) {
      byId.set(c.id, c);
    }
    for (const t of threads) {
      if (t.parentThreadId !== threadId) continue;
      byId.set(t.id, {
        id: t.id,
        title: threadDisplayTitle(t),
        status: t.status,
        runtimeStatus: t.runtimeStatus,
        hasPendingInteraction: t.hasPendingInteraction || t.indicator === "waiting-for-input",
        isUnread: t.isUnread || t.indicator === "unread-success",
        isArchived: t.isArchived,
        isHidden: t.isHidden,
        providerId: t.providerId,
        createdAt: t.createdAt,
        updatedAt: t.updatedAt,
      });
    }
    return Array.from(byId.values()).sort((a, b) => b.createdAt - a.createdAt);
  }, [serverChildren, threads, threadId]);

  const parentThread = useMemo(() => parentOf(threads, threadId), [threads, threadId]);

  const hostInfo = thread?.host?.id ? store.hostsById.get(thread.host.id) ?? null : null;
  const localHostFallback = useMemo(
    () => store.hosts.find((h) => h.isLocal && !h.isCloud) ?? store.hosts[0] ?? null,
    [store.hosts],
  );

  // Event-driven git details fetch (zero idle polling timers, race-safe with request sequence!).
  const [gitDetails, setGitDetails] = useState<ThreadGitDetails | null>(null);
  const [gitLoading, setGitLoading] = useState(false);
  const gitReqSeqRef = useRef(0);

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
    if (gitDetails?.hostName) {
      return {
        name: gitDetails.hostName,
        kind: (gitDetails.hostKind ?? "laptop") as HostMachineKind,
        isLocal: gitDetails.isLocal,
        isCloud: !gitDetails.isLocal,
      };
    }
    if (localHostFallback) {
      return {
        name: localHostFallback.name,
        kind: localHostFallback.kind,
        isLocal: localHostFallback.isLocal,
        isCloud: localHostFallback.isCloud,
      };
    }
    return {
      name: "Local",
      kind: "laptop" as HostMachineKind,
      isLocal: true,
      isCloud: false,
    };
  }, [hostInfo, thread?.host, thread?.environment?.providerId, gitDetails?.hostName, gitDetails?.hostKind, gitDetails?.isLocal, localHostFallback]);

  const workspacePath = thread?.environment?.path ?? gitDetails?.workspacePath ?? null;
  const shouldFetchGit = thread ? Boolean(thread.environment?.path && hostMeta.isLocal) : true;
  const isCardVisible =
    (isOnActiveThreadRoute && mode === "inline" && inlineOpen) ||
    (mode === "popover" && popoverOpen);

  const fetchGitDetails = useCallback(
    async (force = false) => {
      const reqSeq = ++gitReqSeqRef.current;
      if (!shouldFetchGit) {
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
        // Keep previous snapshot on transient error if still same request.
      } finally {
        if (gitReqSeqRef.current === reqSeq) {
          setGitLoading(false);
        }
      }
    },
    [rpc, threadId, shouldFetchGit],
  );

  // Immediately clear stale git state when switching threads or leaving a local workspace.
  useEffect(() => {
    gitReqSeqRef.current += 1;
    setGitDetails(null);
    setGitLoading(false);
  }, [threadId, thread?.environment?.path, shouldFetchGit]);

  // Fetch git details & refresh child agents whenever the card becomes visible.
  useEffect(() => {
    if (!isCardVisible) return;
    void fetchThreadChildren();
    if (shouldFetchGit) {
      void fetchGitDetails(false);
    }
  }, [isCardVisible, shouldFetchGit, fetchGitDetails, fetchThreadChildren]);

  // Refresh git & children immediately when THIS thread's agent finishes a turn (working -> idle).
  const prevWorkingRef = useRef<{ threadId: string; working: boolean }>({
    threadId,
    working: false,
  });
  const workingNow = thread ? isThreadWorking(thread) : false;
  useEffect(() => {
    const prev = prevWorkingRef.current;
    prevWorkingRef.current = { threadId, working: workingNow };
    if (prev.threadId === threadId && prev.working && !workingNow) {
      void fetchThreadChildren();
      if (isCardVisible && shouldFetchGit) {
        void fetchGitDetails(true);
      }
    }
  }, [threadId, workingNow, isCardVisible, shouldFetchGit, fetchGitDetails, fetchThreadChildren]);

  useEffect(() => {
    if (!isCardVisible) return undefined;
    const onFocus = () => {
      void fetchThreadChildren();
      if (shouldFetchGit) {
        void fetchGitDetails(false);
      }
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [isCardVisible, shouldFetchGit, fetchGitDetails, fetchThreadChildren]);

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

  const projectScripts = effectiveProjectId
    ? store.projectScriptsByProjectId.get(effectiveProjectId) ?? EMPTY_SCRIPTS
    : EMPTY_SCRIPTS;

  const handleOpenIn = useCallback(
    async (target: OpenInAppTarget, remember = false) => {
      if (!workspacePath) return;
      if (remember && (target === "vscode" || target === "cursor" || target === "finder")) {
        setPreferredTarget(target);
        writePreferredOpenTarget(target);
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
      const root = gitDetails?.repoRoot ?? workspacePath;
      const effectiveHostId = thread?.host?.id ?? localHostFallback?.id ?? null;
      if (effectiveHostId && root) {
        const cleanRoot = root.replace(/\/+$/u, "");
        navigate.experimental_openFilePreview({
          target: { kind: "host", hostId: effectiveHostId, path: `${cleanRoot}/${relPath}` },
          location: null,
        });
        return;
      }
      if (thread?.environment?.id) {
        navigate.experimental_openFilePreview({
          target: { kind: "workspace", environmentId: thread.environment.id, path: relPath },
          location: null,
        });
      }
    },
    [thread, localHostFallback?.id, gitDetails?.repoRoot, workspacePath, navigate],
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

  const handleListRefs = useCallback(async (): Promise<GitRefItem[]> => {
    try {
      const res = await rpc.call("listGitRefs", { threadId });
      return res.refs;
    } catch {
      return [];
    }
  }, [rpc, threadId]);

  const handleCheckoutRef = useCallback(
    async (ref: GitRefItem): Promise<boolean> => {
      if (ref.isCurrent) return true;
      if (ref.isWorktree) {
        toast.message(`“${ref.name}” is checked out in another worktree`, {
          description: ref.worktreePath ?? undefined,
        });
        return false;
      }
      try {
        const res = await rpc.call("checkoutGitRef", {
          threadId,
          name: ref.name,
          isRemote: ref.isRemote,
        });
        toast.success(`Switched to ${res.branch}`);
        void fetchGitDetails(true);
        return true;
      } catch (err) {
        toast.error(err instanceof Error ? err.message : `Could not switch to ${ref.name}`);
        return false;
      }
    },
    [rpc, threadId, fetchGitDetails],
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

  if (!cardFeatureEnabled) return null;

  const failedChildCount = childAgents.filter(
    (c) => c.runtimeStatus === "error" || c.status === "failed",
  ).length;
  const workingChildCount =
    childAgents.filter((c) => isChildAgentWorking(c)).length + (thread?.activity.backgroundAgents ?? 0);
  const inputChildCount = childAgents.filter((c) => c.hasPendingInteraction).length;
  const hasAttentionDot =
    !isCardVisible && (failedChildCount > 0 || inputChildCount > 0 || workingChildCount > 0);
  const inspectedSubagent = inspectedSubagentId
    ? childAgents.find((c) => c.id === inspectedSubagentId) ?? null
    : null;

  const cardBody = (
    <ThreadDetailsCardBody
      key={threadId}
      thread={thread}
      projectIsPersonal={project?.isPersonal === true || effectiveProjectId === null}
      hostMeta={hostMeta}
      workspacePath={workspacePath}
      preferredTarget={preferredTarget}
      gitDetails={gitDetails}
      gitLoading={gitLoading}
      pullRequest={pullRequest}
      allIssues={allIssues}
      projectScripts={projectScripts}
      childAgents={childAgents}
      parentThread={parentThread}
      inspectedSubagentId={inspectedSubagentId}
      failedChildCount={failedChildCount}
      workingChildCount={workingChildCount}
      inputChildCount={inputChildCount}
      onOpenIn={handleOpenIn}
      onCopyText={handleCopyText}
      onRefreshGit={() => void fetchGitDetails(true)}
      onListRefs={handleListRefs}
      onCheckoutRef={handleCheckoutRef}
      onCommit={handleCommit}
      onOpenChangedFile={handleOpenChangedFile}
      onOpenUrl={(url) => navigate.openUrl(url)}
      onOpenIssueDialog={() => setIssueDialogOpen(true)}
      onRunScript={(script) => void handleRunScript(script)}
      onAddScript={
        effectiveProjectId
          ? async (name, command) => {
              const created = await store.addProjectScript({
                projectId: effectiveProjectId,
                name,
                command,
              });
              return created !== null;
            }
          : undefined
      }
      onDeleteScript={
        effectiveProjectId ? (id) => store.deleteProjectScript(id, effectiveProjectId) : undefined
      }
      onSelectSubagent={(childId, split) => {
        if (split) {
          setPopoverOpen(false);
          navigate.toThread(childId, { split: true });
          return;
        }
        setInspectedSubagentId((prev) => (prev === childId ? null : childId));
      }}
      onNavigateThread={(targetId, split) => {
        setPopoverOpen(false);
        navigate.toThread(targetId, { split });
      }}
    />
  );

  // When the floating card is hidden (small screen OR right side panel open), show the labelled
  // "Thread details" button cleanly in the header bar; when floating inline, show the subtle T3
  // square-menu icon button (matching T3 Code's top-right header toggle).
  const showLabelledButton = mode === "popover" && !isCompactViewport;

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
            aria-label="Thread details"
            aria-pressed={mode === "inline" ? inlineOpen : popoverOpen}
            title={
              mode === "inline"
                ? inlineOpen
                  ? "Hide thread details"
                  : "Show thread details"
                : "Thread details"
            }
            className={cn(
              "relative inline-flex h-7 cursor-pointer items-center justify-center rounded-md border text-xs font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring",
              showLabelledButton ? "gap-1.5 px-2.5" : "w-7",
              isCardVisible
                ? "border-border bg-accent text-foreground shadow-2xs"
                : showLabelledButton
                  ? "border-border/75 bg-card/80 text-foreground/85 hover:bg-accent hover:text-foreground"
                  : "border-transparent text-muted-foreground hover:bg-accent hover:text-foreground",
            )}
          >
            <SquareMenuIcon className="size-3.5 shrink-0" />
            {showLabelledButton ? <span className="whitespace-nowrap">Thread details</span> : null}
            {hasAttentionDot ? (
              <span
                aria-hidden
                className={cn(
                  "size-1.5 shrink-0 rounded-full",
                  showLabelledButton ? "ml-0.5" : "absolute right-1 top-1",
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
            collisionPadding={12}
            onContextMenu={(e) => e.stopPropagation()}
            className="z-50 overflow-hidden rounded-2xl border border-border/80 bg-popover/95 text-popover-foreground shadow-2xl backdrop-blur-md outline-none"
            style={{ width: CARD_WIDTH, maxHeight: "min(calc(100dvh - 6rem), 680px)" }}
          >
            <div className="max-h-[min(calc(100dvh-6rem),680px)] overflow-y-auto">{cardBody}</div>
          </PopoverPrimitive.Content>
        </PopoverPrimitive.Portal>
      </PopoverPrimitive.Root>

      {/* Inline floating card — rendered ONLY when on an active thread route, pane >= 1140px, and right panel closed */}
      {isOnActiveThreadRoute && mode === "inline" && inlineOpen && typeof document !== "undefined"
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
              <div className="overflow-y-auto" style={{ maxHeight: placement.maxHeight }}>
                {cardBody}
              </div>
            </aside>,
            document.body,
          )
        : null}

      {isOnActiveThreadRoute && inspectedSubagentId ? (
        <SubagentSidePopup
          subagentId={inspectedSubagentId}
          child={inspectedSubagent}
          top={mode === "inline" ? placement.top : 56}
          anchorRight={mode === "inline" ? placement.right + CARD_WIDTH + 10 : CARD_WIDTH + 24}
          maxHeight={mode === "inline" ? placement.maxHeight : 640}
          onClose={() => setInspectedSubagentId(null)}
          onOpenSplit={(id) => {
            setInspectedSubagentId(null);
            setPopoverOpen(false);
            navigate.toThread(id, { split: true });
          }}
          onOpenFull={(id) => {
            setInspectedSubagentId(null);
            setPopoverOpen(false);
            navigate.toThread(id);
          }}
        />
      ) : null}

      {issueDialogOpen ? (
        <IssueDialog
          open
          threadTitle={thread ? threadDisplayTitle(thread) : "Thread"}
          issues={manualIssues}
          onClose={() => setIssueDialogOpen(false)}
          onAttach={(input) => store.attachIssue({ threadId, ...input })}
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
const EMPTY_CHILDREN: readonly ChildAgentSummary[] = [];

function PrimaryOpenInIcon({ target, className }: { target: PreferredOpenTarget; className?: string }) {
  if (target === "cursor") return <CursorLogoIcon className={cn("text-foreground", className)} />;
  if (target === "finder") return <FinderLogoIcon className={className} />;
  return <VsCodeLogoIcon className={className} />;
}

function primaryOpenInLabel(target: PreferredOpenTarget): string {
  if (target === "cursor") return "Open in Cursor";
  if (target === "finder") return "Open in Finder";
  return "Open in VS Code";
}

function ThreadDetailsCardBody({
  thread,
  projectIsPersonal,
  hostMeta,
  workspacePath,
  preferredTarget,
  gitDetails,
  gitLoading,
  pullRequest,
  allIssues,
  projectScripts,
  childAgents,
  parentThread,
  inspectedSubagentId,
  failedChildCount,
  workingChildCount,
  inputChildCount,
  onOpenIn,
  onCopyText,
  onRefreshGit,
  onListRefs,
  onCheckoutRef,
  onCommit,
  onOpenChangedFile,
  onOpenUrl,
  onOpenIssueDialog,
  onRunScript,
  onAddScript,
  onDeleteScript,
  onSelectSubagent,
  onNavigateThread,
}: {
  thread: PluginSidebarThread | null;
  projectIsPersonal: boolean;
  hostMeta: { name: string; kind: HostMachineKind; isLocal: boolean; isCloud: boolean };
  workspacePath: string | null;
  preferredTarget: PreferredOpenTarget;
  gitDetails: ThreadGitDetails | null;
  gitLoading: boolean;
  pullRequest: PluginSidebarPullRequest | null;
  allIssues: readonly ThreadIssueRecord[];
  projectScripts: readonly ProjectScriptRecord[];
  childAgents: readonly ChildAgentSummary[];
  parentThread: PluginSidebarThread | null;
  inspectedSubagentId: string | null;
  failedChildCount: number;
  workingChildCount: number;
  inputChildCount: number;
  onOpenIn: (target: OpenInAppTarget, remember?: boolean) => void;
  onCopyText: (value: string, label: string) => void;
  onRefreshGit: () => void;
  onListRefs: () => Promise<GitRefItem[]>;
  onCheckoutRef: (ref: GitRefItem) => Promise<boolean>;
  onCommit: (message: string, push: boolean) => Promise<boolean>;
  onOpenChangedFile: (relPath: string) => void;
  onOpenUrl: (url: string) => void;
  onOpenIssueDialog?: () => void;
  onRunScript?: (script: ProjectScriptRecord) => void;
  onAddScript?: (name: string, command: string) => Promise<boolean>;
  onDeleteScript?: (id: string) => void;
  onSelectSubagent?: (threadId: string, split: boolean) => void;
  onNavigateThread?: (threadId: string, split: boolean) => void;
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

  const branchName = gitDetails?.isGitRepo
    ? gitDetails.branch
    : thread?.environment?.branchName ?? null;
  const isGitRepo = gitDetails?.isGitRepo === true;
  const hasVersionControlSection =
    Boolean(branchName) || isGitRepo || pullRequest !== null || allIssues.length > 0;
  const backgroundAgentsCount = thread?.activity.backgroundAgents ?? 0;
  const totalAgentsCount = childAgents.length + backgroundAgentsCount;
  const hasAgentsSection = totalAgentsCount > 0 || parentThread !== null;

  const prInfo = pullRequest ? pullRequestSummary(pullRequest) : null;
  const visibleIssues = issuesExpanded ? allIssues : allIssues.slice(0, 1);
  const hiddenIssueCount = Math.max(0, allIssues.length - 1);

  const handleSaveScript = async () => {
    const cleanName = scriptName.trim();
    const cleanCmd = scriptCommand.trim();
    if (!cleanName || !cleanCmd || savingScript || !onAddScript) return;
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
      {/* SECTION 1: Machine, Open in VS Code / Cursor / Finder, Project scripts */}
      <div className="flex flex-col p-2">
        {/* Machine + Folder row */}
        <div className="flex h-8 min-w-0 items-center gap-1 rounded-lg pl-2.5 pr-1 text-[13px] font-medium text-foreground/85">
          <MachineIcon kind={hostMeta.kind} className={ROW_ICON} />
          <span className="ml-1.5 min-w-0 flex-1 truncate">{hostMeta.name}</span>
          {workspacePath ? (
            <button
              type="button"
              title={
                hostMeta.isLocal
                  ? `Reveal in Finder (${workspacePath})`
                  : `Copy path (${workspacePath})`
              }
              aria-label={hostMeta.isLocal ? "Reveal folder in Finder" : "Copy workspace path"}
              onClick={() => {
                if (hostMeta.isLocal) onOpenIn("finder", false);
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

        {/* Open in VS Code / Cursor / Finder split button with official logos */}
        {workspacePath && hostMeta.isLocal ? (
          <div className="group/details-split flex w-full items-center rounded-lg">
            <button
              type="button"
              onClick={() => onOpenIn(preferredTarget, false)}
              className={cn(
                "flex h-8 min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded-l-lg px-2.5 text-left text-[13px] font-medium text-foreground/85 transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                ROW_HOVER,
              )}
            >
              <PrimaryOpenInIcon target={preferredTarget} className="size-4 shrink-0" />
              <span className="min-w-0 flex-1 truncate">
                {primaryOpenInLabel(preferredTarget)}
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
                    onSelect={() => onOpenIn("vscode", true)}
                    className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-xs outline-none transition-colors hover:bg-accent focus:bg-accent data-[highlighted]:bg-accent"
                  >
                    <VsCodeLogoIcon className="size-4 shrink-0" />
                    <span className="flex-1">VS Code</span>
                    {preferredTarget === "vscode" ? (
                      <CheckIcon className="size-3 text-primary" />
                    ) : null}
                  </DropdownMenu.Item>
                  <DropdownMenu.Item
                    onSelect={() => onOpenIn("cursor", true)}
                    className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-xs outline-none transition-colors hover:bg-accent focus:bg-accent data-[highlighted]:bg-accent"
                  >
                    <CursorLogoIcon className="size-4 shrink-0 text-foreground" />
                    <span className="flex-1">Cursor</span>
                    {preferredTarget === "cursor" ? (
                      <CheckIcon className="size-3 text-primary" />
                    ) : null}
                  </DropdownMenu.Item>
                  <DropdownMenu.Item
                    onSelect={() => onOpenIn("finder", true)}
                    className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-xs outline-none transition-colors hover:bg-accent focus:bg-accent data-[highlighted]:bg-accent"
                  >
                    <FinderLogoIcon className="size-4 shrink-0" />
                    <span className="flex-1">Finder</span>
                    {preferredTarget === "finder" ? (
                      <CheckIcon className="size-3 text-primary" />
                    ) : null}
                  </DropdownMenu.Item>
                  <DropdownMenu.Item
                    onSelect={() => onOpenIn("terminal", false)}
                    className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-xs outline-none transition-colors hover:bg-accent focus:bg-accent data-[highlighted]:bg-accent"
                  >
                    <TerminalIcon className="size-4 shrink-0 text-muted-foreground" />
                    <span>Terminal</span>
                  </DropdownMenu.Item>
                  <DropdownMenu.Separator className="my-1 h-px bg-border" />
                  <DropdownMenu.Item
                    onSelect={() => onCopyText(workspacePath, "workspace path")}
                    className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-xs outline-none transition-colors hover:bg-accent focus:bg-accent data-[highlighted]:bg-accent"
                  >
                    <CopyIcon className="size-3.5 shrink-0 text-muted-foreground" />
                    <span>Copy path</span>
                  </DropdownMenu.Item>
                  {onOpenIssueDialog ? (
                    <DropdownMenu.Item
                      onSelect={onOpenIssueDialog}
                      className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-xs outline-none transition-colors hover:bg-accent focus:bg-accent data-[highlighted]:bg-accent"
                    >
                      <PlusIcon className="size-3.5 shrink-0 text-muted-foreground" />
                      <span>Link issue…</span>
                    </DropdownMenu.Item>
                  ) : null}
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
              title={onRunScript ? `Run: ${script.command}` : script.command}
              onClick={() => {
                if (onRunScript) onRunScript(script);
                else onCopyText(script.command, "script command");
              }}
              className={cn(
                "flex h-8 min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded-lg px-2.5 text-left text-[13px] font-medium text-foreground/85 transition-colors",
                ROW_HOVER,
              )}
            >
              <PlayIcon className="size-3.5 shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1 truncate">{script.name}</span>
            </button>
            {onDeleteScript ? (
              <button
                type="button"
                aria-label={`Delete ${script.name}`}
                title="Delete script"
                onClick={() => onDeleteScript(script.id)}
                className="mr-1 inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground opacity-0 transition-opacity hover:bg-destructive/15 hover:text-destructive group-hover/script:opacity-100 focus-visible:opacity-100"
              >
                <Trash2Icon className="size-3" />
              </button>
            ) : null}
          </div>
        ))}

        {/* + Add project script */}
        {!projectIsPersonal && onAddScript ? (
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

      {/* SECTION 2: Git branch search picker, PR & Issues, Commit, Changes */}
      {hasVersionControlSection ? (
        <div className="flex flex-col border-t border-border/65 p-2">
          {branchName ? (
            <BranchSearchPopover
              branchName={branchName}
              isWorktree={thread?.environment?.isWorktree === true}
              ahead={gitDetails?.ahead ?? 0}
              behind={gitDetails?.behind ?? 0}
              canSearchRefs={hostMeta.isLocal && isGitRepo}
              onListRefs={onListRefs}
              onSelectRef={onCheckoutRef}
              onCopyBranch={() => onCopyText(branchName, "branch name")}
              onRefreshGit={onRefreshGit}
              onOpenIssueDialog={onOpenIssueDialog}
            />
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

          {/* Linked / Detected Issues */}
          {visibleIssues.map((issue) => (
            <button
              key={issue.id}
              type="button"
              onClick={() => {
                if (issue.url) onOpenUrl(issue.url);
                else onOpenIssueDialog?.();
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

      {/* SECTION 3: Previous agents (ALL child/subagent threads including hidden Council delegates!) */}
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
              {parentThread && onNavigateThread ? (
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
                {childAgents.map((child) => (
                  <ChildAgentSummaryRow
                    key={child.id}
                    child={child}
                    isSelected={inspectedSubagentId === child.id}
                    onSelect={(split) => {
                      if (onSelectSubagent) onSelectSubagent(child.id, split);
                      else onNavigateThread?.(child.id, split);
                    }}
                  />
                ))}
                {childAgents.length === 0 && backgroundAgentsCount > 0 ? (
                  <li className="list-none px-2 py-1.5 text-xs text-muted-foreground">
                    {backgroundAgentsCount} background{" "}
                    {backgroundAgentsCount === 1 ? "agent" : "agents"} running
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

/**
 * 1-to-1 T3 Code Branch Search Popover (`Search refs...`) with `current`, `worktree`,
 * `remote`, or no label badges and keyboard navigation.
 */
function BranchSearchPopover({
  branchName,
  isWorktree,
  ahead,
  behind,
  canSearchRefs,
  onListRefs,
  onSelectRef,
  onCopyBranch,
  onRefreshGit,
  onOpenIssueDialog,
}: {
  branchName: string;
  isWorktree: boolean;
  ahead: number;
  behind: number;
  canSearchRefs: boolean;
  onListRefs: () => Promise<GitRefItem[]>;
  onSelectRef: (ref: GitRefItem) => Promise<boolean>;
  onCopyBranch: () => void;
  onRefreshGit: () => void;
  onOpenIssueDialog?: () => void;
}) {
  const portalScopeProps = usePortalScopeProps();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [refs, setRefs] = useState<GitRefItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [highlightIdx, setHighlightIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) {
      setQuery("");
      setHighlightIdx(0);
      return;
    }
    const rafId = requestAnimationFrame(() => inputRef.current?.focus());
    if (canSearchRefs) {
      setLoading(true);
      void onListRefs()
        .then((list) => setRefs(list))
        .finally(() => setLoading(false));
    }
    return () => cancelAnimationFrame(rafId);
  }, [open, canSearchRefs, onListRefs]);

  const filteredRefs = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return refs;
    return refs.filter((r) => r.name.toLowerCase().includes(q));
  }, [refs, query]);

  useEffect(() => {
    setHighlightIdx(0);
  }, [query, filteredRefs.length]);

  const activateRef = async (ref: GitRefItem | undefined) => {
    if (!ref || switching) return;
    setSwitching(true);
    try {
      const ok = await onSelectRef(ref);
      if (ok) setOpen(false);
    } finally {
      setSwitching(false);
    }
  };

  const handleKeyDown = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setHighlightIdx((i) => (filteredRefs.length > 0 ? (i + 1) % filteredRefs.length : 0));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setHighlightIdx((i) =>
        filteredRefs.length > 0 ? (i - 1 + filteredRefs.length) % filteredRefs.length : 0,
      );
    } else if (e.key === "Enter") {
      e.preventDefault();
      void activateRef(filteredRefs[highlightIdx]);
    } else if (e.key === "Escape") {
      e.preventDefault();
      setOpen(false);
    }
  };

  return (
    <PopoverPrimitive.Root open={open} onOpenChange={setOpen}>
      <PopoverPrimitive.Trigger asChild>
        <button type="button" className={ROW_BASE}>
          {isWorktree ? (
            <FolderGit2Icon className={ROW_ICON} />
          ) : (
            <GitBranchIcon className={ROW_ICON} />
          )}
          <span className="min-w-0 flex-1 truncate">{branchName}</span>
          {ahead > 0 || behind > 0 ? (
            <span className="shrink-0 font-mono text-[11px] text-muted-foreground tabular-nums">
              {ahead > 0 ? `↑${ahead}` : ""}
              {ahead > 0 && behind > 0 ? " " : ""}
              {behind > 0 ? `↓${behind}` : ""}
            </span>
          ) : null}
          <ChevronDownIcon className="size-4 shrink-0 text-muted-foreground" />
        </button>
      </PopoverPrimitive.Trigger>
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content
          {...portalScopeProps}
          side="bottom"
          align="end"
          sideOffset={6}
          collisionPadding={12}
          className="z-50 w-72 overflow-hidden rounded-xl border border-border bg-popover text-popover-foreground shadow-xl outline-none"
        >
          {canSearchRefs ? (
            <>
              <div className="border-b border-border/70 p-2">
                <div className="relative">
                  <SearchIcon className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
                  <input
                    ref={inputRef}
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    onKeyDown={handleKeyDown}
                    placeholder="Search refs..."
                    aria-label="Search git refs"
                    className="h-8 w-full rounded-lg border border-input bg-background pl-8 pr-2.5 text-xs text-foreground outline-none placeholder:text-muted-foreground focus-visible:ring-1 focus-visible:ring-ring"
                  />
                </div>
              </div>
              <div className="max-h-56 overflow-y-auto p-1">
                {loading && refs.length === 0 ? (
                  <p className="px-2 py-4 text-center text-xs text-muted-foreground">
                    Loading refs…
                  </p>
                ) : filteredRefs.length === 0 ? (
                  <p className="px-2 py-4 text-center text-xs text-muted-foreground">
                    No refs found.
                  </p>
                ) : (
                  filteredRefs.map((ref, idx) => {
                    const badge = ref.isCurrent
                      ? "current"
                      : ref.isWorktree
                        ? "worktree"
                        : ref.isRemote
                          ? "remote"
                          : null;
                    const highlighted = idx === highlightIdx;
                    return (
                      <button
                        key={ref.name}
                        type="button"
                        disabled={switching}
                        onMouseEnter={() => setHighlightIdx(idx)}
                        onClick={() => void activateRef(ref)}
                        title={
                          ref.isWorktree && ref.worktreePath
                            ? `${ref.name} (worktree: ${ref.worktreePath})`
                            : ref.name
                        }
                        className={cn(
                          "flex h-7 w-full cursor-pointer items-center justify-between gap-2 rounded-md px-2 text-left text-xs transition-colors outline-none",
                          highlighted
                            ? "bg-accent text-accent-foreground"
                            : "text-popover-foreground hover:bg-accent hover:text-accent-foreground",
                        )}
                      >
                        <span className="min-w-0 flex-1 truncate font-medium">{ref.name}</span>
                        {badge ? (
                          <span className="shrink-0 text-[11px] font-normal text-muted-foreground/70">
                            {badge}
                          </span>
                        ) : null}
                      </button>
                    );
                  })
                )}
              </div>
            </>
          ) : null}

          <div className="flex items-center gap-1 border-t border-border/70 p-1">
            <button
              type="button"
              onClick={() => {
                onCopyBranch();
                setOpen(false);
              }}
              className="flex flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-md px-2 py-1 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            >
              <CopyIcon className="size-3" />
              <span>Copy</span>
            </button>
            {canSearchRefs ? (
              <button
                type="button"
                onClick={() => {
                  onRefreshGit();
                  setOpen(false);
                }}
                className="flex flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-md px-2 py-1 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
              >
                <RefreshCwIcon className="size-3" />
                <span>Refresh</span>
              </button>
            ) : null}
            {onOpenIssueDialog ? (
              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  onOpenIssueDialog();
                }}
                className="flex flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-md px-2 py-1 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
              >
                <PlusIcon className="size-3" />
                <span>Issue</span>
              </button>
            ) : null}
          </div>
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  );
}

function ChildAgentSummaryRow({
  child,
  isSelected,
  onSelect,
}: {
  child: ChildAgentSummary;
  isSelected?: boolean;
  onSelect: (split: boolean) => void;
}) {
  const working = isChildAgentWorking(child);
  const needsInput = child.hasPendingInteraction;
  const failed = child.runtimeStatus === "error" || child.status === "failed";
  const done = child.isUnread && !working && !failed;

  return (
    <li className="list-none">
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onSelect(e.metaKey || e.ctrlKey);
        }}
        className={cn(
          "flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors",
          isSelected ? "bg-accent text-accent-foreground" : ROW_HOVER,
        )}
      >
        <span className="shrink-0">
          {needsInput ? (
            <MessageCircleQuestionIcon className="size-3.5 text-indigo-600 dark:text-indigo-300" />
          ) : failed ? (
            <CircleAlertIcon className="size-3.5 text-destructive" />
          ) : working ? (
            <CircleDashedIcon className="size-3.5 animate-spin text-sky-600 dark:text-sky-400" />
          ) : done ? (
            <CircleCheckIcon className="size-3.5 text-emerald-600 dark:text-emerald-400" />
          ) : (
            <BotIcon className="size-3.5 text-muted-foreground" />
          )}
        </span>
        <span className="min-w-0 flex-1 truncate font-medium text-foreground/90">
          {child.title}
        </span>
        <span
          className={cn(
            "shrink-0 text-[11px]",
            failed
              ? "text-destructive"
              : working
                ? "text-sky-500 dark:text-sky-400"
                : needsInput
                  ? "text-amber-500 dark:text-amber-400"
                  : "text-muted-foreground/75",
          )}
        >
          {needsInput
            ? "Input"
            : failed
              ? "Failed"
              : working
                ? "Working"
                : child.isArchived
                  ? "Archived"
                  : "Done"}
        </span>
      </button>
    </li>
  );
}

/**
 * Floating side menu popup anchored to the LEFT of the Thread Details card when a user
 * clicks a subagent inside "Previous agents" — renders Cloudroom's native `ThreadChat`
 * so Markdown, code blocks, file links, tool calls, and live streaming match a main thread 1:1
 * without ever replacing the main thread!
 */
function SubagentSidePopup({
  subagentId,
  child,
  top,
  anchorRight,
  maxHeight,
  onClose,
  onOpenSplit,
  onOpenFull,
}: {
  subagentId: string;
  child: ChildAgentSummary | null;
  top: number;
  anchorRight: number;
  maxHeight: number;
  onClose: () => void;
  onOpenSplit: (id: string) => void;
  onOpenFull: (id: string) => void;
}) {
  const portalScopeProps = usePortalScopeProps();

  // Close cleanly on Escape key unless the user is typing inside the embedded composer/input.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "TEXTAREA" ||
          target.tagName === "INPUT" ||
          target.isContentEditable)
      ) {
        return;
      }
      onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  if (typeof document === "undefined") return null;

  const isWorking = child ? isChildAgentWorking(child) : false;
  const isFailed = child ? child.runtimeStatus === "error" || child.status === "failed" : false;
  const needsInput = child?.hasPendingInteraction === true;

  const clampedRight = Math.min(anchorRight, Math.max(12, window.innerWidth - 380));
  const popupWidth = Math.min(560, Math.max(360, window.innerWidth - clampedRight - 20));
  const popupHeight = Math.max(360, Math.min(maxHeight, window.innerHeight - top - 24));

  return createPortal(
    <section
      {...portalScopeProps}
      data-room-portaled-overlay=""
      aria-label={child ? `Subagent: ${child.title}` : "Subagent thread"}
      style={{
        position: "fixed",
        top,
        right: clampedRight,
        width: popupWidth,
        height: popupHeight,
      }}
      className="z-40 flex flex-col overflow-hidden rounded-2xl border border-border/80 bg-popover/98 text-popover-foreground shadow-2xl backdrop-blur-md"
    >
      {/* Header */}
      <div className="flex shrink-0 items-center gap-2 border-b border-border/70 px-3 py-2.5">
        <span className="shrink-0">
          {needsInput ? (
            <MessageCircleQuestionIcon className="size-4 text-indigo-600 dark:text-indigo-300" />
          ) : isFailed ? (
            <CircleAlertIcon className="size-4 text-destructive" />
          ) : isWorking ? (
            <CircleDashedIcon className="size-4 animate-spin text-sky-500" />
          ) : (
            <BotIcon className="size-4 text-muted-foreground" />
          )}
        </span>
        <div className="min-w-0 flex-1">
          <div className="truncate text-xs font-semibold text-foreground">
            {child?.title ?? "Subagent thread"}
          </div>
          {child ? (
            <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-muted-foreground">
              <span className="truncate">{child.providerId}</span>
              <span>·</span>
              <span
                className={cn(
                  isFailed
                    ? "text-destructive"
                    : isWorking
                      ? "text-sky-500 dark:text-sky-400"
                      : needsInput
                        ? "text-amber-500 dark:text-amber-400"
                        : "text-emerald-500 dark:text-emerald-400",
                )}
              >
                {needsInput ? "Input" : isFailed ? "Failed" : isWorking ? "Working" : "Done"}
              </span>
            </div>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          <button
            type="button"
            title="Open in split pane"
            aria-label="Open subagent in split pane"
            onClick={() => onOpenSplit(subagentId)}
            className="inline-flex size-6 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            <Columns2Icon className="size-3.5" />
          </button>
          <button
            type="button"
            title="Open full thread"
            aria-label="Open full subagent thread"
            onClick={() => onOpenFull(subagentId)}
            className="inline-flex size-6 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            <ExternalLinkIcon className="size-3.5" />
          </button>
          <button
            type="button"
            title="Close"
            aria-label="Close subagent preview"
            onClick={onClose}
            className="inline-flex size-6 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            <XIcon className="size-3.5" />
          </button>
        </div>
      </div>

      {/* Native Cloudroom ThreadChat — exact 1:1 Markdown, code blocks, links, tool rows & streaming */}
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background">
        <ThreadChat
          key={subagentId}
          threadId={subagentId}
          variant="compact"
          layout="contained"
          className="min-h-0 flex-1"
        />
      </div>
    </section>,
    document.body,
  );
}

/**
 * Need-to-know T3 Thread Details card for the New Thread compose page (`T3ComposePage`).
 *
 * - On "No project" or non-git folders: shows ONLY Section 1 (Machine + Open in VS Code + Add project script),
 *   with ZERO Git section and ZERO Previous agents section.
 * - Once a project WITH a git repository is selected: adds Section 2 (Branch search, Commit, Changes),
 *   still with ZERO Previous agents section (since no subagents exist yet).
 * - Automatically collapses into a top-right "Thread details" button whenever the compose area
 *   is narrower than 1140px or Cloudroom's right side panel is open.
 */
export function ComposeDetailsFloat({
  projectId,
  containerRef,
}: {
  projectId: string | null;
  containerRef: React.RefObject<HTMLDivElement | null>;
}) {
  const { values: settingsValues } = useSettings();
  const store = useT3InboxStore();
  const rpc = useRpc<typeof t3InboxRpcContract>();
  const navigate = useRoomNavigate();
  const portalScopeProps = usePortalScopeProps();

  const showThreadDetailsCard = settingsValues?.showThreadDetailsCard !== false;
  const [inlineOpen, setInlineOpen] = useState<boolean>(readStoredInlineOpen);
  const [popoverOpen, setPopoverOpen] = useState(false);
  const [preferredTarget, setPreferredTarget] = useState<PreferredOpenTarget>(readPreferredOpenTarget);
  const [canFloatInline, setCanFloatInline] = useState(false);

  useLayoutEffect(() => {
    const el = containerRef.current;
    if (!showThreadDetailsCard || !el || typeof window === "undefined") {
      setCanFloatInline(false);
      return undefined;
    }

    let disposed = false;
    let rafId: number | null = null;
    let interactionTimerId: number | null = null;
    const measure = () => {
      rafId = null;
      if (disposed || !el.isConnected) return;
      const rect = el.getBoundingClientRect();
      const sidePanelOpen = isCloudroomRightPanelOpen(null);
      const next = !sidePanelOpen && rect.width >= MIN_INLINE_PANE_WIDTH && rect.height >= MIN_INLINE_PANE_HEIGHT;
      setCanFloatInline((prev) => (prev === next ? prev : next));
    };
    const schedule = () => {
      if (disposed || rafId !== null) return;
      rafId = requestAnimationFrame(measure);
    };
    const scheduleDelayed = () => {
      if (disposed) return;
      schedule();
      if (interactionTimerId !== null) window.clearTimeout(interactionTimerId);
      interactionTimerId = window.setTimeout(() => {
        interactionTimerId = null;
        schedule();
      }, 280);
    };
    const handleClick = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target?.closest("button, a, [role='tab'], [role='menuitem']")) return;
      scheduleDelayed();
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (!e.metaKey && !e.ctrlKey && e.key !== "Escape") return;
      scheduleDelayed();
    };

    measure();
    const ro = new ResizeObserver(schedule);
    ro.observe(el);
    window.addEventListener("resize", schedule);
    document.addEventListener("click", handleClick, { capture: true });
    window.addEventListener("keydown", handleKeyDown, { capture: true });
    return () => {
      disposed = true;
      if (rafId !== null) cancelAnimationFrame(rafId);
      if (interactionTimerId !== null) window.clearTimeout(interactionTimerId);
      ro.disconnect();
      window.removeEventListener("resize", schedule);
      document.removeEventListener("click", handleClick, { capture: true });
      window.removeEventListener("keydown", handleKeyDown, { capture: true });
    };
  }, [containerRef, showThreadDetailsCard]);

  const mode = canFloatInline ? "inline" : "popover";
  useLayoutEffect(() => {
    if (mode === "inline" && popoverOpen) setPopoverOpen(false);
  }, [mode, popoverOpen]);

  const [gitDetails, setGitDetails] = useState<ThreadGitDetails | null>(null);
  const [gitLoading, setGitLoading] = useState(false);
  const reqSeqRef = useRef(0);

  const fetchProjectDetails = useCallback(
    async (force = false) => {
      const seq = ++reqSeqRef.current;
      if (!projectId) {
        setGitDetails(null);
        setGitLoading(false);
        return;
      }
      setGitLoading(true);
      try {
        const res = await rpc.call("getThreadGitDetails", { projectId, force });
        if (reqSeqRef.current === seq) setGitDetails(res);
      } catch {
        // Keep prior snapshot on transient error.
      } finally {
        if (reqSeqRef.current === seq) setGitLoading(false);
      }
    },
    [rpc, projectId],
  );

  useEffect(() => {
    reqSeqRef.current += 1;
    setGitDetails(null);
    setGitLoading(false);
    if (projectId) void fetchProjectDetails(false);
  }, [projectId, fetchProjectDetails]);

  const localHost = useMemo(
    () => store.hosts.find((h) => h.isLocal && !h.isCloud) ?? store.hosts[0] ?? null,
    [store.hosts],
  );

  const hostMeta = useMemo(
    () => ({
      name: gitDetails?.hostName ?? localHost?.name ?? "This Mac",
      kind: (gitDetails?.hostKind ?? localHost?.kind ?? "laptop") as HostMachineKind,
      isLocal: gitDetails ? gitDetails.isLocal : localHost ? localHost.isLocal : true,
      isCloud: localHost ? localHost.isCloud : false,
    }),
    [gitDetails, localHost],
  );

  const workspacePath = projectId ? gitDetails?.workspacePath ?? null : null;
  const projectScripts = projectId
    ? store.projectScriptsByProjectId.get(projectId) ?? EMPTY_SCRIPTS
    : EMPTY_SCRIPTS;

  const handleOpenIn = useCallback(
    async (target: OpenInAppTarget, remember = false) => {
      if (!projectId) return;
      if (remember && (target === "vscode" || target === "cursor" || target === "finder")) {
        setPreferredTarget(target);
        writePreferredOpenTarget(target);
      }
      try {
        await rpc.call("openInApp", { projectId, app: target });
      } catch (err) {
        toast.error(err instanceof Error ? err.message : `Could not open in ${target}`);
      }
    },
    [rpc, projectId],
  );

  const handleCopyText = useCallback((value: string, label: string) => {
    void navigator.clipboard?.writeText(value).then(
      () => toast.success(`Copied ${label}`),
      () => toast.error(`Could not copy ${label}`),
    );
  }, []);

  const handleListRefs = useCallback(async (): Promise<GitRefItem[]> => {
    if (!projectId) return [];
    try {
      const res = await rpc.call("listGitRefs", { projectId });
      return res.refs;
    } catch {
      return [];
    }
  }, [rpc, projectId]);

  const handleCheckoutRef = useCallback(
    async (ref: GitRefItem): Promise<boolean> => {
      if (!projectId || ref.isCurrent) return true;
      if (ref.isWorktree) {
        toast.message(`“${ref.name}” is checked out in another worktree`, {
          description: ref.worktreePath ?? undefined,
        });
        return false;
      }
      try {
        const res = await rpc.call("checkoutGitRef", {
          projectId,
          name: ref.name,
          isRemote: ref.isRemote,
        });
        toast.success(`Switched to ${res.branch}`);
        void fetchProjectDetails(true);
        return true;
      } catch (err) {
        toast.error(err instanceof Error ? err.message : `Could not switch to ${ref.name}`);
        return false;
      }
    },
    [rpc, projectId, fetchProjectDetails],
  );

  const handleCommit = useCallback(
    async (message: string, push: boolean) => {
      if (!projectId) return false;
      try {
        const shownPaths = gitDetails?.files.map((f) => f.path);
        const res = await rpc.call("gitCommit", {
          projectId,
          message,
          push,
          ...(shownPaths && shownPaths.length > 0 ? { paths: shownPaths } : {}),
        });
        if (push && res.committed && !res.pushed) toast.error(res.summary);
        else toast.success(res.summary);
        void fetchProjectDetails(true);
        return res.committed;
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "Git commit failed");
        return false;
      }
    },
    [rpc, projectId, gitDetails?.files, fetchProjectDetails],
  );

  const handleOpenChangedFile = useCallback(
    (relPath: string) => {
      const root = gitDetails?.repoRoot ?? workspacePath;
      if (localHost?.id && root) {
        navigate.experimental_openFilePreview({
          target: { kind: "host", hostId: localHost.id, path: `${root.replace(/\/+$/u, "")}/${relPath}` },
          location: null,
        });
      }
    },
    [gitDetails?.repoRoot, workspacePath, localHost?.id, navigate],
  );

  if (!showThreadDetailsCard) return null;

  const cardBody = (
    <ThreadDetailsCardBody
      key={projectId ?? "__no_project__"}
      thread={null}
      projectIsPersonal={projectId === null}
      hostMeta={hostMeta}
      workspacePath={workspacePath}
      preferredTarget={preferredTarget}
      gitDetails={gitDetails}
      gitLoading={gitLoading}
      pullRequest={null}
      allIssues={EMPTY_ISSUES}
      projectScripts={projectScripts}
      childAgents={EMPTY_CHILDREN}
      parentThread={null}
      inspectedSubagentId={null}
      failedChildCount={0}
      workingChildCount={0}
      inputChildCount={0}
      onOpenIn={handleOpenIn}
      onCopyText={handleCopyText}
      onRefreshGit={() => void fetchProjectDetails(true)}
      onListRefs={handleListRefs}
      onCheckoutRef={handleCheckoutRef}
      onCommit={handleCommit}
      onOpenChangedFile={handleOpenChangedFile}
      onOpenUrl={(url) => navigate.openUrl(url)}
      onAddScript={
        projectId
          ? async (name, command) => {
              const created = await store.addProjectScript({ projectId, name, command });
              return created !== null;
            }
          : undefined
      }
      onDeleteScript={projectId ? (id) => store.deleteProjectScript(id, projectId) : undefined}
    />
  );

  if (mode === "inline") {
    return (
      <>
        <button
          type="button"
          onClick={() =>
            setInlineOpen((prev) => {
              const next = !prev;
              writeStoredInlineOpen(next);
              return next;
            })
          }
          aria-label="Thread details"
          aria-pressed={inlineOpen}
          title={inlineOpen ? "Hide thread details" : "Show thread details"}
          className={cn(
            "absolute right-3 top-3 z-20 inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-md border text-xs transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring",
            inlineOpen
              ? "border-border bg-accent text-foreground shadow-2xs"
              : "border-transparent text-muted-foreground hover:bg-accent hover:text-foreground",
          )}
        >
          <SquareMenuIcon className="size-3.5" />
        </button>

        {inlineOpen ? (
          <aside
            aria-label="Thread details"
            className="absolute right-3 top-12 z-20 overflow-hidden rounded-2xl border border-border/80 bg-popover/95 text-popover-foreground shadow-2xl backdrop-blur-md"
            style={{ width: CARD_WIDTH, maxHeight: "calc(100% - 64px)" }}
          >
            <div className="max-h-full overflow-y-auto">{cardBody}</div>
          </aside>
        ) : null}
      </>
    );
  }

  return (
    <div className="absolute right-3 top-3 z-20">
      <PopoverPrimitive.Root open={popoverOpen} onOpenChange={setPopoverOpen}>
        <PopoverPrimitive.Trigger asChild>
          <button
            type="button"
            aria-label="Thread details"
            className={cn(
              "inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md border px-2.5 text-xs font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring",
              popoverOpen
                ? "border-border bg-accent text-foreground"
                : "border-border/75 bg-card/80 text-foreground/85 hover:bg-accent hover:text-foreground",
            )}
          >
            <SquareMenuIcon className="size-3.5 shrink-0" />
            <span>Thread details</span>
          </button>
        </PopoverPrimitive.Trigger>
        <PopoverPrimitive.Portal>
          <PopoverPrimitive.Content
            {...portalScopeProps}
            side="bottom"
            align="end"
            sideOffset={8}
            collisionPadding={12}
            className="z-50 overflow-hidden rounded-2xl border border-border/80 bg-popover/95 text-popover-foreground shadow-2xl backdrop-blur-md outline-none"
            style={{ width: CARD_WIDTH, maxHeight: "min(calc(100dvh - 6rem), 680px)" }}
          >
            <div className="max-h-[min(calc(100dvh-6rem),680px)] overflow-y-auto">{cardBody}</div>
          </PopoverPrimitive.Content>
        </PopoverPrimitive.Portal>
      </PopoverPrimitive.Root>
    </div>
  );
}
