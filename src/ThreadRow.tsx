import {
  memo,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
  type MouseEvent,
} from "react";
import * as ContextMenu from "@radix-ui/react-context-menu";
import * as HoverCardPrimitive from "@radix-ui/react-hover-card";
import * as PopoverPrimitive from "@radix-ui/react-popover";
import { toast } from "sonner";
import {
  experimental_ProviderIcon as ProviderIcon,
  experimental_useSidebarThreadPullRequest as useSidebarThreadPullRequest,
  experimental_useSidebarThreadSplit as useSidebarThreadSplit,
  ThreadTitle,
  useRoomNavigate,
  useSdk,
  useSidebarThreadDraft,
  useSidebarThreadRowStatus,
  useSidebarThreadShortcut,
  type ExperimentalProviderIconProps,
  type PluginSidebarProject,
  type PluginSidebarPullRequest,
  type PluginSidebarThread,
} from "@cloudroom-dev/plugin-sdk/app";
import { cn } from "@/lib/utils";
import { usePortalScopeProps } from "../lib/portal-scope";
import {
  AlarmClockIcon,
  AlarmClockOffIcon,
  BotIcon,
  CheckIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  CircleDashedIcon,
  CircleDotDashedIcon,
  CloudIcon,
  FolderGit2Icon,
  GitBranchIcon,
  GitMergeIcon,
  GitPullRequestClosedIcon,
  GitPullRequestDraftIcon,
  GitPullRequestIcon,
  LaptopIcon,
  LinuxIcon,
  MessageCircleQuestionIcon,
  MonitorIcon,
  PinIcon,
  PinOffIcon,
  ServerIcon,
  SquarePenIcon,
  TerminalIcon,
  TriangleAlertIcon,
  Undo2Icon,
  UnplugIcon,
  XIcon,
} from "./lucide-icons";
import { ChildThreadRow } from "./HeaderChips";
import { IssueStateIcon } from "./IssueDialog";
import { ProjectMark } from "./project-icon";
import { SnoozePopoverButton } from "./SnoozeControls";
import { T3ThreadContextMenu } from "./ThreadContextMenu";
import {
  canParkThread,
  isThreadWorking,
  resolveRowStatus,
  resolveUnseenWokeAt,
  shouldRecedeRow,
  threadDisplayTitle,
  type T3RowStatusKind,
} from "./inbox-model";
import {
  formatCompactRelativeTime,
  formatWorkingDuration,
  snoozeWakeLabel,
} from "./snooze";
import {
  discardNewThreadDraft,
  discardThreadDraft,
  formatDraftPreview,
  generateDraftId,
  parkComposeDraft,
  useHasThreadDraft,
  type SavedNewThreadDraft,
} from "./draft-store";
import { useMinuteNow } from "./use-t3-inbox-store";
import {
  classifyHostMachine,
  detectIssueKeysFromText,
  type HostMachineKind,
  type HostSummary,
  type ProjectIconConfig,
  type ThreadIssueRecord,
  type ThreadLifecycleRecord,
} from "./shared";

// Exact T3 Code subtle warm yellow draft surface (bg-warning/4 hover:bg-warning/8) — no heavy ring.
const DRAFT_SURFACE_CLASS =
  "bg-amber-500/[0.05] hover:bg-amber-500/[0.09] dark:bg-amber-400/[0.06] dark:hover:bg-amber-400/[0.11]";
const DRAFT_PEN_CLASS = "size-3 shrink-0 text-amber-600 dark:text-amber-400";

// Single shared 1-second clock for all WorkingTimer instances (avoids one setInterval per row).
let secondNow = Date.now();
const secondListeners = new Set<() => void>();
let secondInterval: ReturnType<typeof setInterval> | null = null;

function subscribeSecondTick(listener: () => void) {
  secondListeners.add(listener);
  if (secondInterval === null && typeof window !== "undefined") {
    secondInterval = setInterval(() => {
      secondNow = Date.now();
      for (const l of secondListeners) l();
    }, 1000);
  }
  return () => {
    secondListeners.delete(listener);
    if (secondListeners.size === 0 && secondInterval !== null) {
      clearInterval(secondInterval);
      secondInterval = null;
    }
  };
}

