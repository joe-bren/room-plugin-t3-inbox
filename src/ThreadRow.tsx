import { memo, useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import * as HoverCardPrimitive from "@radix-ui/react-hover-card";
import * as PopoverPrimitive from "@radix-ui/react-popover";
import {
  experimental_ProviderIcon as ProviderIcon,
  experimental_ThreadActionsContextMenu as ThreadActionsContextMenu,
  experimental_useSidebarThreadPullRequest as useSidebarThreadPullRequest,
  experimental_useSidebarThreadSplit as useSidebarThreadSplit,
  ThreadTitle,
  useRoomNavigate,
  useSdk,
  useSettings,
  useSidebarThreadDraft,
  useSidebarThreadRowStatus,
  useSidebarThreadShortcut,
  type PluginSidebarProject,
  type PluginSidebarPullRequest,
  type PluginSidebarThread,
  type PluginThreadActionsInlineItem,
  type PluginThreadActionTarget,
  type ExperimentalProviderIconProps,
} from "@cloudroom-dev/plugin-sdk/app";
import { cn } from "@/lib/utils";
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
import {
  canParkThread,
  isEffectiveSettled,
  isEffectiveSnoozed,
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
  resolveSnoozePresets,
  snoozeWakeLabel,
} from "./snooze";
import {
  discardNewThreadDraft,
  discardThreadDraft,
  formatDraftPreview,
  type SavedNewThreadDraft,
} from "./draft-store";
import {
  classifyHostMachine,
  detectIssueKeysFromText,
  type HostMachineKind,
  type HostSummary,
  type ProjectIconConfig,
  type ThreadIssueRecord,
  type ThreadLifecycleRecord,
} from "./shared";

// Shared T3 Code yellow draft surface styling.
const DRAFT_SURFACE_CLASS =
  "bg-amber-500/[0.08] hover:bg-amber-500/[0.13] ring-1 ring-inset ring-amber-500/20";
const DRAFT_PEN_CLASS = "size-3 shrink-0 text-amber-600 dark:text-amber-400";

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
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);
  return <span className="tabular-nums">{formatWorkingDuration(now - startedAt)}</span>;
}

function StatusGlyph({
  kind,
  className,
}: {
  kind: T3RowStatusKind;
  className?: string;
}) {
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
 */
export function SidebarDraftBlock({
  drafts,
  projectsById,
  projectIconsById,
  faviconsByProjectId,
  onNavigate,
}: {
  drafts: readonly SavedNewThreadDraft[];
  projectsById: ReadonlyMap<string, PluginSidebarProject>;
  projectIconsById: ReadonlyMap<string, ProjectIconConfig>;
  faviconsByProjectId: ReadonlyMap<string, string | null>;
  onNavigate: () => void;
}) {
  const navigate = useRoomNavigate();
  if (drafts.length === 0) return null;

  return (
    <section aria-label="Unsent drafts" className="mb-1">
      <ul className="flex flex-col gap-1">
        {drafts.map((draft) => {
          const project = draft.projectId ? projectsById.get(draft.projectId) ?? null : null;
          const preview = formatDraftPreview(draft.text, draft.attachmentCount);
          return (
            <li key={draft.id} className="list-none">
              <div
                role="button"
                tabIndex={0}
                onClick={() => {
                  navigate.toCompose({
                    ...(draft.projectId ? { projectId: draft.projectId } : {}),
                    initialPrompt: draft.text,
                    focusPrompt: true,
                  });
                  onNavigate();
                }}
                onKeyDown={(e) => {
                  if ((e.target as HTMLElement).closest("button")) return;
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    navigate.toCompose({
                      ...(draft.projectId ? { projectId: draft.projectId } : {}),
                      initialPrompt: draft.text,
                      focusPrompt: true,
                    });
                    onNavigate();
                  }
                }}
                className={cn(
                  "group/draft relative w-full cursor-pointer rounded-md px-2.5 py-2 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                  DRAFT_SURFACE_CLASS,
                )}
              >
                <div className="flex h-5 min-w-0 items-center gap-1.5">
                  <SquarePenIcon aria-hidden className={DRAFT_PEN_CLASS} />
                  <ProjectMark
                    projectName={project?.name ?? "New thread"}
                    iconConfig={draft.projectId ? projectIconsById.get(draft.projectId) ?? null : null}
                    faviconDataUrl={draft.projectId ? faviconsByProjectId.get(draft.projectId) ?? null : null}
                    className="size-4"
                  />
                  <span className="min-w-0 flex-1 truncate text-xs font-medium text-amber-700 dark:text-amber-300/90">
                    {project?.name ?? "New thread"}
                  </span>
                  <span className="text-[11px] font-medium text-amber-600/80 group-hover/draft:hidden dark:text-amber-400/80">
                    Draft
                  </span>
                  <button
                    type="button"
                    aria-label="Discard draft"
                    title="Discard draft"
                    onClick={(e) => {
                      e.stopPropagation();
                      discardNewThreadDraft(draft.id);
                    }}
                    className="hidden cursor-pointer items-center justify-center rounded p-0.5 text-muted-foreground hover:text-foreground group-hover/draft:inline-flex"
                  >
                    <XIcon className="size-3.5" />
                  </button>
                </div>
                <div className="mt-0.5 truncate text-sm font-medium text-foreground/90">
                  {preview}
                </div>
              </div>
            </li>
          );
        })}
      </ul>
      <div aria-hidden className="mx-2 my-1.5 h-px bg-sidebar-border/70" />
    </section>
  );
}

