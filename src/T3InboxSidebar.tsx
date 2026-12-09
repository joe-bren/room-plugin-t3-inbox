import { useCallback, useMemo, useState, type ReactNode } from "react";
import * as SelectPrimitive from "@radix-ui/react-select";
import {
  experimental_useProviders as useProviders,
  experimental_useSidebarThreads as useSidebarThreads,
  useRoomNavigate,
  useSettings,
  type PluginSidebarProject,
  type PluginSidebarThread,
  type PluginThreadListProps,
} from "@cloudroom-dev/plugin-sdk/app";
import { cn } from "@/lib/utils";
import { CheckIcon, ChevronDownIcon } from "./lucide-icons";
import { useDraftStore } from "./draft-store";
import {
  childrenOf,
  partitionT3Inbox,
  SETTLED_INITIAL_COUNT,
  SETTLED_PAGE_COUNT,
  threadDisplayTitle,
} from "./inbox-model";
import { IssueDialog } from "./IssueDialog";
import { ProjectIconPickerDialog, ProjectMark } from "./project-icon";
import { CustomSnoozeDialog } from "./SnoozeControls";
import { SidebarDraftBlock, SlimRow, ThreadCard } from "./ThreadRow";
import { useT3InboxStore } from "./use-t3-inbox-store";

const ALL_PROJECTS = "__all__";

/**
 * Exact 1-to-1 T3 Code Inbox Sidebar for Cloudroom:
 * - Project scope selector with live project icons/emojis/favicons
 * - Yellow unfinished new-thread draft cards at the top
 * - Pinned section
 * - Main Inbox (unread / done / input / failed / woke threads pop straight to the top!)
 * - Collapsible Working section (keeps active working thread visible when collapsed)
 * - Collapsible Snoozed section (soonest wake first)
 * - Collapsible Settled section at the very bottom (with pagination)
 */