function getSecondSnapshot() {
  return secondNow;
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

function resolveEnvironmentBadge(
  thread: PluginSidebarThread,
  hostsById: ReadonlyMap<string, HostSummary>,
  showHostName: boolean,
): { kind: HostMachineKind; label: string; isCloud: boolean } | null {
  const hostId = thread.host?.id ?? null;
  const hostInfo = hostId ? hostsById.get(hostId) ?? null : null;

  if (hostInfo) {
    const scopeWord = hostInfo.isCloud ? "Cloud" : hostInfo.isLocal ? "Local" : "Remote";
    const label =
      showHostName && hostInfo.name && hostInfo.name.toLowerCase() !== scopeWord.toLowerCase()
        ? `${scopeWord} · ${hostInfo.name}`
        : scopeWord;
    return { kind: hostInfo.kind, label, isCloud: hostInfo.isCloud };
  }

  if (thread.host?.name) {
    const classified = classifyHostMachine({
      id: thread.host.id,
      name: thread.host.name,
      machineProviderId: thread.environment?.providerId ?? null,
    });
    const scopeWord = classified.isCloud ? "Cloud" : classified.isLocal ? "Local" : "Remote";
    const label =
      showHostName && thread.host.name.toLowerCase() !== scopeWord.toLowerCase()
        ? `${scopeWord} · ${thread.host.name}`
        : scopeWord;
    return { kind: classified.kind, label, isCloud: classified.isCloud };
  }

  if (thread.environment?.name) {
    const isCloud = thread.environment.name.toLowerCase().includes("cloud");
    return {
      kind: isCloud ? "cloud" : "laptop",
      label: isCloud ? "Cloud" : `Local · ${thread.environment.name}`,
      isCloud,
    };
  }

  return null;
}

function WorkingTimer({ startedAt }: { startedAt: number }) {
  const now = useSyncExternalStore(subscribeSecondTick, getSecondSnapshot, getSecondSnapshot);
  return <span className="tabular-nums">{formatWorkingDuration(now - startedAt)}</span>;
}

function CompactRelativeTime({ timestamp }: { timestamp: number }) {
  const now = useMinuteNow();
  return <>{formatCompactRelativeTime(timestamp, now)}</>;
}

function SnoozeWakeTime({ wakeUntil }: { wakeUntil: number }) {
  const now = useMinuteNow();
  return <>{snoozeWakeLabel(wakeUntil, now)}</>;
}

function StatusGlyph({ kind, className }: { kind: T3RowStatusKind; className?: string }) {
  switch (kind) {
    case "input":
    case "approval":
      return <MessageCircleQuestionIcon aria-hidden className={cn("shrink-0", className)} />;
    case "failed":
      return <CircleAlertIcon aria-hidden className={cn("shrink-0", className)} />;
    case "connecting":
      return <UnplugIcon aria-hidden className={cn("shrink-0", className)} />;
    case "preparing":
    case "working":
      return <CircleDashedIcon aria-hidden className={cn("shrink-0 animate-spin", className)} />;
    case "waiting":
      return <CircleDotDashedIcon aria-hidden className={cn("shrink-0", className)} />;
    case "woke":
      return <AlarmClockIcon aria-hidden className={cn("shrink-0", className)} />;
    case "done":
      return <CircleCheckIcon aria-hidden className={cn("shrink-0", className)} />;
    default:
      return null;
  }
}

function statusToneClass(kind: T3RowStatusKind): string {
  switch (kind) {
    case "input":
    case "approval":
      return "text-indigo-600 dark:text-indigo-300";
    case "failed":
      return "text-destructive";
    case "preparing":
    case "working":
      return "text-sky-600 dark:text-sky-400";
    case "woke":
      return "text-amber-600 dark:text-amber-400";
    case "done":
      return "text-emerald-600 dark:text-emerald-400";
    case "waiting":
    case "connecting":
    default:
      return "text-muted-foreground";
  }
}

function pullRequestPresentation(pr: PluginSidebarPullRequest) {
  if (pr.state === "merged") {
    return {
      Icon: GitMergeIcon,
      className: "text-violet-600 dark:text-violet-300/90",
      label: "Merged",
    };
  }
  if (pr.state === "closed") {
    return {
      Icon: GitPullRequestClosedIcon,
      className: "text-red-600 dark:text-red-300/90",
      label: "Closed",
    };
  }
  if (pr.state === "draft") {
    return {
      Icon: GitPullRequestDraftIcon,
      className: "text-zinc-500 dark:text-zinc-400/80",
      label: "Draft",
    };
  }
  if (pr.attention === "conflicts") {
    return {
      Icon: TriangleAlertIcon,
      className: "text-amber-600 dark:text-amber-300",
      label: "Conflicts",
    };
  }
  if (pr.attention === "checks_failed" || pr.attention === "changes_requested") {
    return {
      Icon: GitPullRequestIcon,
      className: "text-red-600 dark:text-red-300/90",
      label: pr.attention === "checks_failed" ? "Checks failed" : "Changes requested",
    };
  }
  return {
    Icon: GitPullRequestIcon,
    className: "text-emerald-600 dark:text-emerald-300/90",
    label: pr.attention === "ready_to_merge" ? "Ready to merge" : "Open",
  };
}

function InlineRenameInput({
  initialTitle,
  onCommit,
  onCancel,
}: {
  initialTitle: string;
  onCommit: (next: string) => void;
  onCancel: () => void;
}) {
  const [value, setValue] = useState(initialTitle);
  const doneRef = useRef(false);

  const commit = () => {
    if (doneRef.current) return;
    doneRef.current = true;
    const trimmed = value.trim();
    if (trimmed && trimmed !== initialTitle) onCommit(trimmed);
    else onCancel();
  };

  return (
    <input
      autoFocus
      value={value}
      aria-label="Rename thread"
      onChange={(e) => setValue(e.target.value)}
      onFocus={(e) => e.currentTarget.select()}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onBlur={commit}
      onKeyDown={(e: KeyboardEvent<HTMLInputElement>) => {
        e.stopPropagation();
        if (e.key === "Enter") {
          e.preventDefault();
          commit();
        } else if (e.key === "Escape") {
          e.preventDefault();
          doneRef.current = true;
          onCancel();
        }
      }}
      className="h-5 min-w-0 flex-1 rounded-sm bg-card px-1 text-sm font-medium text-card-foreground outline-none ring-1 ring-inset ring-ring"
    />
  );
}

/**
 * Exact T3 Code yellow unfinished new-thread draft block at the top of the sidebar.
 * Supports multiple independent drafts while keeping New Thread blank!
 */
export function SidebarDraftBlock({
  drafts,
  activeDraftId,
  projectsById,
  projectIconsById,
  faviconsByProjectId,
  onNavigate,
}: {
  drafts: readonly SavedNewThreadDraft[];
  activeDraftId: string | null;
  projectsById: ReadonlyMap<string, PluginSidebarProject>;
  projectIconsById: ReadonlyMap<string, ProjectIconConfig>;
  faviconsByProjectId: ReadonlyMap<string, string | null>;
  onNavigate: () => void;
}) {
  const navigate = useRoomNavigate();
  const portalScopeProps = usePortalScopeProps();

  // Exact T3 Code frozen arrival preview: when reopening an already-listed draft, freeze its
  // sidebar preview until leaving it so typing or temporarily clearing never flickers the row.
  const [frozenActive, setFrozenActive] = useState<{
    draftId: string;
    text: string;
    attachmentCount: number;
    projectId: string | null;
  } | null>(null);

  useEffect(() => {
    if (!activeDraftId) {
      setFrozenActive(null);
      return;
    }
    setFrozenActive((prev) => {
      if (prev && prev.draftId === activeDraftId) return prev;
      const match = drafts.find((d) => d.id === activeDraftId);
      if (!match) return null;
      return {
        draftId: match.id,
        text: match.text,
        attachmentCount: match.attachmentCount,
        projectId: match.projectId,
      };
    });
  }, [activeDraftId, drafts]);

  if (drafts.length === 0) return null;

  const openDraft = (draft: SavedNewThreadDraft) => {
    if (activeDraftId && activeDraftId !== draft.id) {
      parkComposeDraft(activeDraftId);
    }
    navigate.toPluginPanel("compose", { subPath: draft.id });
    onNavigate();
  };

  const handleDiscard = (draft: SavedNewThreadDraft) => {
    const wasActive = draft.id === activeDraftId;
    discardNewThreadDraft(draft.id);
    if (wasActive) {
      navigate.toPluginPanel("compose", { subPath: generateDraftId(), replace: true });
    }
  };

  return (
    <section aria-label="Unsent drafts" className="mb-1">
      <ul className="flex flex-col">
        {drafts.map((draft) => {
          const isEditing = draft.id === activeDraftId;
          const displayProjectId =
            isEditing && frozenActive?.draftId === draft.id
              ? frozenActive.projectId
              : draft.projectId;
          const displayText =
            isEditing && frozenActive?.draftId === draft.id ? frozenActive.text : draft.text;
          const displayAttachments =
            isEditing && frozenActive?.draftId === draft.id
              ? frozenActive.attachmentCount
              : draft.attachmentCount;
          const project = displayProjectId ? projectsById.get(displayProjectId) ?? null : null;
          const projectLabel = project && !project.isPersonal ? project.name : "No project";
          const preview = formatDraftPreview(displayText, displayAttachments);
          return (
            <ContextMenu.Root key={draft.id}>
              <ContextMenu.Trigger asChild>
                <li className="list-none py-0.5">
                  <div
                    role="button"
                    tabIndex={0}
                    aria-current={isEditing ? "page" : undefined}
                    onClick={() => openDraft(draft)}
                    onKeyDown={(e) => {
                      if ((e.target as HTMLElement).closest("button")) return;
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        openDraft(draft);
                      }
                    }}
                    className={cn(
                      "group/draft relative w-full cursor-pointer overflow-hidden rounded-md px-2.5 py-2 text-left transition-colors outline-none select-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                      isEditing
                        ? "bg-sidebar-accent text-sidebar-foreground ring-1 ring-inset ring-sidebar-border/60"
                        : DRAFT_SURFACE_CLASS,
                    )}
                  >
                    <div className="flex h-5 min-w-0 items-center gap-1.5">
                      <SquarePenIcon aria-hidden className={DRAFT_PEN_CLASS} />
                      {project && !project.isPersonal ? (
                        <ProjectMark
                          projectName={project.name}
                          iconConfig={displayProjectId ? projectIconsById.get(displayProjectId) ?? null : null}
                          faviconDataUrl={displayProjectId ? faviconsByProjectId.get(displayProjectId) ?? null : null}
                          className="size-4"
                        />
                      ) : null}
                      <span className="min-w-0 flex-1 truncate text-xs font-medium text-muted-foreground">
                        {projectLabel}
                      </span>
                      <button
                        type="button"
                        aria-label="Discard draft"
                        title="Discard draft"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleDiscard(draft);
                        }}
                        className="pointer-events-none ml-auto inline-flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground opacity-0 transition-opacity hover:bg-sidebar-accent hover:text-foreground focus-visible:pointer-events-auto focus-visible:opacity-100 group-hover/draft:pointer-events-auto group-hover/draft:opacity-100"
                      >
                        <XIcon className="size-3" />
                      </button>
                    </div>
                    <div className="mt-0.5 truncate text-sm font-medium text-foreground/90">
                      {preview}
                    </div>
                  </div>
                </li>
              </ContextMenu.Trigger>
              <ContextMenu.Portal>
                <ContextMenu.Content
                  {...portalScopeProps}
                  onContextMenu={(e) => e.stopPropagation()}
                  className="z-50 min-w-44 rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-lg outline-none"
                >
                  <ContextMenu.Item
                    onSelect={() => openDraft(draft)}
                    className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-xs outline-none select-none transition-colors hover:bg-accent hover:text-accent-foreground focus:bg-accent focus:text-accent-foreground data-[highlighted]:bg-accent data-[highlighted]:text-accent-foreground"
                  >
                    <SquarePenIcon className="size-3.5 text-muted-foreground" />
                    <span>Open draft</span>
                  </ContextMenu.Item>
                  <ContextMenu.Item
                    onSelect={() => handleDiscard(draft)}
                    className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-xs text-destructive outline-none select-none transition-colors hover:bg-destructive/12 focus:bg-destructive/12 data-[highlighted]:bg-destructive/12"
                  >
                    <XIcon className="size-3.5" />
                    <span>Discard draft</span>
                  </ContextMenu.Item>
                </ContextMenu.Content>
              </ContextMenu.Portal>
            </ContextMenu.Root>
          );
        })}
      </ul>
      <div aria-hidden className="mx-2 my-1.5 h-px bg-sidebar-border/60" />
    </section>
  );
}

