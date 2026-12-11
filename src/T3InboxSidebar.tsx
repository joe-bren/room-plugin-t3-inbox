import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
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
import { usePortalScopeProps } from "../lib/portal-scope";
import { CheckIcon, ChevronDownIcon, FolderPlusIcon, PlusIcon, SquarePenIcon } from "./lucide-icons";
import { AddProjectDialog } from "./AddProjectDialog";
import {
  generateDraftId,
  migrateNativeRootDraftIfAny,
  parkComposeDraft,
  useActiveDraftId,
  useNewThreadDrafts,
} from "./draft-store";
import {
  partitionT3Inbox,
  SETTLED_INITIAL_COUNT,
  SETTLED_PAGE_COUNT,
  threadDisplayTitle,
} from "./inbox-model";
import { SidebarDirectorSlot } from "./DirectorSlot";
import { IssueDialog } from "./IssueDialog";
import { SidebarMacSwitcher } from "./MacSwitcher";
import { ProjectIconPickerDialog, ProjectMark } from "./project-icon";
import { CustomSnoozeDialog } from "./SnoozeControls";
import { useHideCloudroomSideChatButton } from "./ThreadDetailsFloat";
import { SidebarDraftBlock, SlimRow, ThreadCard } from "./ThreadRow";
import { useT3InboxStore } from "./use-t3-inbox-store";

const ALL_PROJECTS = "__all__";
const ADD_PROJECT_ITEM = "__add_project__";

// Event buses so Command Palette entries can trigger sidebar actions.
const addProjectListeners = new Set<() => void>();
export function triggerOpenAddProjectDialog() {
  for (const listener of addProjectListeners) listener();
}

const newBlankDraftListeners = new Set<() => void>();
export function triggerOpenNewBlankDraft() {
  for (const listener of newBlankDraftListeners) listener();
}

/**
 * Exact 1-to-1 T3 Code Inbox Sidebar for Cloudroom:
 * - Sticky top: All Projects scope selector (with icons & "Add project…") + "+" button + unread pill
 * - Flex middle (scrollable): Yellow multi-draft cards → Pinned → Inbox
 * - Sticky bottom (always anchored above Archived/footer):
 *     1. Working (collapsible)
 *     2. Snoozed (collapsible)
 *     3. Settled (collapsible, paginated)
 */