export function T3InboxSidebar({ activeThreadId, onNavigate }: PluginThreadListProps) {
  const { status, threads, projects } = useSidebarThreads();
  const { providers } = useProviders();
  const { values: settingsValues } = useSettings();
  const navigate = useRoomNavigate();
  const store = useT3InboxStore();
  const draftState = useDraftStore();

  const workingShelfEnabled = settingsValues?.workingShelfEnabled !== false;
  const showHostName = settingsValues?.showHostName !== false;
  const showBranchInSubtitle = settingsValues?.showBranchInSubtitle === true;
  const autoAdvanceOnPark = settingsValues?.autoAdvanceOnPark !== false;
  const autoSettleHours =
    typeof settingsValues?.autoSettleHours === "number" ? settingsValues.autoSettleHours : 72;

  const [scope, setScope] = useState<string>(ALL_PROJECTS);
  const [workingExpanded, setWorkingExpanded] = useState(true);
  const [snoozedExpanded, setSnoozedExpanded] = useState(false);
  const [settledExpanded, setSettledExpanded] = useState(false);
  const [settledLimit, setSettledLimit] = useState(SETTLED_INITIAL_COUNT);

  const [customSnoozeThreadId, setCustomSnoozeThreadId] = useState<string | null>(null);
  const [issueThreadId, setIssueThreadId] = useState<string | null>(null);
  const [iconProjectId, setIconProjectId] = useState<string | null>(null);

  const projectsById = useMemo(
    () => new Map(projects.map((project) => [project.id, project])),
    [projects],
  );

  const providerById = useMemo(
    () => new Map(providers.map((provider) => [provider.id, provider])),
    [providers],
  );

  const scopedProjectId = scope === ALL_PROJECTS ? null : scope;

  const partitioned = useMemo(
    () =>
      partitionT3Inbox({
        threads,
        lifecycleById: store.lifecycleById,
        projectId: scopedProjectId,
        workingShelfEnabled,
        autoSettleHours,
        nowMs: store.nowMs,
      }),
    [threads, store.lifecycleById, scopedProjectId, workingShelfEnabled, autoSettleHours, store.nowMs],
  );

  // Build map of child/subagent threads per parent once per thread-list change.
  const childrenByParentId = useMemo(() => {
    const map = new Map<string, PluginSidebarThread[]>();
    for (const thread of threads) {
      if (thread.isArchived || thread.isHidden || !thread.parentThreadId) continue;
      const list = map.get(thread.parentThreadId);
      if (list) list.push(thread);
      else map.set(thread.parentThreadId, [thread]);
    }
    for (const list of map.values()) {
      list.sort((a, b) => a.createdAt - b.createdAt);
    }
    return map;
  }, [threads]);

  // Unfinished new-thread drafts shown in the yellow T3 draft block at the top.
  const visibleDrafts = useMemo(() => {
    const drafts = Object.values(draftState.newThreadDrafts).filter((draft) => {
      // Show drafts whenever you've tabbed away from that compose screen, or when a draft already exists.
      if (scopedProjectId !== null && draft.projectId !== scopedProjectId) return false;
      if (draftState.activeComposeKey === draft.id && activeThreadId === null) return false;
      return draft.text.trim().length > 0 || draft.attachmentCount > 0;
    });
    return drafts.sort((a, b) => b.updatedAt - a.updatedAt);
  }, [draftState.newThreadDrafts, draftState.activeComposeKey, scopedProjectId, activeThreadId]);

  const advanceIfActive = useCallback(
    (parkedThreadId: string) => {
      if (!autoAdvanceOnPark || parkedThreadId !== activeThreadId) return;
      const candidates = [...partitioned.pinned, ...partitioned.inbox].filter(
        (t) => t.id !== parkedThreadId,
      );
      const next = candidates[0];
      if (next) {
        navigate.toThread(next.id);
      }
    },
    [autoAdvanceOnPark, activeThreadId, partitioned.pinned, partitioned.inbox, navigate],
  );

  const handleSettle = useCallback(
    (threadId: string) => {
      store.settle(threadId);
      advanceIfActive(threadId);
    },
    [store, advanceIfActive],
  );

  const handleSnooze = useCallback(
    (threadId: string, snoozedUntil: number) => {
      store.snooze(threadId, snoozedUntil);
      advanceIfActive(threadId);
    },
    [store, advanceIfActive],
  );

  // Even when Working / Snoozed / Settled is collapsed, keep the active route thread visible (T3 behavior).
  const renderedWorking = useMemo(() => {
    if (workingExpanded) return partitioned.working;
    const active = partitioned.working.find((t) => t.id === activeThreadId);
    return active ? [active] : [];
  }, [workingExpanded, partitioned.working, activeThreadId]);

  const renderedSnoozed = useMemo(() => {
    if (snoozedExpanded) return partitioned.snoozed;
    const active = partitioned.snoozed.find((t) => t.id === activeThreadId);
    return active ? [active] : [];
  }, [snoozedExpanded, partitioned.snoozed, activeThreadId]);

  const { renderedSettled, hiddenSettledCount } = useMemo(() => {
    const sliced = partitioned.settled.slice(0, settledLimit);
    const active =
      activeThreadId && !sliced.some((t) => t.id === activeThreadId)
        ? partitioned.settled.find((t) => t.id === activeThreadId)
        : undefined;
    const paged = active ? [...sliced, active] : sliced;
    const rendered = settledExpanded
      ? paged
      : activeThreadId
        ? partitioned.settled.filter((t) => t.id === activeThreadId)
        : [];
    return {
      renderedSettled: rendered,
      hiddenSettledCount: Math.max(0, partitioned.settled.length - paged.length),
    };
  }, [settledExpanded, partitioned.settled, settledLimit, activeThreadId]);

  const totalThreads =
    partitioned.pinned.length +
    partitioned.inbox.length +
    partitioned.working.length +
    partitioned.snoozed.length +
    partitioned.settled.length;

  const customSnoozeThread = customSnoozeThreadId
    ? threads.find((t) => t.id === customSnoozeThreadId) ?? null
    : null;
  const issueThread = issueThreadId ? threads.find((t) => t.id === issueThreadId) ?? null : null;
  const iconProject = iconProjectId ? projectsById.get(iconProjectId) ?? null : null;

  const renderCard = (thread: PluginSidebarThread) => {
    const project = projectsById.get(thread.projectId) ?? null;
    return (
      <ThreadCard
        key={thread.id}
        thread={thread}
        project={project}
        projectIconConfig={store.projectIconsById.get(thread.projectId) ?? null}
        faviconDataUrl={store.faviconsByProjectId.get(thread.projectId) ?? null}
        hostsById={store.hostsById}
        record={store.lifecycleById.get(thread.id)}
        manualIssues={store.issuesByThreadId.get(thread.id) ?? EMPTY_ISSUES}
        childThreads={childrenByParentId.get(thread.id) ?? childrenOf(EMPTY_THREADS, thread.id)}
        provider={providerById.get(thread.providerId) ?? null}
        isActive={thread.id === activeThreadId}
        isScopedToProject={scopedProjectId === thread.projectId}
        showHostName={showHostName}
        showBranchInSubtitle={showBranchInSubtitle}
        nowMs={store.nowMs}
        onNavigate={onNavigate}
        onSettle={() => handleSettle(thread.id)}
        onUnsettle={() => store.unsettle(thread.id)}
        onSnooze={(until) => handleSnooze(thread.id, until)}
        onUnsnooze={() => store.unsnooze(thread.id)}
        onAcknowledgeWoke={(wokeAt) => store.acknowledgeWoke(thread.id, wokeAt)}
        onRequestCustomSnooze={() => setCustomSnoozeThreadId(thread.id)}
        onRequestEditIssues={() => setIssueThreadId(thread.id)}
        onRequestEditProjectIcon={() => setIconProjectId(thread.projectId)}
        onToggleProjectScope={() =>
          setScope((prev) => (prev === thread.projectId ? ALL_PROJECTS : thread.projectId))
        }
      />
    );
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* Top project scope picker + unread inbox pill */}
      <div className="flex shrink-0 items-center gap-1.5 px-2 pb-1">
        <ProjectScopeSelect
          value={scope}
          projects={projects}
          projectIconsById={store.projectIconsById}
          faviconsByProjectId={store.faviconsByProjectId}
          onChange={setScope}
        />
        {partitioned.unreadCount > 0 ? (
          <span
            title={`${partitioned.unreadCount} unread / needs attention`}
            className="inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-primary/12 px-1.5 text-[11px] font-medium tabular-nums text-primary"
          >
            {partitioned.unreadCount}
          </span>
        ) : null}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-3">
        {/* Yellow Unfinished New Thread Drafts (always above threads!) */}
        <SidebarDraftBlock
          drafts={visibleDrafts}
          projectsById={projectsById}
          projectIconsById={store.projectIconsById}
          faviconsByProjectId={store.faviconsByProjectId}
          onNavigate={onNavigate}
        />

        {status === "loading" ? null : status === "error" ? (
          <p role="status" className="px-2 py-6 text-center text-xs text-muted-foreground">
            Could not load threads.
          </p>
        ) : totalThreads === 0 && visibleDrafts.length === 0 ? (
          <p role="status" className="px-2 py-8 text-center text-xs text-muted-foreground">
            Inbox zero — no active threads.
          </p>
        ) : (
          <>
            {/* 1. Pinned */}
            {partitioned.pinned.length > 0 ? (
              <section aria-label="Pinned">
                <StaticSectionHeader label="Pinned" />
                <ul className="flex flex-col">{partitioned.pinned.map(renderCard)}</ul>
              </section>
            ) : null}

            {/* 2. Inbox (Unread / Done / Attention / Open) */}
            {partitioned.inbox.length > 0 ? (
              <section aria-label="Inbox">
                {partitioned.pinned.length > 0 ? <StaticSectionHeader label="Inbox" /> : null}
                <ul className="flex flex-col">{partitioned.inbox.map(renderCard)}</ul>
              </section>
            ) : null}

            {/* 3. Working (Collapsible section — expanded by default) */}
            {partitioned.working.length > 0 ? (
              <section aria-label="Working" className="mt-1.5">
                <CollapsibleSectionHeader
                  label="Working"
                  count={partitioned.working.length}
                  expanded={workingExpanded}
                  onToggle={() => setWorkingExpanded((prev) => !prev)}
                  accent="working"
                />
                {renderedWorking.length > 0 ? (
                  <ul className="flex flex-col">{renderedWorking.map(renderCard)}</ul>
                ) : null}
              </section>
            ) : null}

            {/* 4. Snoozed (Collapsible section — collapsed by default, soonest wake first) */}
            {partitioned.snoozed.length > 0 ? (
              <section aria-label="Snoozed" className="mt-1.5">
                <CollapsibleSectionHeader
                  label="Snoozed"
                  count={partitioned.snoozed.length}
                  expanded={snoozedExpanded}
                  onToggle={() => setSnoozedExpanded((prev) => !prev)}
                />
                {renderedSnoozed.length > 0 ? (
                  <ul className="flex flex-col gap-px">
                    {renderedSnoozed.map((thread) => (
                      <SlimRow
                        key={thread.id}
                        thread={thread}
                        project={projectsById.get(thread.projectId) ?? null}
                        projectIconConfig={store.projectIconsById.get(thread.projectId) ?? null}
                        faviconDataUrl={store.faviconsByProjectId.get(thread.projectId) ?? null}
                        record={store.lifecycleById.get(thread.id)}
                        shelf="snoozed"
                        isActive={thread.id === activeThreadId}
                        isScopedToProject={scopedProjectId === thread.projectId}
                        nowMs={store.nowMs}
                        onNavigate={onNavigate}
                        onRestore={() => store.unsnooze(thread.id)}
                        onSettle={() => handleSettle(thread.id)}
                        onSnooze={(until) => handleSnooze(thread.id, until)}
                        onRequestCustomSnooze={() => setCustomSnoozeThreadId(thread.id)}
                        onRequestEditIssues={() => setIssueThreadId(thread.id)}
                        onRequestEditProjectIcon={() => setIconProjectId(thread.projectId)}
                        onToggleProjectScope={() =>
                          setScope((prev) =>
                            prev === thread.projectId ? ALL_PROJECTS : thread.projectId,
                          )
                        }
                      />
                    ))}
                  </ul>
                ) : null}
              </section>
            ) : null}

            {/* 5. Settled (Always at the very bottom — collapsed by default, paginated) */}
            {partitioned.settled.length > 0 ? (
              <section aria-label="Settled" className="mt-1.5">
                <CollapsibleSectionHeader
                  label="Settled"
                  count={partitioned.settled.length}
                  expanded={settledExpanded}
                  onToggle={() => setSettledExpanded((prev) => !prev)}
                />
                {renderedSettled.length > 0 ? (
                  <>
                    <ul className="flex flex-col gap-px">
                      {renderedSettled.map((thread) => (
                        <SlimRow
                          key={thread.id}
                          thread={thread}
                          project={projectsById.get(thread.projectId) ?? null}
                          projectIconConfig={store.projectIconsById.get(thread.projectId) ?? null}
                          faviconDataUrl={store.faviconsByProjectId.get(thread.projectId) ?? null}
                          record={store.lifecycleById.get(thread.id)}
                          shelf="settled"
                          isActive={thread.id === activeThreadId}
                          isScopedToProject={scopedProjectId === thread.projectId}
                          nowMs={store.nowMs}
                          onNavigate={onNavigate}
                          onRestore={() => store.unsettle(thread.id)}
                          onSettle={() => handleSettle(thread.id)}
                          onSnooze={(until) => handleSnooze(thread.id, until)}
                          onRequestCustomSnooze={() => setCustomSnoozeThreadId(thread.id)}
                          onRequestEditIssues={() => setIssueThreadId(thread.id)}
                          onRequestEditProjectIcon={() => setIconProjectId(thread.projectId)}
                          onToggleProjectScope={() =>
                            setScope((prev) =>
                              prev === thread.projectId ? ALL_PROJECTS : thread.projectId,
                            )
                          }
                        />
                      ))}
                    </ul>
                    {settledExpanded && hiddenSettledCount > 0 ? (
                      <button
                        type="button"
                        onClick={() => setSettledLimit((limit) => limit + SETTLED_PAGE_COUNT)}
                        className="mt-1 w-full cursor-pointer rounded-md px-2.5 py-1.5 text-left text-xs text-muted-foreground transition-colors hover:bg-sidebar-accent/60 hover:text-foreground"
                      >
                        Show {Math.min(hiddenSettledCount, SETTLED_PAGE_COUNT)} more ({hiddenSettledCount} older)
                      </button>
                    ) : null}
                  </>
                ) : null}
              </section>
            ) : null}
          </>
        )}
      </div>

      {/* Custom Snooze Dialog */}
      {customSnoozeThread ? (
        <CustomSnoozeDialog
          open
          threadTitle={threadDisplayTitle(customSnoozeThread)}
          onClose={() => setCustomSnoozeThreadId(null)}
          onConfirm={(until) => handleSnooze(customSnoozeThread.id, until)}
        />
      ) : null}

      {/* Linked Issues Dialog */}
      {issueThread ? (
        <IssueDialog
          open
          threadTitle={threadDisplayTitle(issueThread)}
          issues={store.issuesByThreadId.get(issueThread.id) ?? EMPTY_ISSUES}
          onClose={() => setIssueThreadId(null)}
          onAttach={(input) => store.attachIssue({ threadId: issueThread.id, ...input })}
          onUpdateState={store.updateIssueState}
          onRemove={store.removeIssue}
          onOpenUrl={(url) => {
            navigate.openUrl(url);
          }}
        />
      ) : null}

      {/* Project Icon Picker Dialog */}
      {iconProject ? (
        <ProjectIconPickerDialog
          open
          projectName={iconProject.name}
          currentConfig={store.projectIconsById.get(iconProject.id) ?? null}
          faviconDataUrl={store.faviconsByProjectId.get(iconProject.id) ?? null}
          onClose={() => setIconProjectId(null)}
          onSave={(next) => store.setProjectIcon(iconProject.id, next)}
          onReset={() => store.clearProjectIcon(iconProject.id)}
        />
      ) : null}
    </div>
  );
}