export interface ThreadCardProps {
  thread: PluginSidebarThread;
  project: PluginSidebarProject | null;
  projectIconConfig: ProjectIconConfig | null;
  faviconDataUrl: string | null;
  hostsById: ReadonlyMap<string, HostSummary>;
  record: ThreadLifecycleRecord | undefined;
  manualIssues: readonly ThreadIssueRecord[];
  childThreads: readonly PluginSidebarThread[];
  provider: (ExperimentalProviderIconProps["provider"] & { displayName?: string }) | null;
  isActive: boolean;
  isScopedToProject: boolean;
  isRegeneratingTitle: boolean;
  showHostName: boolean;
  showBranchInSubtitle: boolean;
  autoSettleOnPrMerge: boolean;
  onNavigate: () => void;
  onSettle: (threadId: string) => void;
  onAutoSettleOnPrMerge: (threadId: string) => void;
  onUnsettle: (threadId: string) => void;
  onSetAutoSettleDisabled: (threadId: string, disabled: boolean) => void;
  onSnooze: (threadId: string, snoozedUntil: number) => void;
  onUnsnooze: (threadId: string) => void;
  onAcknowledgeWoke: (threadId: string, wokeAt: number) => void;
  onRegenerateTitle: (threadId: string) => Promise<string | null>;
  onRequestCustomSnooze: (threadId: string) => void;
  onRequestEditIssues: (threadId: string) => void;
  onRequestEditProjectIcon: (projectId: string) => void;
  onToggleProjectScope: (projectId: string) => void;
}

/**
 * Exact 1-to-1 T3 Code 3-line inbox card.
 */