/**
 * Build T3 Code inline right-click context menu items for Cloudroom's native ThreadActionsContextMenu.
 */
function useT3ContextMenuItems(params: {
  thread: PluginSidebarThread;
  projectName: string | null;
  record: ThreadLifecycleRecord | undefined;
  nowMs: number;
  isScopedToProject: boolean;
  onSettle: () => void;
  onUnsettle: () => void;
  onSnooze: (snoozedUntil: number) => void;
  onUnsnooze: () => void;
  onRequestCustomSnooze: () => void;
  onRequestEditIssues: () => void;
  onRequestEditProjectIcon: () => void;
  onToggleProjectScope: () => void;
}): readonly PluginThreadActionsInlineItem[] {
  const {
    thread,
    projectName,
    record,
    nowMs,
    isScopedToProject,
    onSettle,
    onUnsettle,
    onSnooze,
    onUnsnooze,
    onRequestCustomSnooze,
    onRequestEditIssues,
    onRequestEditProjectIcon,
    onToggleProjectScope,
  } = params;

  const { values: settingsValues } = useSettings();
  const autoSettleHours =
    typeof settingsValues?.autoSettleHours === "number" ? settingsValues.autoSettleHours : 72;

  return useMemo(() => {
    const settled = isEffectiveSettled(thread, record, { nowMs, autoSettleHours });
    const snoozed = isEffectiveSnoozed(thread, record, nowMs);
    const parkable = canParkThread(thread);
    const presets = resolveSnoozePresets(new Date(nowMs));

    const items: PluginThreadActionsInlineItem[] = [
      {
        key: "t3:settle",
        group: "1_state",
        action: settled
          ? {
              label: "Un-settle thread",
              icon: "RotateCcw",
              run: () => onUnsettle(),
            }
          : {
              label: "Settle thread",
              icon: "Check",
              disabled: !parkable,
              run: () => onSettle(),
            },
      },
      {
        key: "t3:snooze",
        group: "1_state",
        action: snoozed
          ? {
              label: "Wake thread",
              icon: "Clock",
              run: () => onUnsnooze(),
            }
          : {
              label: "Snooze",
              icon: "Clock",
              disabled: !parkable,
              choices: {
                heading: "Snooze until…",
                items: [
                  ...presets.map((preset) => ({
                    id: preset.id,
                    label: preset.whenLabel ? `${preset.label} (${preset.whenLabel})` : preset.label,
                  })),
                  { id: "custom", label: "Custom…" },
                ],
              },
              run: ({ value }) => {
                if (value === "custom") {
                  onRequestCustomSnooze();
                  return;
                }
                // Re-resolve relative durations at click time so "In 1 hour" starts now.
                const fresh = resolveSnoozePresets(new Date());
                const picked = fresh.find((p) => p.id === value) ?? presets.find((p) => p.id === value);
                if (picked) onSnooze(picked.snoozedUntil);
              },
            },
      },
      {
        key: "t3:issues",
        group: "2_organize",
        action: {
          label: "Link issue…",
          icon: "Tag",
          run: () => onRequestEditIssues(),
        },
      },
    ];

    if (projectName) {
      items.push({
        key: "t3:filter-project",
        group: "2_organize",
        action: {
          label: isScopedToProject ? "Show all projects" : `Filter by ${projectName}`,
          icon: "Folder",
          run: () => onToggleProjectScope(),
        },
      });
      items.push({
        key: "t3:project-icon",
        group: "3_settings",
        action: {
          label: "Project icon…",
          icon: "Sparkles",
          run: () => onRequestEditProjectIcon(),
        },
      });
    }

    return items;
  }, [
    thread,
    projectName,
    record,
    nowMs,
    autoSettleHours,
    isScopedToProject,
    onSettle,
    onUnsettle,
    onSnooze,
    onUnsnooze,
    onRequestCustomSnooze,
    onRequestEditIssues,
    onRequestEditProjectIcon,
    onToggleProjectScope,
  ]);
}