const EMPTY_ISSUES: readonly never[] = [];
const EMPTY_THREADS: readonly PluginSidebarThread[] = [];

function StaticSectionHeader({ label }: { label: string }) {
  return (
    <div className="flex h-6 items-center gap-2 px-2.5">
      <span className="text-[11px] font-medium text-muted-foreground/80">{label}</span>
      <span aria-hidden className="h-px flex-1 bg-sidebar-border/60" />
    </div>
  );
}

function CollapsibleSectionHeader({
  label,
  count,
  expanded,
  onToggle,
  accent,
}: {
  label: string;
  count: number;
  expanded: boolean;
  onToggle: () => void;
  accent?: "working";
}) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={expanded}
      className="flex h-8 w-full cursor-pointer items-center gap-2 rounded-md px-2 text-left text-xs font-medium text-muted-foreground transition-colors hover:bg-sidebar-accent/40 hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
    >
      <span className="flex min-w-0 items-center gap-1.5 truncate">
        {accent === "working" ? (
          <span
            aria-hidden
            className="size-1.5 shrink-0 animate-pulse rounded-full bg-sky-500"
          />
        ) : null}
        <span className="truncate">{label}</span>
      </span>
      <span className="flex-1" />
      <span className="font-normal tabular-nums text-muted-foreground/80">{count}</span>
      <ChevronDownIcon
        aria-hidden
        className={cn("size-3 shrink-0 transition-transform", !expanded && "-rotate-90")}
      />
    </button>
  );
}