export const ThreadCard = memo(function ThreadCard(props: ThreadCardProps) {
  const {
    thread,
    project,
    projectIconConfig,
    faviconDataUrl,
    hostsById,
    record,
    manualIssues,
    childThreads,
    provider,
    isActive,
    isScopedToProject,
    isRegeneratingTitle,
    showHostName,
    showBranchInSubtitle,
    autoSettleOnPrMerge,
    onNavigate,
    onSettle,
    onAutoSettleOnPrMerge,
    onUnsettle,
    onSetAutoSettleDisabled,
    onSnooze,
    onUnsnooze,
    onAcknowledgeWoke,
    onRegenerateTitle,
    onRequestCustomSnooze,
    onRequestEditIssues,
    onRequestEditProjectIcon,
    onToggleProjectScope,
  } = props;

  const navigate = useRoomNavigate();
  const sdk = useSdk();
  const portalScopeProps = usePortalScopeProps();
  const { splitProps, layout } = useSidebarThreadSplit(thread.id);
  const { pullRequest } = useSidebarThreadPullRequest(thread.id);
  const { hasUnsubmittedDraft } = useSidebarThreadDraft(thread.id);
  const hasPluginThreadDraft = useHasThreadDraft(thread.id);
  const pluginRowStatus = useSidebarThreadRowStatus(thread.id);
  const jumpShortcut = useSidebarThreadShortcut(thread.id);

  const [isRenaming, setIsRenaming] = useState(false);
  const [snoozeOpen, setSnoozeOpen] = useState(false);
  const [subagentsOpen, setSubagentsOpen] = useState(false);
  const [contextMenuOpen, setContextMenuOpen] = useState(false);

  const hasDraft = !isActive && layout === null && (hasUnsubmittedDraft || hasPluginThreadDraft);
  const statusNowMs = Date.now();
  const rowStatus = resolveRowStatus(thread, record, statusNowMs);
  const wokeAt = resolveUnseenWokeAt(thread, record, statusNowMs);
  const parkable = canParkThread(thread);
  const recede = shouldRecedeRow({ status: rowStatus.kind, isActive, hasDraft });
  const working = isThreadWorking(thread);
  const workingStartedAt = record?.workingStartedAt ?? thread.updatedAt;

  // Auto-settle when the thread's attached PR is merged (matching T3 Code!).
  const prMergedTriggeredRef = useRef<number | null>(null);
  useEffect(() => {
    if (!autoSettleOnPrMerge) return;
    if (!pullRequest || pullRequest.state !== "merged") return;
    if (prMergedTriggeredRef.current === pullRequest.number) return;
    if (record?.autoSettleDisabled || record?.settledAt !== null) return;
    if (thread.isPinned || working || !parkable) return;
    prMergedTriggeredRef.current = pullRequest.number;
    onAutoSettleOnPrMerge(thread.id);
  }, [
    autoSettleOnPrMerge,
    pullRequest,
    record?.autoSettleDisabled,
    record?.settledAt,
    thread.id,
    thread.isPinned,
    working,
    parkable,
    onAutoSettleOnPrMerge,
  ]);

  const allIssues = useMemo(() => {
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
        title: "Referenced in thread",
        url: null,
        state: "open",
        tracker: "linear",
        source: "detected",
        createdAt: thread.createdAt,
      });
    }
    return [...manualIssues, ...detected];
  }, [manualIssues, thread.displayTitle, thread.environment?.branchName, thread.id, thread.createdAt]);

  const envBadge = resolveEnvironmentBadge(thread, hostsById, showHostName);
  const totalSubagentCount = childThreads.length + thread.activity.backgroundAgents;
  const runningChildCount =
    childThreads.filter((c) => isThreadWorking(c)).length + thread.activity.backgroundAgents;
  const childNeedsInput = childThreads.some(
    (c) => c.hasPendingInteraction || c.indicator === "waiting-for-input",
  );

  const handleOpen = (event: MouseEvent) => {
    event.preventDefault();
    if (wokeAt !== null) {
      onAcknowledgeWoke(thread.id, wokeAt);
    }
    navigate.toThread(thread.id, { split: event.metaKey || event.ctrlKey });
    onNavigate();
  };

  const handleUnpin = (event: MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    void sdk.threads.unpin({ threadId: thread.id });
  };

  const handleRegenerateTitle = () => {
    void onRegenerateTitle(thread.id).then((next) => {
      if (next) toast.success(`Renamed to “${next}”`);
      else toast.error("Could not regenerate title");
    });
  };

  const prPres = pullRequest ? pullRequestPresentation(pullRequest) : null;
  const firstIssue = allIssues[0] ?? null;
  const providerRecord = provider ?? { id: thread.providerId };
  const providerDisplayName = provider?.displayName ?? thread.providerId;

  return (
    <T3ThreadContextMenu
      thread={thread}
      projectName={project?.name ?? null}
      record={record}
      nowMs={statusNowMs}
      disabled={isRenaming}
      isScopedToProject={isScopedToProject}
      isRegeneratingTitle={isRegeneratingTitle}
      onOpenChange={setContextMenuOpen}
      onStartRename={() => setIsRenaming(true)}
      onRegenerateTitle={handleRegenerateTitle}
      onSettle={() => onSettle(thread.id)}
      onUnsettle={() => onUnsettle(thread.id)}
      onSetAutoSettleDisabled={(disabled) => onSetAutoSettleDisabled(thread.id, disabled)}
      onSnooze={(until) => onSnooze(thread.id, until)}
      onUnsnooze={() => onUnsnooze(thread.id)}
      onRequestCustomSnooze={() => onRequestCustomSnooze(thread.id)}
      onRequestEditIssues={() => onRequestEditIssues(thread.id)}
      onRequestEditProjectIcon={() => onRequestEditProjectIcon(thread.projectId)}
      onToggleProjectScope={() => onToggleProjectScope(thread.projectId)}
    >
      <li className="list-none py-0.5 [content-visibility:auto] [contain-intrinsic-size:auto_76px]">
        <HoverCardPrimitive.Root openDelay={550} closeDelay={100}>
          <HoverCardPrimitive.Trigger asChild>
            <div
              onKeyDown={(e) => {
                if (e.key === "F2" && !isRenaming) {
                  e.preventDefault();
                  setIsRenaming(true);
                }
              }}
              className={cn(
                "group/card relative rounded-md px-2.5 py-2 transition-colors select-none",
                isActive
                  ? "bg-sidebar-accent text-sidebar-foreground ring-1 ring-inset ring-sidebar-border/60"
                  : contextMenuOpen
                    ? "bg-sidebar-accent/70 text-sidebar-foreground"
                    : hasDraft
                      ? DRAFT_SURFACE_CLASS
                      : layout !== null
                        ? "bg-sidebar-accent/35 hover:bg-sidebar-accent/65"
                        : "hover:bg-sidebar-accent/65",
                recede && working && "opacity-75 transition-opacity hover:opacity-100",
              )}
            >
              <a
                data-sidebar-thread-shortcut-target=""
                data-sidebar-thread-id={thread.id}
                href={thread.href}
                aria-label={threadDisplayTitle(thread)}
                aria-current={isActive ? "page" : undefined}
                aria-keyshortcuts={jumpShortcut?.ariaKeyshortcuts}
                {...splitProps}
                onClick={handleOpen}
                onDoubleClick={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setIsRenaming(true);
                }}
                className="absolute inset-0 cursor-pointer rounded-md outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              />

              {/* LINE 1: Project icon + Pin + Project Name | Status / Time / Hover Controls */}
              <div className="pointer-events-none relative flex h-5 min-w-0 items-center gap-1.5">
                {hasDraft ? (
                  <span title="Unsent draft" className="inline-flex shrink-0 items-center">
                    <SquarePenIcon aria-hidden className={DRAFT_PEN_CLASS} />
                  </span>
                ) : null}
                <ProjectMark
                  projectName={project?.name ?? null}
                  iconConfig={projectIconConfig}
                  faviconDataUrl={faviconDataUrl}
                  className="size-4"
                />
                {thread.isPinned ? (
                  <button
                    type="button"
                    aria-label="Unpin thread"
                    title="Unpin thread"
                    onClick={handleUnpin}
                    onPointerDown={(e) => e.stopPropagation()}
                    className="group/unpin pointer-events-auto inline-flex shrink-0 cursor-pointer items-center text-muted-foreground/70 hover:text-foreground"
                  >
                    <PinIcon className="size-3 group-hover/unpin:hidden" />
                    <PinOffIcon className="hidden size-3 group-hover/unpin:block" />
                  </button>
                ) : null}
                <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
                  {project?.name ?? "Personal"}
                </span>

                <span className="relative ml-auto flex h-5 shrink-0 items-center justify-end">
                  {jumpShortcut && !snoozeOpen ? (
                    <kbd className="rounded border border-border bg-background/90 px-1 py-0.5 font-mono text-[10px] font-medium text-foreground shadow-2xs">
                      {jumpShortcut.label}
                    </kbd>
                  ) : (
                    <>
                      <span
                        className={cn(
                          "flex items-center gap-1 text-xs tabular-nums transition-opacity",
                          (parkable || hasDraft) &&
                            "group-hover/card:opacity-0 group-has-[:focus-visible]/card:opacity-0",
                          snoozeOpen && "opacity-0",
                        )}
                      >
                        {pluginRowStatus ? (
                          <span className="inline-flex items-center gap-1 font-medium text-sky-600 dark:text-sky-400">
                            {pluginRowStatus.label}
                          </span>
                        ) : rowStatus.kind === "woke" && wokeAt !== null ? (
                          <button
                            type="button"
                            title="Dismiss Woke notification"
                            onClick={(e) => {
                              e.preventDefault();
                              e.stopPropagation();
                              onAcknowledgeWoke(thread.id, wokeAt);
                            }}
                            onPointerDown={(e) => e.stopPropagation()}
                            className="pointer-events-auto inline-flex cursor-pointer items-center gap-1 font-medium text-amber-600 hover:underline dark:text-amber-400"
                          >
                            <AlarmClockIcon className="size-3.5 shrink-0" />
                            <span>Woke</span>
                          </button>
                        ) : rowStatus.label ? (
                          <span
                            className={cn(
                              "inline-flex items-center gap-1 font-medium",
                              statusToneClass(rowStatus.kind),
                            )}
                          >
                            <StatusGlyph kind={rowStatus.kind} className="size-3.5" />
                            <span>{rowStatus.label}</span>
                            {rowStatus.kind === "working" || rowStatus.kind === "preparing" ? (
                              <WorkingTimer startedAt={workingStartedAt} />
                            ) : null}
                          </span>
                        ) : (
                          <span className="text-muted-foreground">
                            <CompactRelativeTime
                              timestamp={
                                record?.lastCompletedAt ??
                                Math.max(thread.createdAt, thread.latestAttentionAt)
                              }
                            />
                          </span>
                        )}
                      </span>

                      {parkable || hasDraft ? (
                        <span
                          className={cn(
                            "pointer-events-none absolute inset-y-0 right-0 flex items-center gap-0.5 opacity-0 transition-opacity has-[:focus-visible]:pointer-events-auto has-[:focus-visible]:static has-[:focus-visible]:opacity-100 group-hover/card:pointer-events-auto group-hover/card:static group-hover/card:opacity-100",
                            snoozeOpen && "pointer-events-auto static opacity-100",
                          )}
                        >
                          {hasDraft ? (
                            <button
                              type="button"
                              aria-label="Discard draft"
                              title="Discard draft"
                              onClick={(e) => {
                                e.preventDefault();
                                e.stopPropagation();
                                discardThreadDraft(thread.id);
                              }}
                              onPointerDown={(e) => e.stopPropagation()}
                              className="inline-flex h-5 cursor-pointer items-center rounded-md px-1 text-muted-foreground hover:bg-sidebar-accent hover:text-foreground"
                            >
                              <XIcon className="size-3.5" />
                            </button>
                          ) : null}
                          {parkable ? (
                            <>
                              <SnoozePopoverButton
                                open={snoozeOpen}
                                onOpenChange={setSnoozeOpen}
                                onSnooze={(until) => onSnooze(thread.id, until)}
                                onRequestCustom={() => onRequestCustomSnooze(thread.id)}
                              />
                              <button
                                type="button"
                                aria-label="Settle thread"
                                title="Settle thread"
                                onClick={(e) => {
                                  e.preventDefault();
                                  e.stopPropagation();
                                  onSettle(thread.id);
                                }}
                                onPointerDown={(e) => e.stopPropagation()}
                                className="inline-flex h-5 cursor-pointer items-center gap-0.5 rounded-md px-1 text-xs font-medium text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-foreground"
                              >
                                <CheckIcon className="size-3.5" />
                                <span>Settle</span>
                              </button>
                            </>
                          ) : null}
                        </span>
                      ) : null}
                    </>
                  )}
                </span>
              </div>

              {/* LINE 2: Thread Title (or inline rename input / regenerating shimmer) */}
              <div className="pointer-events-none relative mt-0.5 flex h-5 min-w-0 items-center">
                {isRenaming ? (
                  <div className="pointer-events-auto flex min-w-0 flex-1">
                    <InlineRenameInput
                      initialTitle={threadDisplayTitle(thread)}
                      onCommit={(nextTitle) => {
                        setIsRenaming(false);
                        void sdk.threads.update({ threadId: thread.id, title: nextTitle });
                      }}
                      onCancel={() => setIsRenaming(false)}
                    />
                  </div>
                ) : (
                  <span
                    className={cn(
                      "min-w-0 flex-1 truncate text-sm transition-colors",
                      isRegeneratingTitle
                        ? "animate-pulse font-medium text-muted-foreground"
                        : recede
                          ? "font-normal text-sidebar-foreground/75 group-hover/card:text-sidebar-foreground"
                          : "font-medium text-sidebar-foreground",
                    )}
                  >
                    <ThreadTitle threadId={thread.id} />
                  </span>
                )}
              </div>

              {/* LINE 3 (Right underneath the title): Local/Cloud Machine | Terminals, Subagents, PR, Issues, Provider */}
              <div className="pointer-events-none relative mt-1 flex h-4 min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
                {envBadge ? (
                  <span
                    className={cn(
                      "flex min-w-0 max-w-full shrink items-center gap-1 truncate",
                      envBadge.isCloud && "text-sky-600/90 dark:text-sky-400/90",
                    )}
                  >
                    <MachineIcon kind={envBadge.kind} className="size-3 shrink-0 opacity-80" />
                    <span className="truncate">{envBadge.label}</span>
                  </span>
                ) : null}

                {showBranchInSubtitle && thread.environment?.branchName ? (
                  <span className="flex min-w-0 shrink items-center gap-1 truncate font-mono text-[11px] opacity-80">
                    {thread.environment.isWorktree ? (
                      <FolderGit2Icon className="size-3 shrink-0" />
                    ) : (
                      <GitBranchIcon className="size-3 shrink-0" />
                    )}
                    <span className="truncate">{thread.environment.branchName}</span>
                  </span>
                ) : null}

                <span className="flex-1" />

                {thread.activity.backgroundCommands > 0 ? (
                  <span
                    title={`${thread.activity.backgroundCommands} running command(s)`}
                    className="inline-flex shrink-0 items-center gap-0.5 text-emerald-600 dark:text-emerald-400"
                  >
                    <TerminalIcon className="size-3" />
                    <span className="tabular-nums text-[11px]">{thread.activity.backgroundCommands}</span>
                  </span>
                ) : null}

                {totalSubagentCount > 0 ? (
                  childThreads.length > 0 ? (
                    <PopoverPrimitive.Root open={subagentsOpen} onOpenChange={setSubagentsOpen}>
                      <PopoverPrimitive.Trigger asChild>
                        <button
                          type="button"
                          title={`${totalSubagentCount} subagent / child thread(s)`}
                          onClick={(e) => e.stopPropagation()}
                          onPointerDown={(e) => e.stopPropagation()}
                          className={cn(
                            "pointer-events-auto inline-flex shrink-0 cursor-pointer items-center gap-0.5 rounded px-1 text-[11px] font-medium transition-colors hover:bg-sidebar-accent",
                            childNeedsInput
                              ? "text-amber-600 dark:text-amber-400"
                              : runningChildCount > 0
                                ? "text-sky-600 dark:text-sky-400"
                                : "text-muted-foreground hover:text-foreground",
                          )}
                        >
                          <BotIcon className={cn("size-3 shrink-0", runningChildCount > 0 && "animate-pulse")} />
                          <span className="tabular-nums">{totalSubagentCount}</span>
                        </button>
                      </PopoverPrimitive.Trigger>
                      <PopoverPrimitive.Portal>
                        <PopoverPrimitive.Content
                          {...portalScopeProps}
                          side="right"
                          align="start"
                          sideOffset={6}
                          onClick={(e) => e.stopPropagation()}
                          onDoubleClick={(e) => e.stopPropagation()}
                          onContextMenu={(e) => e.stopPropagation()}
                          onPointerDown={(e) => e.stopPropagation()}
                          className="z-50 w-68 rounded-lg border border-border bg-popover p-1.5 text-popover-foreground shadow-lg outline-none"
                        >
                          <div className="flex items-center justify-between px-2 py-1 text-[11px] font-medium text-muted-foreground">
                            <span>Subagents &amp; child threads</span>
                            <span className="tabular-nums">{childThreads.length}</span>
                          </div>
                          <ul className="flex max-h-56 flex-col gap-0.5 overflow-y-auto">
                            {childThreads.map((child) => (
                              <ChildThreadRow
                                key={child.id}
                                child={child}
                                onSelect={(split) => {
                                  setSubagentsOpen(false);
                                  navigate.toThread(child.id, { split });
                                  onNavigate();
                                }}
                              />
                            ))}
                          </ul>
                        </PopoverPrimitive.Content>
                      </PopoverPrimitive.Portal>
                    </PopoverPrimitive.Root>
                  ) : (
                    <span
                      title={`${runningChildCount} subagent(s) running`}
                      className="inline-flex shrink-0 items-center gap-0.5 text-[11px] text-sky-600 dark:text-sky-400"
                    >
                      <BotIcon className="size-3 animate-pulse" />
                      <span className="tabular-nums">{runningChildCount}</span>
                    </span>
                  )
                ) : null}

                {pullRequest && prPres ? (
                  <a
                    href={pullRequest.url}
                    target="_blank"
                    rel="noreferrer"
                    title={`PR #${pullRequest.number}: ${pullRequest.title} (${prPres.label})`}
                    onClick={(e) => {
                      e.stopPropagation();
                      if (navigate.openUrl(pullRequest.url)) {
                        e.preventDefault();
                      }
                    }}
                    onPointerDown={(e) => e.stopPropagation()}
                    className={cn(
                      "pointer-events-auto inline-flex shrink-0 items-center gap-0.5 font-mono text-[11px] font-medium hover:underline",
                      prPres.className,
                    )}
                  >
                    <prPres.Icon className="size-3 shrink-0" />
                    <span>#{pullRequest.number}</span>
                  </a>
                ) : null}

                {firstIssue ? (
                  <button
                    type="button"
                    title={
                      allIssues.length === 1
                        ? `${firstIssue.issueKey}: ${firstIssue.title}`
                        : `${allIssues.length} linked issues`
                    }
                    onClick={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      if (allIssues.length === 1 && firstIssue.url) {
                        navigate.openUrl(firstIssue.url);
                      } else {
                        onRequestEditIssues(thread.id);
                      }
                    }}
                    onPointerDown={(e) => e.stopPropagation()}
                    className="pointer-events-auto inline-flex max-w-20 shrink-0 cursor-pointer items-center gap-0.5 truncate font-mono text-[11px] font-medium text-muted-foreground hover:text-foreground hover:underline"
                  >
                    <IssueStateIcon state={firstIssue.state} className="size-3 shrink-0" />
                    <span className="truncate">
                      {allIssues.length === 1
                        ? firstIssue.issueKey.replace(/^#/u, "")
                        : `+${allIssues.length}`}
                    </span>
                  </button>
                ) : null}

                <span className="inline-flex size-3.5 shrink-0 items-center justify-center opacity-70">
                  <ProviderIcon
                    providerKind="agent"
                    provider={providerRecord}
                    aria-hidden
                    className="size-3.5"
                  />
                </span>
              </div>
            </div>
          </HoverCardPrimitive.Trigger>

          {!isRenaming && !snoozeOpen && !subagentsOpen && !contextMenuOpen ? (
            <HoverCardPrimitive.Portal>
              <HoverCardPrimitive.Content
                {...portalScopeProps}
                side="right"
                align="start"
                sideOffset={8}
                onContextMenu={(e) => e.stopPropagation()}
                onDoubleClick={(e) => e.stopPropagation()}
                className="z-50 w-72 rounded-xl border border-border bg-popover/95 p-3 text-popover-foreground shadow-lg backdrop-blur-md outline-none"
              >
                <div className="flex flex-col gap-2">
                  <div className="text-xs font-medium leading-snug text-foreground">
                    {threadDisplayTitle(thread)}
                  </div>
                  <div className="grid gap-1.5 text-xs text-muted-foreground">
                    {project ? (
                      <div className="flex items-center gap-2">
                        <ProjectMark
                          projectName={project.name}
                          iconConfig={projectIconConfig}
                          faviconDataUrl={faviconDataUrl}
                          className="size-3.5"
                        />
                        <span className="truncate text-foreground/80">{project.name}</span>
                      </div>
                    ) : null}
                    {envBadge ? (
                      <div className="flex items-center gap-2">
                        <MachineIcon kind={envBadge.kind} className="size-3.5 shrink-0" />
                        <span className="truncate text-foreground/80">{envBadge.label}</span>
                      </div>
                    ) : null}
                    {thread.environment?.branchName ? (
                      <div className="flex items-center gap-2">
                        {thread.environment.isWorktree ? (
                          <FolderGit2Icon className="size-3.5 shrink-0" />
                        ) : (
                          <GitBranchIcon className="size-3.5 shrink-0" />
                        )}
                        <span className="truncate font-mono text-[11px]">
                          {thread.environment.branchName}
                        </span>
                      </div>
                    ) : null}
                    {providerDisplayName ? (
                      <div className="flex items-center gap-2">
                        <ProviderIcon
                          providerKind="agent"
                          provider={providerRecord}
                          aria-hidden
                          className="size-3.5 shrink-0 opacity-75"
                        />
                        <span className="truncate text-foreground/80">{providerDisplayName}</span>
                      </div>
                    ) : null}
                  </div>
                  {pullRequest && prPres ? (
                    <div className="border-t border-border/60 pt-2 text-xs">
                      <div className={cn("flex items-center gap-1.5 font-medium", prPres.className)}>
                        <prPres.Icon className="size-3.5 shrink-0" />
                        <span className="font-mono">#{pullRequest.number}</span>
                        <span className="truncate text-foreground/90">{pullRequest.title}</span>
                      </div>
                    </div>
                  ) : null}
                  {allIssues.length > 0 ? (
                    <div className="border-t border-border/60 pt-2 text-xs">
                      <div className="flex flex-col gap-1">
                        {allIssues.slice(0, 3).map((issue) => (
                          <div key={issue.id} className="flex items-center gap-1.5">
                            <IssueStateIcon state={issue.state} className="size-3 shrink-0" />
                            <span className="font-mono font-medium text-foreground">
                              {issue.issueKey}
                            </span>
                            <span className="truncate text-muted-foreground">{issue.title}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  ) : null}
                </div>
              </HoverCardPrimitive.Content>
            </HoverCardPrimitive.Portal>
          ) : null}
        </HoverCardPrimitive.Root>
      </li>
    </T3ThreadContextMenu>
  );
});