function toActionTarget(thread: PluginSidebarThread): PluginThreadActionTarget {
  return {
    id: thread.id,
    projectId: thread.projectId,
    parentThreadId: thread.parentThreadId,
    archivedAt: thread.archivedAt,
    pinnedAt: thread.pinnedAt,
    sectionId: thread.sectionId,
    isUnread: thread.isUnread,
    status: thread.status,
    environment: thread.environment?.id
      ? { id: thread.environment.id, path: thread.environment.path }
      : null,
  };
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
  showHostName: boolean;
  showBranchInSubtitle: boolean;
  nowMs: number;
  onNavigate: () => void;
  onSettle: () => void;
  onUnsettle: () => void;
  onSnooze: (snoozedUntil: number) => void;
  onUnsnooze: () => void;
  onAcknowledgeWoke: (wokeAt: number) => void;
  onRequestCustomSnooze: () => void;
  onRequestEditIssues: () => void;
  onRequestEditProjectIcon: () => void;
  onToggleProjectScope: () => void;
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
    showHostName,
    showBranchInSubtitle,
    nowMs,
    onNavigate,
    onSettle,
    onUnsettle,
    onSnooze,
    onUnsnooze,
    onAcknowledgeWoke,
    onRequestCustomSnooze,
    onRequestEditIssues,
    onRequestEditProjectIcon,
    onToggleProjectScope,
  } = props;

  const navigate = useRoomNavigate();
  const sdk = useSdk();
  const { splitProps, layout } = useSidebarThreadSplit(thread.id);
  const { pullRequest } = useSidebarThreadPullRequest(thread.id);
  const { hasUnsubmittedDraft } = useSidebarThreadDraft(thread.id);
  const pluginRowStatus = useSidebarThreadRowStatus(thread.id);
  const jumpShortcut = useSidebarThreadShortcut(thread.id);

  const [isRenaming, setIsRenaming] = useState(false);
  const [snoozeOpen, setSnoozeOpen] = useState(false);
  const [subagentsOpen, setSubagentsOpen] = useState(false);

  const hasDraft = !isActive && hasUnsubmittedDraft;
  const rowStatus = resolveRowStatus(thread, record, nowMs);
  const wokeAt = resolveUnseenWokeAt(thread, record, nowMs);
  const parkable = canParkThread(thread);
  const recede = shouldRecedeRow({ status: rowStatus.kind, isActive, hasDraft });
  const working = isThreadWorking(thread);
  const workingStartedAt = record?.workingStartedAt ?? thread.updatedAt;

  // Combine manually attached issues + auto-detected issue keys (e.g. ENG-42) from title / branch.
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
        title: `Referenced in thread`,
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
  const runningChildCount = childThreads.filter((c) => isThreadWorking(c)).length + thread.activity.backgroundAgents;
  const childNeedsInput = childThreads.some(
    (c) => c.hasPendingInteraction || c.indicator === "waiting-for-input",
  );

  const inlineActions = useT3ContextMenuItems({
    thread,
    projectName: project?.name ?? null,
    record,
    nowMs,
    isScopedToProject,
    onSettle,
    onUnsettle,
    onSnooze,
    onUnsnooze,
    onRequestCustomSnooze,
    onRequestEditIssues,
    onRequestEditProjectIcon,
    onToggleProjectScope,
  });

  const handleOpen = (event: MouseEvent) => {
    event.preventDefault();
    if (wokeAt !== null) {
      onAcknowledgeWoke(wokeAt);
    }
    navigate.toThread(thread.id, { split: event.metaKey || event.ctrlKey });
    onNavigate();
  };

  const handleUnpin = (event: MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    void sdk.threads.unpin({ threadId: thread.id });
  };

  const prPres = pullRequest ? pullRequestPresentation(pullRequest) : null;
  const firstIssue = allIssues[0] ?? null;
  const providerRecord = provider ?? { id: thread.providerId };
  const providerDisplayName = provider?.displayName ?? thread.providerId;
  const actionTarget = useMemo(() => toActionTarget(thread), [thread]);

  return (
    <ThreadActionsContextMenu
      thread={actionTarget}
      inline={inlineActions}
      disabled={isRenaming}
      requestRename={() => setIsRenaming(true)}
    >
      <li className="list-none py-0.5">
        <HoverCardPrimitive.Root openDelay={550} closeDelay={100}>
          <HoverCardPrimitive.Trigger asChild>
            <div
              onDoubleClick={(e) => {
                if ((e.target as HTMLElement).closest("button, a, input")) return;
                e.preventDefault();
                setIsRenaming(true);
              }}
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
                  : hasDraft
                    ? DRAFT_SURFACE_CLASS
                    : layout !== null
                      ? "bg-sidebar-accent/35 hover:bg-sidebar-accent/65"
                      : "hover:bg-sidebar-accent/65",
                recede && working && "opacity-75 transition-opacity hover:opacity-100",
              )}
            >
              {/* Full-bleed anchor under interactive controls so Cloudroom's shortcuts & drag-to-split work natively */}
              <a
                data-sidebar-thread-shortcut-target=""
                data-sidebar-thread-id={thread.id}
                href={thread.href}
                aria-label={threadDisplayTitle(thread)}
                aria-current={isActive ? "page" : undefined}
                aria-keyshortcuts={jumpShortcut?.ariaKeyshortcuts}
                {...splitProps}
                onClick={handleOpen}
                className="absolute inset-0 cursor-pointer rounded-md outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              />

              {/* LINE 1: Project icon + Pin + Project Name  |  Status / Time / Hover Triage Controls */}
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

                {/* Trailing Status / Time / Hover Triage / Jump Shortcut slot */}
                <span className="relative ml-auto flex h-5 shrink-0 items-center justify-end">
                  {jumpShortcut && !snoozeOpen ? (
                    <kbd className="rounded border border-border bg-background/90 px-1 py-0.5 font-mono text-[10px] font-medium text-foreground shadow-2xs">
                      {jumpShortcut.label}
                    </kbd>
                  ) : (
                    <>
                      {/* At rest: status label OR relative timestamp */}
                      <span
                        className={cn(
                          "flex items-center gap-1 text-xs tabular-nums transition-opacity",
                          (parkable || hasDraft) &&
                            rowStatus.kind !== "woke" &&
                            "group-hover/card:hidden",
                          snoozeOpen && "hidden",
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
                              onAcknowledgeWoke(wokeAt);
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
                            {formatCompactRelativeTime(
                              record?.lastCompletedAt ?? thread.latestAttentionAt ?? thread.updatedAt,
                              nowMs,
                            )}
                          </span>
                        )}
                      </span>

                      {/* On hover: Discard Draft / Snooze Popover / Settle */}
                      {parkable || hasDraft ? (
                        <span
                          className={cn(
                            "pointer-events-auto hidden items-center gap-0.5 group-hover/card:flex",
                            snoozeOpen && "flex",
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
                                onSnooze={onSnooze}
                                onRequestCustom={onRequestCustomSnooze}
                              />
                              <button
                                type="button"
                                aria-label="Settle thread"
                                title="Settle thread"
                                onClick={(e) => {
                                  e.preventDefault();
                                  e.stopPropagation();
                                  onSettle();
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

              {/* LINE 2: Thread Title (or inline rename input) */}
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
                      recede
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
                {/* Machine / Environment (Local vs Cloud) */}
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

                {/* Running background commands / terminals */}
                {thread.activity.backgroundCommands > 0 ? (
                  <span
                    title={`${thread.activity.backgroundCommands} running command(s)`}
                    className="inline-flex shrink-0 items-center gap-0.5 text-emerald-600 dark:text-emerald-400"
                  >
                    <TerminalIcon className="size-3" />
                    <span className="tabular-nums text-[11px]">{thread.activity.backgroundCommands}</span>
                  </span>
                ) : null}

                {/* Subagents / Child Threads Badge (interactive popover when child threads exist!) */}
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
                          side="right"
                          align="start"
                          sideOffset={6}
                          onClick={(e) => e.stopPropagation()}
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

                {/* Attached Pull Request Badge */}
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

                {/* Attached Issue Badge */}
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
                        onRequestEditIssues();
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

                {/* AI Provider Icon (Claude / Codex / Gemini / etc.) */}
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

          {/* Rich T3 ThreadHoverCard */}
          {!isRenaming && !snoozeOpen && !subagentsOpen ? (
            <HoverCardPrimitive.Portal>
              <HoverCardPrimitive.Content
                side="right"
                align="start"
                sideOffset={8}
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
    </ThreadActionsContextMenu>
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
  nowMs,
  onNavigate,
  onRestore,
  onSettle,
  onSnooze,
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
  nowMs: number;
  onNavigate: () => void;
  onRestore: () => void;
  onSettle: () => void;
  onSnooze: (snoozedUntil: number) => void;
  onRequestCustomSnooze: () => void;
  onRequestEditIssues: () => void;
  onRequestEditProjectIcon: () => void;
  onToggleProjectScope: () => void;
}) {
  const navigate = useRoomNavigate();
  const sdk = useSdk();
  const { splitProps } = useSidebarThreadSplit(thread.id);
  const [isRenaming, setIsRenaming] = useState(false);

  const inlineActions = useT3ContextMenuItems({
    thread,
    projectName: project?.name ?? null,
    record,
    nowMs,
    isScopedToProject,
    onSettle,
    onUnsettle: onRestore,
    onSnooze,
    onUnsnooze: onRestore,
    onRequestCustomSnooze,
    onRequestEditIssues,
    onRequestEditProjectIcon,
    onToggleProjectScope,
  });

  const wakeUntil = record?.snoozedUntil ?? null;
  const settledAt = record?.settledAt ?? Math.max(thread.createdAt, thread.latestAttentionAt);
  const actionTarget = useMemo(() => toActionTarget(thread), [thread]);

  return (
    <ThreadActionsContextMenu
      thread={actionTarget}
      inline={inlineActions}
      disabled={isRenaming}
      requestRename={() => setIsRenaming(true)}
    >
      <li className="list-none">
        <div
          className={cn(
            "group/slim relative flex h-9 items-center gap-2 rounded-md px-2.5 transition-colors select-none",
            isActive
              ? "bg-sidebar-accent text-sidebar-foreground"
              : "text-muted-foreground hover:bg-sidebar-accent/60 hover:text-sidebar-foreground",
          )}
        >
          <a
            data-sidebar-thread-shortcut-target=""
            data-sidebar-thread-id={thread.id}
            href={thread.href}
            aria-label={threadDisplayTitle(thread)}
            aria-current={isActive ? "page" : undefined}
            {...splitProps}
            onClick={(e) => {
              e.preventDefault();
              navigate.toThread(thread.id, { split: e.metaKey || e.ctrlKey });
              onNavigate();
            }}
            className="absolute inset-0 cursor-pointer rounded-md outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          />

          <span
            className={cn(
              "pointer-events-none relative flex shrink-0 items-center transition-opacity",
              (!isActive || shelf === "settled") &&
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
            <span className="pointer-events-none relative min-w-0 flex-1 truncate text-sm">
              <ThreadTitle threadId={thread.id} />
            </span>
          )}

          <span className="relative ml-auto flex h-6 shrink-0 items-center justify-end">
            <span className="pointer-events-none inline-flex items-center gap-1 text-xs tabular-nums group-hover/slim:hidden">
              {shelf === "snoozed" && wakeUntil !== null ? (
                <span className="inline-flex items-center gap-1 text-sky-600 dark:text-sky-400">
                  <AlarmClockIcon className="size-3" />
                  <span>{snoozeWakeLabel(wakeUntil, nowMs)}</span>
                </span>
              ) : (
                <span className="text-muted-foreground/80">
                  {formatCompactRelativeTime(settledAt, nowMs)}
                </span>
              )}
            </span>

            <button
              type="button"
              aria-label={shelf === "snoozed" ? "Wake thread now" : "Un-settle thread"}
              title={shelf === "snoozed" ? "Wake thread now" : "Un-settle thread"}
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                onRestore();
              }}
              onPointerDown={(e) => e.stopPropagation()}
              className="pointer-events-auto hidden cursor-pointer items-center rounded-md p-1 text-muted-foreground hover:bg-sidebar-accent hover:text-foreground group-hover/slim:inline-flex"
            >
              {shelf === "snoozed" ? (
                <AlarmClockOffIcon className="size-3.5" />
              ) : (
                <Undo2Icon className="size-3.5" />
              )}
            </button>
          </span>
        </div>
      </li>
    </ThreadActionsContextMenu>
  );
});