export function T3InboxSidebar({ activeThreadId, onNavigate }: PluginThreadListProps) {
  const { status, threads, projects } = useSidebarThreads();
  const { providers } = useProviders();
  const { values: settingsValues } = useSettings();
  const navigate = useRoomNavigate();
  const store = useT3InboxStore();
  const newThreadDrafts = useNewThreadDrafts();
  const activeDraftId = useActiveDraftId();

  const workingShelfEnabled = settingsValues?.workingShelfEnabled !== false;
  const showHostName = settingsValues?.showHostName !== false;
  const showBranchInSubtitle = settingsValues?.showBranchInSubtitle === true;
  const autoAdvanceOnPark = settingsValues?.autoAdvanceOnPark !== false;
  const autoSettleHours =
    typeof settingsValues?.autoSettleHours === "number" ? settingsValues.autoSettleHours : 72;
  const autoSettleOnPrMerge = settingsValues?.autoSettleOnPrMerge !== false;
  const replaceDefaultNewThread = settingsValues?.replaceDefaultNewThread !== false;
  const showMacSwitcher = settingsValues?.showMacSwitcher !== false;
  useHideCloudroomSideChatButton(settingsValues?.showThreadDetailsCard !== false);

  const [scope, setScope] = useState<string>(ALL_PROJECTS);
  const [workingExpanded, setWorkingExpanded] = useState(false);
  const [snoozedExpanded, setSnoozedExpanded] = useState(false);
  const [settledExpanded, setSettledExpanded] = useState(false);
  const [settledLimit, setSettledLimit] = useState(SETTLED_INITIAL_COUNT);

  const [addProjectOpen, setAddProjectOpen] = useState(false);
  const [customSnoozeThreadId, setCustomSnoozeThreadId] = useState<string | null>(null);
  const [issueThreadId, setIssueThreadId] = useState<string | null>(null);
  const [iconProjectId, setIconProjectId] = useState<string | null>(null);

  const scopedProjectId = scope === ALL_PROJECTS ? null : scope;
  const scopedProjectIdRef = useRef<string | null>(scopedProjectId);
  scopedProjectIdRef.current = scopedProjectId;

  const openFreshBlankDraft = useCallback(() => {
    if (activeDraftId) {
      parkComposeDraft(activeDraftId);
    } else {
      migrateNativeRootDraftIfAny();
    }
    if (scopedProjectIdRef.current) {
      try {
        window.localStorage.setItem(
          "room-plugin-t3-inbox:last-compose-project",
          scopedProjectIdRef.current,
        );
      } catch {
        // Ignore storage errors.
      }
    }
    const freshId = generateDraftId();
    navigate.toPluginPanel("compose", { subPath: freshId });
    onNavigate();
  }, [activeDraftId, navigate, onNavigate]);

  const openFreshBlankDraftRef = useRef(openFreshBlankDraft);
  openFreshBlankDraftRef.current = openFreshBlankDraft;

  useEffect(() => {
    const open = () => setAddProjectOpen(true);
    addProjectListeners.add(open);
    return () => {
      addProjectListeners.delete(open);
    };
  }, []);

  useEffect(() => {
    const run = () => openFreshBlankDraftRef.current();
    newBlankDraftListeners.add(run);
    return () => {
      newBlankDraftListeners.delete(run);
    };
  }, []);

  // Replace Cloudroom's Cmd+N shortcut and built-in sidebar "New thread" button
  // so every New Thread action opens our T3 New Thread page with a fresh blank draft!
  useEffect(() => {
    if (!replaceDefaultNewThread || typeof window === "undefined") return undefined;

    const isMac =
      typeof navigator !== "undefined" && /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent);

    const handleKeyDown = (event: KeyboardEvent) => {
      const mod = isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
      if (!mod || event.shiftKey || event.altKey) return;
      if (event.key.toLowerCase() !== "n") return;
      event.preventDefault();
      event.stopImmediatePropagation();
      openFreshBlankDraftRef.current();
    };

    const handleClick = (event: MouseEvent) => {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
        return;
      }
      const target = event.target as HTMLElement | null;
      if (!target) return;
      const control = target.closest<HTMLElement>("button, a");
      if (!control || control.hasAttribute("data-t3-inbox-control")) return;
      if (!control.closest("aside, nav, [data-sidebar]")) return;

      const aria = (control.getAttribute("aria-label") ?? "").trim();
      const title = (control.getAttribute("title") ?? "").trim();
      const text = (control.textContent ?? "").trim();
      const isNativeNewThread =
        /^new thread(?:\s*\(|$)/i.test(aria) ||
        /^new thread(?:\s*\(|$)/i.test(title) ||
        /^new thread(?:\s*⌘|\s*ctrl|$)/i.test(text);
      if (!isNativeNewThread) return;

      event.preventDefault();
      event.stopImmediatePropagation();
      openFreshBlankDraftRef.current();
    };

    window.addEventListener("keydown", handleKeyDown, { capture: true });
    document.addEventListener("click", handleClick, { capture: true });
    return () => {
      window.removeEventListener("keydown", handleKeyDown, { capture: true });
      document.removeEventListener("click", handleClick, { capture: true });
    };
  }, [replaceDefaultNewThread]);

  // If the user lands on Cloudroom's native `/` route (cold launch, back button, etc.),
  // migrate any unsent native root draft into a yellow card and redirect to T3 New Thread.
  useEffect(() => {
    if (!replaceDefaultNewThread || typeof window === "undefined") return undefined;
    const maybeRedirectRoot = () => {
      if (activeThreadId !== null) {
        migrateNativeRootDraftIfAny();
        return;
      }
      if (window.location.pathname === "/") {
        migrateNativeRootDraftIfAny();
        navigate.toPluginPanel("compose", { subPath: generateDraftId(), replace: true });
      }
    };
    maybeRedirectRoot();
    window.addEventListener("popstate", maybeRedirectRoot);
    return () => {
      window.removeEventListener("popstate", maybeRedirectRoot);
    };
  }, [replaceDefaultNewThread, activeThreadId, activeDraftId, navigate]);

  const projectsById = useMemo(
    () => new Map(projects.map((project) => [project.id, project])),
    [projects],
  );

  const providerById = useMemo(
    () => new Map(providers.map((provider) => [provider.id, provider])),
    [providers],
  );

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
    [
      threads,
      store.lifecycleById,
      scopedProjectId,
      workingShelfEnabled,
      autoSettleHours,
      store.nowMs,
    ],
  );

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

  // Exact T3 Code draft listing rule:
  // - Brand-new drafts (`listed === false`) NEVER appear while you are still on them.
  // - Once you leave a draft with content, `listed` becomes `true` and it stays listed
  //   (including while reopened so its row doesn't jump around) until sent or discarded.
  // - Sorted by `createdAt` desc (T3 order) so editing a reopened draft never reorders rows.
  const visibleDrafts = useMemo(() => {
    const scopedIsPersonal =
      scopedProjectId !== null && projectsById.get(scopedProjectId)?.isPersonal === true;
    const drafts = Object.values(newThreadDrafts).filter((draft) => {
      if (!draft.listed) return false;
      if (scopedProjectId !== null) {
        const matchesScope =
          draft.projectId === scopedProjectId || (scopedIsPersonal && draft.projectId === null);
        if (!matchesScope) return false;
      }
      const hasContent = draft.text.trim().length > 0 || draft.attachmentCount > 0;
      return hasContent || draft.id === activeDraftId;
    });
    return drafts.sort((a, b) => b.createdAt - a.createdAt);
  }, [newThreadDrafts, activeDraftId, scopedProjectId, projectsById]);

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

  const hasBottomShelves =
    partitioned.working.length > 0 ||
    partitioned.snoozed.length > 0 ||
    partitioned.settled.length > 0;

  const customSnoozeThread = customSnoozeThreadId
    ? threads.find((t) => t.id === customSnoozeThreadId) ?? null
    : null;
  const issueThread = issueThreadId ? threads.find((t) => t.id === issueThreadId) ?? null : null;
  const iconProject = iconProjectId ? projectsById.get(iconProjectId) ?? null : null;

  const handleToggleProjectScope = useCallback((projectId: string) => {
    setScope((prev) => (prev === projectId ? ALL_PROJECTS : projectId));
  }, []);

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
        childThreads={childrenByParentId.get(thread.id) ?? EMPTY_THREADS}
        provider={providerById.get(thread.providerId) ?? null}
        isActive={thread.id === activeThreadId}
        isScopedToProject={scopedProjectId === thread.projectId}
        isRegeneratingTitle={store.regeneratingTitleIds.has(thread.id)}
        showHostName={showHostName}
        showBranchInSubtitle={showBranchInSubtitle}
        autoSettleOnPrMerge={autoSettleOnPrMerge}
        onNavigate={onNavigate}
        onSettle={handleSettle}
        onAutoSettleOnPrMerge={store.settleOnPrMerge}
        onUnsettle={store.unsettle}
        onSetAutoSettleDisabled={store.setAutoSettleDisabled}
        onSnooze={handleSnooze}
        onUnsnooze={store.unsnooze}
        onAcknowledgeWoke={store.acknowledgeWoke}
        onRegenerateTitle={store.regenerateTitle}
        onRequestCustomSnooze={setCustomSnoozeThreadId}
        onRequestEditIssues={setIssueThreadId}
        onRequestEditProjectIcon={setIconProjectId}
        onToggleProjectScope={handleToggleProjectScope}
      />
    );
  };

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      {/* Top-left Switch Mac dropdown (portaled right above Cloudroom's "New thread" button) */}
      <SidebarMacSwitcher enabled={showMacSwitcher} />

      {/* Keep Cloudroom's Director plugin button visible directly beneath the Loops button */}
      <SidebarDirectorSlot />

      {/* STICKY TOP: All Projects scope selector + T3 New Blank Thread + T3 Add Project (+) */}
      <div className="sticky top-0 z-10 flex shrink-0 items-center gap-1 bg-sidebar px-2 pb-1.5 pt-0.5">
        <ProjectScopeSelect
          value={scope}
          projects={projects}
          projectIconsById={store.projectIconsById}
          faviconsByProjectId={store.faviconsByProjectId}
          onChange={(next) => {
            if (next === ADD_PROJECT_ITEM) {
              setAddProjectOpen(true);
              return;
            }
            setScope(next);
          }}
        />
        {partitioned.unreadCount > 0 ? (
          <span
            title={`${partitioned.unreadCount} unread / needs attention`}
            className="inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-primary/12 px-1.5 text-[11px] font-medium tabular-nums text-primary"
          >
            {partitioned.unreadCount}
          </span>
        ) : null}
        <button
          type="button"
          data-t3-inbox-control=""
          aria-label="New thread (T3 blank draft)"
          title="New thread (⌘N)"
          onClick={openFreshBlankDraft}
          className="inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
        >
          <SquarePenIcon className="size-3.5" />
        </button>
        <button
          type="button"
          data-t3-inbox-control=""
          aria-label="Add project"
          title="Add project (T3)"
          onClick={() => setAddProjectOpen(true)}
          className="inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
        >
          <PlusIcon className="size-3.5" />
        </button>
      </div>

      {/* SCROLLABLE MIDDLE: Yellow Multi-Drafts → Pinned → Inbox */}
      <div className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-2">
        <SidebarDraftBlock
          drafts={visibleDrafts}
          activeDraftId={activeDraftId}
          projectsById={projectsById}
          projectIconsById={store.projectIconsById}
          faviconsByProjectId={store.faviconsByProjectId}
          onNavigate={onNavigate}
        />

        {status === "loading" ? null : status === "error" ? (
          <p role="status" className="px-2 py-6 text-center text-xs text-muted-foreground">
            Could not load threads.
          </p>
        ) : partitioned.pinned.length === 0 &&
          partitioned.inbox.length === 0 &&
          visibleDrafts.length === 0 ? (
          <p role="status" className="px-2 py-8 text-center text-xs text-muted-foreground">
            {hasBottomShelves ? "Inbox zero" : "No active threads."}
          </p>
        ) : (
          <>
            {partitioned.pinned.length > 0 ? (
              <section aria-label="Pinned">
                <StaticSectionHeader label="Pinned" />
                <ul className="flex flex-col">{partitioned.pinned.map(renderCard)}</ul>
              </section>
            ) : null}

            {partitioned.inbox.length > 0 ? (
              <section aria-label="Inbox">
                {partitioned.pinned.length > 0 ? <StaticSectionHeader label="Inbox" /> : null}
                <ul className="flex flex-col">{partitioned.inbox.map(renderCard)}</ul>
              </section>
            ) : null}
          </>
        )}
      </div>

      {/* STICKY BOTTOM: Working, Snoozed, and Settled anchored at the very bottom (above Archived) */}
      {hasBottomShelves ? (
        <div className="sticky bottom-0 z-10 mt-auto max-h-[45%] shrink-0 overflow-y-auto border-t border-sidebar-border/70 bg-sidebar px-1.5 py-1">
          {/* Working (collapsible) */}
          {partitioned.working.length > 0 ? (
            <section aria-label="Working">
              <CollapsibleSectionHeader
                label="Working"
                count={partitioned.working.length}
                expanded={workingExpanded}
                onToggle={() => setWorkingExpanded((prev) => !prev)}
                accent="working"
              />
              {renderedWorking.length > 0 ? (
                <ul className="flex max-h-56 flex-col overflow-y-auto pb-1">
                  {renderedWorking.map(renderCard)}
                </ul>
              ) : null}
            </section>
          ) : null}

          {/* Snoozed (collapsible) */}
          {partitioned.snoozed.length > 0 ? (
            <section aria-label="Snoozed">
              <CollapsibleSectionHeader
                label="Snoozed"
                count={partitioned.snoozed.length}
                expanded={snoozedExpanded}
                onToggle={() => setSnoozedExpanded((prev) => !prev)}
              />
              {renderedSnoozed.length > 0 ? (
                <ul className="flex max-h-48 flex-col gap-px overflow-y-auto pb-1">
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
                      isRegeneratingTitle={store.regeneratingTitleIds.has(thread.id)}
                      onNavigate={onNavigate}
                      onRestore={store.unsnooze}
                      onSettle={handleSettle}
                      onSetAutoSettleDisabled={store.setAutoSettleDisabled}
                      onSnooze={handleSnooze}
                      onRegenerateTitle={store.regenerateTitle}
                      onRequestCustomSnooze={setCustomSnoozeThreadId}
                      onRequestEditIssues={setIssueThreadId}
                      onRequestEditProjectIcon={setIconProjectId}
                      onToggleProjectScope={handleToggleProjectScope}
                    />
                  ))}
                </ul>
              ) : null}
            </section>
          ) : null}

          {/* Settled (always at the very bottom, right above Archived) */}
          {partitioned.settled.length > 0 ? (
            <section aria-label="Settled">
              <CollapsibleSectionHeader
                label="Settled"
                count={partitioned.settled.length}
                expanded={settledExpanded}
                onToggle={() => setSettledExpanded((prev) => !prev)}
              />
              {renderedSettled.length > 0 ? (
                <div className="max-h-56 overflow-y-auto pb-1">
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
                        isRegeneratingTitle={store.regeneratingTitleIds.has(thread.id)}
                        onNavigate={onNavigate}
                        onRestore={store.unsettle}
                        onSettle={handleSettle}
                        onSetAutoSettleDisabled={store.setAutoSettleDisabled}
                        onSnooze={handleSnooze}
                        onRegenerateTitle={store.regenerateTitle}
                        onRequestCustomSnooze={setCustomSnoozeThreadId}
                        onRequestEditIssues={setIssueThreadId}
                        onRequestEditProjectIcon={setIconProjectId}
                        onToggleProjectScope={handleToggleProjectScope}
                      />
                    ))}
                  </ul>
                  {settledExpanded && hiddenSettledCount > 0 ? (
                    <button
                      type="button"
                      onClick={() => setSettledLimit((limit) => limit + SETTLED_PAGE_COUNT)}
                      className="mt-1 w-full cursor-pointer rounded-md px-2.5 py-1.5 text-left text-xs text-muted-foreground transition-colors hover:bg-sidebar-accent/60 hover:text-foreground"
                    >
                      Show {Math.min(hiddenSettledCount, SETTLED_PAGE_COUNT)} more (
                      {hiddenSettledCount} older)
                    </button>
                  ) : null}
                </div>
              ) : null}
            </section>
          ) : null}
        </div>
      ) : null}

      {/* T3 Add Project Dialog */}
      {addProjectOpen ? (
        <AddProjectDialog
          open
          hosts={store.hosts}
          defaultProjectsRoot={store.defaultProjectsRoot}
          skipDefaultNavigate
          onClose={() => setAddProjectOpen(false)}
          onCreated={({ projectId }) => {
            try {
              window.localStorage.setItem("room-plugin-t3-inbox:last-compose-project", projectId);
            } catch {
              // Ignore storage errors.
            }
            setScope(projectId);
            navigate.toPluginPanel("compose", { subPath: generateDraftId() });
            onNavigate();
          }}
          onSetProjectIcon={store.setProjectIcon}
        />
      ) : null}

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
          <span aria-hidden className="size-1.5 shrink-0 animate-pulse rounded-full bg-sky-500" />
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
  const portalScopeProps = usePortalScopeProps();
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
          {...portalScopeProps}
          position="popper"
          sideOffset={4}
          className="z-50 max-h-80 min-w-[var(--radix-select-trigger-width)] overflow-hidden rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-lg"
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
            <SelectPrimitive.Separator className="my-1 h-px bg-border" />
            <SelectPrimitive.Item
              value={ADD_PROJECT_ITEM}
              className="relative flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-xs font-medium text-primary outline-none select-none transition-colors hover:bg-accent hover:text-accent-foreground focus:bg-accent focus:text-accent-foreground data-[highlighted]:bg-accent data-[highlighted]:text-accent-foreground"
            >
              <FolderPlusIcon className="size-3.5 shrink-0" />
              <SelectPrimitive.ItemText>Add project…</SelectPrimitive.ItemText>
            </SelectPrimitive.Item>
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
      className="relative flex cursor-pointer items-center gap-2 rounded-md py-1.5 pl-2 pr-7 text-xs outline-none select-none transition-colors hover:bg-accent hover:text-accent-foreground focus:bg-accent focus:text-accent-foreground data-[highlighted]:bg-accent data-[highlighted]:text-accent-foreground"
    >
      <SelectPrimitive.ItemText>{children}</SelectPrimitive.ItemText>
      <SelectPrimitive.ItemIndicator className="absolute right-2 inline-flex items-center">
        <CheckIcon className="size-3.5" />
      </SelectPrimitive.ItemIndicator>
    </SelectPrimitive.Item>
  );
}