/**
 * Exact T3 Code compact single-line SlimRow (`h-9`) used in Snoozed and Settled shelves.
 */
export const SlimRow = memo(function SlimRow({
  thread,
  project,
  projectIconConfig,
  faviconDataUrl,
  record,
  shelf,
  isActive,
  isScopedToProject,
  isRegeneratingTitle,
  onNavigate,
  onRestore,
  onSettle,
  onSetAutoSettleDisabled,
  onSnooze,
  onRegenerateTitle,
  onRequestCustomSnooze,
  onRequestEditIssues,
  onRequestEditProjectIcon,
  onToggleProjectScope,
}: {
  thread: PluginSidebarThread;
  project: PluginSidebarProject | null;
  projectIconConfig: ProjectIconConfig | null;
  faviconDataUrl: string | null;
  record: ThreadLifecycleRecord | undefined;
  shelf: "snoozed" | "settled";
  isActive: boolean;
  isScopedToProject: boolean;
  isRegeneratingTitle: boolean;
  onNavigate: () => void;
  onRestore: (threadId: string) => void;
  onSettle: (threadId: string) => void;
  onSetAutoSettleDisabled: (threadId: string, disabled: boolean) => void;
  onSnooze: (threadId: string, snoozedUntil: number) => void;
  onRegenerateTitle: (threadId: string) => Promise<string | null>;
  onRequestCustomSnooze: (threadId: string) => void;
  onRequestEditIssues: (threadId: string) => void;
  onRequestEditProjectIcon: (projectId: string) => void;
  onToggleProjectScope: (projectId: string) => void;
}) {
  const navigate = useRoomNavigate();
  const sdk = useSdk();
  const { splitProps, layout } = useSidebarThreadSplit(thread.id);
  const { hasUnsubmittedDraft } = useSidebarThreadDraft(thread.id);
  const hasPluginThreadDraft = useHasThreadDraft(thread.id);
  const jumpShortcut = useSidebarThreadShortcut(thread.id);
  const [isRenaming, setIsRenaming] = useState(false);
  const [contextMenuOpen, setContextMenuOpen] = useState(false);

  const hasDraft = !isActive && layout === null && (hasUnsubmittedDraft || hasPluginThreadDraft);
  const wakeUntil = record?.snoozedUntil ?? null;
  const settledAt = record?.settledAt ?? Math.max(thread.createdAt, thread.latestAttentionAt);

  const handleRegenerateTitle = () => {
    void onRegenerateTitle(thread.id).then((next) => {
      if (next) toast.success(`Renamed to “${next}”`);
      else toast.error("Could not regenerate title");
    });
  };

  return (
    <T3ThreadContextMenu
      thread={thread}
      projectName={project?.name ?? null}
      record={record}
      nowMs={Date.now()}
      disabled={isRenaming}
      isScopedToProject={isScopedToProject}
      isRegeneratingTitle={isRegeneratingTitle}
      onOpenChange={setContextMenuOpen}
      onStartRename={() => setIsRenaming(true)}
      onRegenerateTitle={handleRegenerateTitle}
      onSettle={() => onSettle(thread.id)}
      onUnsettle={() => onRestore(thread.id)}
      onSetAutoSettleDisabled={(disabled) => onSetAutoSettleDisabled(thread.id, disabled)}
      onSnooze={(until) => onSnooze(thread.id, until)}
      onUnsnooze={() => onRestore(thread.id)}
      onRequestCustomSnooze={() => onRequestCustomSnooze(thread.id)}
      onRequestEditIssues={() => onRequestEditIssues(thread.id)}
      onRequestEditProjectIcon={() => onRequestEditProjectIcon(thread.projectId)}
      onToggleProjectScope={() => onToggleProjectScope(thread.projectId)}
    >
      <li className="list-none [content-visibility:auto] [contain-intrinsic-size:auto_36px]">
        <div
          className={cn(
            "group/slim relative flex h-9 items-center gap-2 rounded-md px-2.5 transition-colors select-none",
            isActive
              ? "bg-sidebar-accent text-sidebar-foreground"
              : contextMenuOpen
                ? "bg-sidebar-accent/70 text-sidebar-foreground"
                : hasDraft
                  ? cn(DRAFT_SURFACE_CLASS, "text-sidebar-foreground")
                  : "text-muted-foreground hover:bg-sidebar-accent/60 hover:text-sidebar-foreground",
          )}
        >
          <a
            data-sidebar-thread-shortcut-target=""
            data-sidebar-thread-id={thread.id}
            href={thread.href}
            aria-label={threadDisplayTitle(thread)}
            aria-current={isActive ? "page" : undefined}
            aria-keyshortcuts={jumpShortcut?.ariaKeyshortcuts}
            {...splitProps}
            onClick={(e) => {
              e.preventDefault();
              navigate.toThread(thread.id, { split: e.metaKey || e.ctrlKey });
              onNavigate();
            }}
            onDoubleClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              setIsRenaming(true);
            }}
            className="absolute inset-0 cursor-pointer rounded-md outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          />

          {hasDraft ? (
            <span title="Unsent draft" className="pointer-events-none relative inline-flex shrink-0 items-center">
              <SquarePenIcon aria-hidden className={DRAFT_PEN_CLASS} />
            </span>
          ) : null}

          <span
            className={cn(
              "pointer-events-none relative flex shrink-0 items-center transition-opacity",
              (!isActive || shelf === "settled") &&
                !hasDraft &&
                "opacity-45 grayscale group-hover/slim:opacity-100 group-hover/slim:grayscale-0",
            )}
          >
            <ProjectMark
              projectName={project?.name ?? null}
              iconConfig={projectIconConfig}
              faviconDataUrl={faviconDataUrl}
              className="size-4"
            />
          </span>

          {isRenaming ? (
            <div className="pointer-events-auto relative flex min-w-0 flex-1">
              <InlineRenameInput
                initialTitle={threadDisplayTitle(thread)}
                onCommit={(nextTitle) => {
                  setIsRenaming(false);
                  void sdk.threads.update({ threadId: thread.id, title: nextTitle });
                }}
                onCancel={() => setIsRenaming(false)}
              />
            </div>
          ) : (
            <span
              className={cn(
                "pointer-events-none relative min-w-0 flex-1 truncate text-sm",
                isRegeneratingTitle && "animate-pulse",
              )}
            >
              <ThreadTitle threadId={thread.id} />
            </span>
          )}

          <span className="relative ml-auto flex h-6 shrink-0 items-center justify-end">
            {jumpShortcut ? (
              <kbd className="rounded border border-border bg-background/90 px-1 py-0.5 font-mono text-[10px] font-medium text-foreground shadow-2xs">
                {jumpShortcut.label}
              </kbd>
            ) : (
              <>
                <span className="pointer-events-none inline-flex items-center gap-1 text-xs tabular-nums transition-opacity group-hover/slim:opacity-0">
                  {shelf === "snoozed" && wakeUntil !== null ? (
                    <span className="inline-flex items-center gap-1 text-sky-600 dark:text-sky-400">
                      <AlarmClockIcon className="size-3" />
                      <span>
                        <SnoozeWakeTime wakeUntil={wakeUntil} />
                      </span>
                    </span>
                  ) : (
                    <span className="text-muted-foreground/80">
                      <CompactRelativeTime timestamp={settledAt} />
                    </span>
                  )}
                </span>

                <span className="pointer-events-none absolute inset-y-0 right-0 flex items-center gap-0.5 opacity-0 transition-opacity has-[:focus-visible]:pointer-events-auto has-[:focus-visible]:static has-[:focus-visible]:opacity-100 group-hover/slim:pointer-events-auto group-hover/slim:static group-hover/slim:opacity-100">
                  {hasDraft ? (
                    <button
                      type="button"
                      aria-label="Discard draft"
                      title="Discard draft"
                      onClick={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        discardThreadDraft(thread.id);
                      }}
                      onPointerDown={(e) => e.stopPropagation()}
                      className="inline-flex cursor-pointer items-center rounded-md p-1 text-muted-foreground hover:bg-sidebar-accent hover:text-foreground"
                    >
                      <XIcon className="size-3.5" />
                    </button>
                  ) : null}
                  <button
                    type="button"
                    aria-label={shelf === "snoozed" ? "Wake thread now" : "Un-settle thread"}
                    title={shelf === "snoozed" ? "Wake thread now" : "Un-settle thread"}
                    onClick={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      onRestore(thread.id);
                    }}
                    onPointerDown={(e) => e.stopPropagation()}
                    className="inline-flex cursor-pointer items-center rounded-md p-1 text-muted-foreground hover:bg-sidebar-accent hover:text-foreground"
                  >
                    {shelf === "snoozed" ? (
                      <AlarmClockOffIcon className="size-3.5" />
                    ) : (
                      <Undo2Icon className="size-3.5" />
                    )}
                  </button>
                </span>
              </>
            )}
          </span>
        </div>
      </li>
    </T3ThreadContextMenu>
  );
});