function ProjectScopeSelect({
  value,
  projects,
  projectIconsById,
  faviconsByProjectId,
  onChange,
}: {
  value: string;
  projects: readonly PluginSidebarProject[];
  projectIconsById: ReturnType<typeof useT3InboxStore>["projectIconsById"];
  faviconsByProjectId: ReturnType<typeof useT3InboxStore>["faviconsByProjectId"];
  onChange: (value: string) => void;
}) {
  const activeProject = value === ALL_PROJECTS ? null : projects.find((p) => p.id === value) ?? null;

  return (
    <SelectPrimitive.Root value={value} onValueChange={onChange}>
      <SelectPrimitive.Trigger
        aria-label="Filter by project"
        className="flex h-7 min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded-md px-1.5 text-xs font-medium text-muted-foreground transition-colors outline-none hover:bg-sidebar-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
      >
        {activeProject ? (
          <ProjectMark
            projectName={activeProject.name}
            iconConfig={projectIconsById.get(activeProject.id) ?? null}
            faviconDataUrl={faviconsByProjectId.get(activeProject.id) ?? null}
            className="size-3.5"
          />
        ) : null}
        <span className="min-w-0 flex-1 truncate text-left">
          <SelectPrimitive.Value placeholder="All projects" />
        </span>
        <ChevronDownIcon className="size-3 shrink-0 opacity-60" />
      </SelectPrimitive.Trigger>
      <SelectPrimitive.Portal>
        <SelectPrimitive.Content
          position="popper"
          sideOffset={4}
          className="z-50 max-h-72 min-w-[var(--radix-select-trigger-width)] overflow-hidden rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-lg"
        >
          <SelectPrimitive.Viewport>
            <ScopeItem value={ALL_PROJECTS}>All projects</ScopeItem>
            {projects.map((project) => (
              <ScopeItem key={project.id} value={project.id}>
                <span className="flex min-w-0 items-center gap-2">
                  <ProjectMark
                    projectName={project.name}
                    iconConfig={projectIconsById.get(project.id) ?? null}
                    faviconDataUrl={faviconsByProjectId.get(project.id) ?? null}
                    className="size-3.5"
                  />
                  <span className="truncate">{project.name}</span>
                </span>
              </ScopeItem>
            ))}
          </SelectPrimitive.Viewport>
        </SelectPrimitive.Content>
      </SelectPrimitive.Portal>
    </SelectPrimitive.Root>
  );
}

function ScopeItem({ value, children }: { value: string; children: ReactNode }) {
  return (
    <SelectPrimitive.Item
      value={value}
      className="relative flex cursor-pointer items-center gap-2 rounded-md py-1.5 pl-2 pr-7 text-xs outline-none select-none focus:bg-accent focus:text-accent-foreground"
    >
      <SelectPrimitive.ItemText>{children}</SelectPrimitive.ItemText>
      <SelectPrimitive.ItemIndicator className="absolute right-2 inline-flex items-center">
        <CheckIcon className="size-3.5" />
      </SelectPrimitive.ItemIndicator>
    </SelectPrimitive.Item>
  );
}
