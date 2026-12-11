import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import * as PopoverPrimitive from "@radix-ui/react-popover";
import {
  experimental_NewThreadComposer as NewThreadComposer,
  experimental_useSidebarThreads as useSidebarThreads,
  useRoomNavigate,
  useSdk,
  type NewThreadRequest,
  type PluginNavPanelProps,
  type PluginSidebarProject,
} from "@cloudroom-dev/plugin-sdk/app";
import { cn } from "@/lib/utils";
import { usePortalScopeProps } from "../lib/portal-scope";
import { AddProjectDialog } from "./AddProjectDialog";
import {
  adaptExecutionForProjectSwitch,
  findLiveComposerBridge,
  mergeExecutionState,
  resolveNewThreadComposerSeed,
  type SavedDraftExecutionState,
} from "./composer-execution";
import {
  completeComposeDraftOnSubmit,
  draftStorageKeyFor,
  generateDraftId,
  getDraftById,
  isDraftTombstoned,
  parkComposeDraft,
  setActiveComposeDraftId,
  syncComposeDraftExecution,
  updateComposeDraftProject,
  useDraftStore,
} from "./draft-store";
import {
  CheckIcon,
  ChevronDownIcon,
  FolderPlusIcon,
  PlusIcon,
  SearchIcon,
  SparklesIcon,
} from "./lucide-icons";
import { ProjectMark } from "./project-icon";
import { T3_COMPOSER_PLACEHOLDER } from "./t3-composer-markdown";
import { ComposeDetailsFloat } from "./ThreadDetailsFloat";
import { useT3InboxStore } from "./use-t3-inbox-store";

const LAST_PROJECT_STORAGE_KEY = "room-plugin-t3-inbox:last-compose-project";
const NO_PROJECT_SENTINEL = "__no_project__";
const ADD_PROJECT_SENTINEL = "__add_project__";

function readRememberedProjectId(): string | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage.getItem(LAST_PROJECT_STORAGE_KEY);
  } catch {
    return null;
  }
}

function writeRememberedProjectId(projectId: string | null) {
  if (typeof window === "undefined") return;
  try {
    if (projectId) window.localStorage.setItem(LAST_PROJECT_STORAGE_KEY, projectId);
    else window.localStorage.removeItem(LAST_PROJECT_STORAGE_KEY);
  } catch {
    // Ignore storage errors.
  }
}

function matchesNoProjectQuery(query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return (
    "no project".includes(q) ||
    "to no project".includes(q) ||
    "without a project".includes(q) ||
    "personal".includes(q) ||
    "scratch".includes(q) ||
    "none".includes(q) ||
    q.includes("no project") ||
    q.includes("no prod")
  );
}

/**
 * 1-to-1 T3 Code New Thread compose page rendered inside Cloudroom's `navPanel` slot.
 *
 * - Exact T3 hero headline:
 *     "What should we work on in [ProjectName]?" + "or start without a project"
 *     or "What should we work on?" + "[No project]" when in scratch/personal mode.
 * - Clicking the project name opens a searchable T3 combobox with project icons/images,
 *   "No project" (also matches typing "no project" / "to no project"), and "+ Add project…".
 * - Embeds Cloudroom's native `experimental_NewThreadComposer` with per-draft `draftKey`
 *   so every new thread gets its own isolated draft slot while keeping ALL Cloudroom
 *   provider, model, reasoning, Local, Local Worktree, Cloud, and multi-machine pickers.
 */
export function T3ComposePage({ subPath }: PluginNavPanelProps) {
  const navigate = useRoomNavigate();

  const normalizedSubPath = (subPath ?? "").trim().replace(/^\/+|\/+$/g, "");
  const isValidDraftId = /^draft_[A-Za-z0-9]+$/.test(normalizedSubPath);
  const draftId =
    isValidDraftId && !isDraftTombstoned(normalizedSubPath) ? normalizedSubPath : null;

  // Bare `/plugins/t3-inbox/compose` (or returning via Back to a discarded/submitted draft URL)
  // immediately allocates a fresh blank draftId so every New Thread visit has an isolated draftKey.
  useEffect(() => {
    if (!draftId) {
      const freshId = generateDraftId();
      navigate.toPluginPanel("compose", { subPath: freshId, replace: true });
    }
  }, [draftId, navigate]);

  if (!draftId) return null;
  // Keyed by `draftId` so switching Draft A -> Draft B cleanly re-initializes `selectedProjectId`
  // from Draft B's saved record (never leaking Draft A's project into Draft B!).
  return <T3ComposeDraftView key={draftId} draftId={draftId} />;
}

function T3ComposeDraftView({ draftId }: { draftId: string }) {
  const sdk = useSdk();
  const navigate = useRoomNavigate();
  const { projects } = useSidebarThreads();
  const store = useT3InboxStore();
  const draftState = useDraftStore();

  const selectedProjectIdRef = useRef<string | null>(null);
  const composeContainerRef = useRef<HTMLDivElement | null>(null);
  const composerWrapperRef = useRef<HTMLDivElement | null>(null);

  // Frozen seed snapshot for this draftId (only re-seeded intentionally on project switch,
  // never on normal picker edits, so NewThreadComposer stays uncontrolled while preserving
  // saved provider, model, effort, service tier, access mode, and Local/Cloud/Worktree).
  const [seedExecution, setSeedExecution] = useState<SavedDraftExecutionState | null>(
    () => getDraftById(draftId)?.execution ?? null,
  );
  const latestExecutionRef = useRef<SavedDraftExecutionState | undefined>(
    seedExecution ?? undefined,
  );
  const pendingTargetRestoreRef = useRef<{
    target: "cloud" | "vps";
    triggered: boolean;
    expiresAt: number;
    cloudBaseBranch?: string | null;
    cloudEnvironmentId?: string | null;
    cloudInputsApplied: boolean;
  } | null>(
    seedExecution?.executionTarget === "cloud" || seedExecution?.executionTarget === "vps"
      ? {
          target: seedExecution.executionTarget,
          triggered: false,
          expiresAt: Date.now() + 2500,
          cloudBaseBranch: seedExecution.cloudBaseBranch,
          cloudEnvironmentId: seedExecution.cloudEnvironmentId,
          cloudInputsApplied: false,
        }
      : null,
  );

  const armTargetRestore = useCallback((exec: SavedDraftExecutionState | null | undefined) => {
    if (exec?.executionTarget === "cloud" || exec?.executionTarget === "vps") {
      pendingTargetRestoreRef.current = {
        target: exec.executionTarget,
        triggered: false,
        expiresAt: Date.now() + 2500,
        cloudBaseBranch: exec.cloudBaseBranch,
        cloudEnvironmentId: exec.cloudEnvironmentId,
        cloudInputsApplied: false,
      };
    } else {
      pendingTargetRestoreRef.current = null;
    }
  }, []);

  const syncLiveExecution = useCallback(
    (options?: { allowTargetRestore?: boolean }): SavedDraftExecutionState | undefined => {
      const bridge = findLiveComposerBridge(composerWrapperRef.current);
      if (!bridge) return latestExecutionRef.current;

      const pending = pendingTargetRestoreRef.current;
      if (pending) {
        const matches =
          (pending.target === "cloud" && bridge.cloudSelected) ||
          (pending.target === "vps" && bridge.vpsSelected);
        if (matches) {
          if (!pending.cloudInputsApplied) {
            pending.cloudInputsApplied = true;
            if (pending.cloudBaseBranch !== undefined && bridge.setCloudBaseBranch) {
              bridge.setCloudBaseBranch(pending.cloudBaseBranch);
            }
            if (pending.cloudEnvironmentId !== undefined && bridge.setCloudEnvironmentId) {
              bridge.setCloudEnvironmentId(pending.cloudEnvironmentId);
            }
          }
          pendingTargetRestoreRef.current = null;
        } else if (options?.allowTargetRestore !== false) {
          if (!pending.triggered) {
            pending.triggered = true;
            if (pending.target === "vps" && bridge.selectVps) {
              bridge.selectVps();
            } else if (bridge.selectCloud) {
              bridge.selectCloud();
            } else if (typeof window !== "undefined") {
              window.dispatchEvent(new Event("cloudroom:select-cloud"));
            }
            return latestExecutionRef.current;
          }
          if (Date.now() < pending.expiresAt && !bridge.cloudUnavailable) {
            // Wait for the triggered Cloud/VPS selection to commit before reading executionTarget.
            return latestExecutionRef.current;
          }
          pendingTargetRestoreRef.current = null;
        }
      }

      const observed: SavedDraftExecutionState = pendingTargetRestoreRef.current
        ? { ...bridge.state, executionTarget: undefined }
        : bridge.state;
      const merged = mergeExecutionState(latestExecutionRef.current, observed);
      latestExecutionRef.current = merged;
      if (merged) {
        syncComposeDraftExecution(draftId, merged);
      }
      return merged;
    },
    [draftId],
  );

  // Register active compose draft synchronously in useLayoutEffect (before child banner effects)
  // and park it as a visible yellow draft card only when leaving this draft!
  useLayoutEffect(() => {
    setActiveComposeDraftId(draftId);
    return () => {
      const finalExecution = syncLiveExecution({ allowTargetRestore: false });
      parkComposeDraft(draftId, selectedProjectIdRef.current, finalExecution);
      setActiveComposeDraftId(null);
    };
  }, [draftId, syncLiveExecution]);

  // Continuously observe picker changes inside Cloudroom's NewThreadComposer (model, effort,
  // service tier, Local/Worktree/Cloud/VPS, access level) and restore Cloud/VPS target on open.
  useEffect(() => {
    const container = composerWrapperRef.current;
    if (!container || typeof window === "undefined") return undefined;

    let rafId: number | null = null;
    const scheduleSync = () => {
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        syncLiveExecution();
      });
    };

    syncLiveExecution();

    const observer = new MutationObserver(scheduleSync);
    observer.observe(container, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
    });

    const handleUserPointerDown = () => {
      // Never fight an explicit user click inside the composer.
      pendingTargetRestoreRef.current = null;
      scheduleSync();
    };

    const handlePageHide = () => {
      const finalExecution = syncLiveExecution({ allowTargetRestore: false });
      if (finalExecution) {
        syncComposeDraftExecution(draftId, finalExecution);
      }
    };

    container.addEventListener("pointerdown", handleUserPointerDown, { capture: true });
    window.addEventListener("pagehide", handlePageHide);

    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      observer.disconnect();
      container.removeEventListener("pointerdown", handleUserPointerDown, { capture: true });
      window.removeEventListener("pagehide", handlePageHide);
    };
  }, [draftId, syncLiveExecution]);

  const personalProject = useMemo(
    () => projects.find((p) => p.isPersonal) ?? null,
    [projects],
  );
  const regularProjects = useMemo(
    () => projects.filter((p) => !p.isPersonal),
    [projects],
  );
  const projectsById = useMemo(
    () => new Map(projects.map((p) => [p.id, p])),
    [projects],
  );

  // Initial project resolution for this draftId (existing draft's saved project — including null for
  // No project — > remembered > first project > personal).
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(() => {
    const existing = getDraftById(draftId);
    if (existing !== null) return existing.projectId;
    const remembered = readRememberedProjectId();
    if (remembered) return remembered;
    return null;
  });
  const existingOnMountRef = useRef<boolean>(getDraftById(draftId) !== null);
  const [focusSeq, setFocusSeq] = useState(1);
  const [addProjectOpen, setAddProjectOpen] = useState(false);
  selectedProjectIdRef.current = selectedProjectId;

  // First-load fallback once projects finish loading (or if remembered project no longer exists).
  useEffect(() => {
    if (projects.length === 0) return;
    if (selectedProjectId === null) {
      const existing = getDraftById(draftId);
      if (existing !== null) {
        if (existing.projectId && projectsById.has(existing.projectId)) {
          armTargetRestore(latestExecutionRef.current);
          setSelectedProjectId(existing.projectId);
        } else if (existing.projectId === null && personalProject) {
          armTargetRestore(latestExecutionRef.current);
          setSelectedProjectId(personalProject.id);
        }
        return;
      }
      if (existingOnMountRef.current) return;
      const remembered = readRememberedProjectId();
      if (remembered && projectsById.has(remembered)) {
        setSelectedProjectId(remembered);
        return;
      }
      setSelectedProjectId(regularProjects[0]?.id ?? personalProject?.id ?? null);
    } else if (!projectsById.has(selectedProjectId)) {
      setSelectedProjectId(regularProjects[0]?.id ?? personalProject?.id ?? null);
    }
  }, [
    draftId,
    projects.length,
    projectsById,
    regularProjects,
    personalProject,
    selectedProjectId,
    armTargetRestore,
  ]);

  // Keep selectedProjectId in sync if the user changes the project picker inside Cloudroom's composer.
  const liveDraft = draftState.newThreadDrafts[draftId] ?? null;
  useEffect(() => {
    if (
      liveDraft?.projectId &&
      liveDraft.projectId !== selectedProjectId &&
      projectsById.has(liveDraft.projectId)
    ) {
      const prevIsPersonal =
        selectedProjectId === null || projectsById.get(selectedProjectId)?.isPersonal === true;
      const nextIsPersonal = projectsById.get(liveDraft.projectId)?.isPersonal === true;
      const currentExec = syncLiveExecution({ allowTargetRestore: false });
      const adapted = adaptExecutionForProjectSwitch(currentExec, {
        fromPersonal: prevIsPersonal,
        toPersonal: nextIsPersonal,
      });
      latestExecutionRef.current = adapted;
      setSeedExecution(adapted ?? null);
      armTargetRestore(adapted);
      if (adapted) {
        syncComposeDraftExecution(draftId, adapted, { replace: true });
      }
      setSelectedProjectId(liveDraft.projectId);
      writeRememberedProjectId(liveDraft.projectId);
    }
  }, [
    draftId,
    liveDraft?.projectId,
    selectedProjectId,
    projectsById,
    syncLiveExecution,
    armTargetRestore,
  ]);

  const activeProject = selectedProjectId ? projectsById.get(selectedProjectId) ?? null : null;
  const isNoProject = activeProject === null || activeProject.isPersonal;
  const hasDraftContent = Boolean(
    liveDraft && (liveDraft.text.trim().length > 0 || liveDraft.attachmentCount > 0),
  );
  const composerSeedProps = useMemo(
    () => resolveNewThreadComposerSeed(seedExecution),
    [seedExecution],
  );

  const handleChooseProject = (nextProjectId: string | null) => {
    const resolvedId = nextProjectId ?? personalProject?.id ?? null;
    if (resolvedId !== selectedProjectId) {
      const nextProject = resolvedId ? projectsById.get(resolvedId) ?? null : null;
      const nextIsPersonal = nextProject === null || nextProject.isPersonal;
      const currentExec = syncLiveExecution({ allowTargetRestore: false });
      const adapted = adaptExecutionForProjectSwitch(currentExec, {
        fromPersonal: isNoProject,
        toPersonal: nextIsPersonal,
      });
      latestExecutionRef.current = adapted;
      setSeedExecution(adapted ?? null);
      armTargetRestore(adapted);
      if (adapted) {
        syncComposeDraftExecution(draftId, adapted, { replace: true });
      }
    }
    setSelectedProjectId(resolvedId);
    writeRememberedProjectId(resolvedId);
    updateComposeDraftProject(draftId, resolvedId);
    setFocusSeq((n) => n + 1);
  };

  const handleStartBlankDraft = () => {
    const finalExecution = syncLiveExecution({ allowTargetRestore: false });
    parkComposeDraft(draftId, selectedProjectIdRef.current, finalExecution);
    const freshId = generateDraftId();
    navigate.toPluginPanel("compose", { subPath: freshId });
  };

  const handleSubmit = async (request: NewThreadRequest) => {
    const created = await sdk.threads.spawn(request);
    completeComposeDraftOnSubmit(draftId);
    navigate.toThread(created.id);
  };

  return (
    <div
      ref={composeContainerRef}
      className="relative flex h-full min-h-0 flex-1 flex-col overflow-y-auto bg-background"
    >
      {/* Need-to-know T3 Thread Details card for New Thread (Machine + Open in VS Code + Git only when repo exists) */}
      <ComposeDetailsFloat
        projectId={isNoProject ? null : selectedProjectId}
        containerRef={composeContainerRef}
      />

      {/* Subtle top bar when editing a draft with content so starting a second blank thread is 1 click */}
      {hasDraftContent ? (
        <div className="flex shrink-0 items-center justify-start px-4 pt-3">
          <button
            type="button"
            onClick={handleStartBlankDraft}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-border bg-card px-2.5 py-1 text-xs font-medium text-muted-foreground shadow-2xs transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <PlusIcon className="size-3.5" />
            <span>New blank draft</span>
          </button>
        </div>
      ) : null}

      <div className="mx-auto flex w-full max-w-3xl flex-1 flex-col items-center justify-center px-4 py-8 sm:px-6">
        {/* Exact T3 Code Hero Headline */}
        <div className="mb-7 flex w-full flex-col items-center text-center">
          {!isNoProject && activeProject ? (
            <>
              <h1 className="flex flex-wrap items-baseline justify-center gap-x-2 gap-y-1 text-center text-2xl font-normal tracking-tight text-foreground sm:text-3xl">
                <span>What should we work on in</span>
                <span className="inline-flex items-baseline">
                  <HeroProjectPicker
                    activeProject={activeProject}
                    isNoProject={false}
                    projects={regularProjects}
                    hasPersonalProject={personalProject !== null}
                    projectIconsById={store.projectIconsById}
                    faviconsByProjectId={store.faviconsByProjectId}
                    onSelectProject={handleChooseProject}
                    onSelectNoProject={() => handleChooseProject(personalProject?.id ?? null)}
                    onAddProject={() => setAddProjectOpen(true)}
                  />
                  <span>?</span>
                </span>
              </h1>
              {personalProject ? (
                <p className="mt-2.5 flex h-6 items-center justify-center text-sm">
                  <button
                    type="button"
                    onClick={() => handleChooseProject(personalProject.id)}
                    className="cursor-pointer font-medium text-muted-foreground underline-offset-4 transition-colors hover:text-foreground hover:underline focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    or start without a project
                  </button>
                </p>
              ) : null}
            </>
          ) : (
            <>
              <h1 className="text-center text-2xl font-normal tracking-tight text-foreground sm:text-3xl">
                What should we work on?
              </h1>
              <div className="mt-2.5 flex h-6 items-center justify-center text-sm">
                <HeroProjectPicker
                  activeProject={null}
                  isNoProject
                  projects={regularProjects}
                  hasPersonalProject={personalProject !== null}
                  projectIconsById={store.projectIconsById}
                  faviconsByProjectId={store.faviconsByProjectId}
                  onSelectProject={handleChooseProject}
                  onSelectNoProject={() => handleChooseProject(personalProject?.id ?? null)}
                  onAddProject={() => setAddProjectOpen(true)}
                />
              </div>
            </>
          )}
        </div>

        {/* Native Cloudroom New Thread Composer: keeps all providers, models, worktree, Local, Cloud & multi-machine pickers */}
        <div ref={composerWrapperRef} className="w-full">
          <NewThreadComposer
            key={draftId}
            draftKey={draftStorageKeyFor(draftId)}
            defaultProjectId={selectedProjectId ?? undefined}
            {...composerSeedProps}
            focusRequest={focusSeq}
            layout="document"
            placeholder={T3_COMPOSER_PLACEHOLDER}
            onSubmit={handleSubmit}
          />
        </div>
      </div>

      <AddProjectDialog
        open={addProjectOpen}
        hosts={store.hosts}
        defaultProjectsRoot={store.defaultProjectsRoot}
        skipDefaultNavigate
        onClose={() => setAddProjectOpen(false)}
        onCreated={({ projectId }) => {
          handleChooseProject(projectId);
        }}
        onSetProjectIcon={store.setProjectIcon}
      />
    </div>
  );
}

function HeroProjectPicker({
  activeProject,
  isNoProject,
  projects,
  hasPersonalProject,
  projectIconsById,
  faviconsByProjectId,
  onSelectProject,
  onSelectNoProject,
  onAddProject,
}: {
  activeProject: PluginSidebarProject | null;
  isNoProject: boolean;
  projects: readonly PluginSidebarProject[];
  hasPersonalProject: boolean;
  projectIconsById: ReadonlyMap<string, import("./shared").ProjectIconConfig>;
  faviconsByProjectId: ReadonlyMap<string, string | null>;
  onSelectProject: (projectId: string) => void;
  onSelectNoProject: () => void;
  onAddProject: () => void;
}) {
  const portalScopeProps = usePortalScopeProps();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [highlightIndex, setHighlightIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  type PickerOption =
    | { kind: "project"; id: string; project: PluginSidebarProject }
    | { kind: "no-project"; id: typeof NO_PROJECT_SENTINEL }
    | { kind: "add"; id: typeof ADD_PROJECT_SENTINEL };

  const options = useMemo<PickerOption[]>(() => {
    const q = query.trim().toLowerCase();
    const list: PickerOption[] = [];

    // Show "No project" at top when searching for it, or right below projects when browsing.
    const includeNoProject = hasPersonalProject && matchesNoProjectQuery(q);
    if (includeNoProject && q.length > 0) {
      list.push({ kind: "no-project", id: NO_PROJECT_SENTINEL });
    }

    for (const p of projects) {
      if (!q || p.name.toLowerCase().includes(q)) {
        list.push({ kind: "project", id: p.id, project: p });
      }
    }

    if (includeNoProject && q.length === 0) {
      list.push({ kind: "no-project", id: NO_PROJECT_SENTINEL });
    }

    if (!q || "add project".includes(q) || "new project".includes(q)) {
      list.push({ kind: "add", id: ADD_PROJECT_SENTINEL });
    }

    return list;
  }, [projects, hasPersonalProject, query]);

  useEffect(() => {
    setHighlightIndex(0);
  }, [query, open]);

  useEffect(() => {
    if (open) {
      const id = requestAnimationFrame(() => inputRef.current?.focus());
      return () => cancelAnimationFrame(id);
    }
    setQuery("");
    return undefined;
  }, [open]);

  const activateOption = (opt: PickerOption | undefined) => {
    if (!opt) return;
    setOpen(false);
    if (opt.kind === "no-project") {
      onSelectNoProject();
    } else if (opt.kind === "add") {
      onAddProject();
    } else {
      onSelectProject(opt.project.id);
    }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setHighlightIndex((i) => (options.length > 0 ? (i + 1) % options.length : 0));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setHighlightIndex((i) =>
        options.length > 0 ? (i - 1 + options.length) % options.length : 0,
      );
    } else if (event.key === "Enter") {
      event.preventDefault();
      activateOption(options[highlightIndex]);
    } else if (event.key === "Escape") {
      event.preventDefault();
      setOpen(false);
    }
  };

  return (
    <PopoverPrimitive.Root open={open} onOpenChange={setOpen}>
      <PopoverPrimitive.Trigger asChild>
        {isNoProject ? (
          <button
            type="button"
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-md px-2 py-0.5 text-sm font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <SparklesIcon className="size-3.5 text-muted-foreground" />
            <span>No project</span>
            <ChevronDownIcon className="size-3.5 opacity-70" />
          </button>
        ) : (
          <button
            type="button"
            className="inline-flex max-w-full cursor-pointer items-center gap-1.5 rounded-md border-b border-dashed border-muted-foreground/45 px-1 font-medium text-foreground underline-offset-4 transition-colors hover:border-foreground/70 hover:bg-accent/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {activeProject ? (
              <ProjectMark
                projectName={activeProject.name}
                iconConfig={projectIconsById.get(activeProject.id)}
                faviconDataUrl={faviconsByProjectId.get(activeProject.id)}
                className="size-5 shrink-0 self-center"
              />
            ) : null}
            <span className="truncate">{activeProject?.name ?? "Choose a project"}</span>
          </button>
        )}
      </PopoverPrimitive.Trigger>

      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content
          {...portalScopeProps}
          align="center"
          sideOffset={8}
          className="z-50 w-72 overflow-hidden rounded-xl border border-border bg-popover p-1.5 text-popover-foreground shadow-xl outline-none"
        >
          <div className="relative mb-1.5">
            <SearchIcon className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <input
              ref={inputRef}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder="Search projects or type 'no project'…"
              aria-label="Search projects"
              className="h-8 w-full rounded-lg border border-input bg-background pl-8 pr-2.5 text-xs text-foreground outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring"
            />
          </div>

          <div
            role="listbox"
            aria-label="Projects"
            className="max-h-64 overflow-y-auto"
          >
            {options.length === 0 ? (
              <p className="px-2.5 py-4 text-center text-xs text-muted-foreground">
                No matching projects.
              </p>
            ) : (
              options.map((opt, idx) => {
                const highlighted = idx === highlightIndex;
                if (opt.kind === "no-project") {
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      role="option"
                      aria-selected={isNoProject}
                      onMouseEnter={() => setHighlightIndex(idx)}
                      onClick={() => activateOption(opt)}
                      className={cn(
                        "flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors",
                        highlighted
                          ? "bg-accent text-accent-foreground"
                          : "text-popover-foreground hover:bg-accent hover:text-accent-foreground",
                      )}
                    >
                      <SparklesIcon className="size-4 shrink-0 text-muted-foreground" />
                      <div className="min-w-0 flex-1">
                        <div className="truncate font-medium">No project</div>
                        <div className="truncate text-[10px] text-muted-foreground">
                          Start without tying to a repo
                        </div>
                      </div>
                      {isNoProject ? <CheckIcon className="size-3.5 shrink-0 text-primary" /> : null}
                    </button>
                  );
                }

                if (opt.kind === "add") {
                  return (
                    <div key={opt.id}>
                      {options.length > 1 ? <div className="my-1 h-px bg-border" /> : null}
                      <button
                        type="button"
                        role="option"
                        aria-selected={false}
                        onMouseEnter={() => setHighlightIndex(idx)}
                        onClick={() => activateOption(opt)}
                        className={cn(
                          "flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs font-medium transition-colors",
                          highlighted
                            ? "bg-accent text-accent-foreground"
                            : "text-primary hover:bg-accent",
                        )}
                      >
                        <FolderPlusIcon className="size-4 shrink-0" />
                        <span>Add project…</span>
                      </button>
                    </div>
                  );
                }

                const isSelected = !isNoProject && activeProject?.id === opt.project.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    onMouseEnter={() => setHighlightIndex(idx)}
                    onClick={() => activateOption(opt)}
                    className={cn(
                      "flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors",
                      highlighted
                        ? "bg-accent text-accent-foreground"
                        : "text-popover-foreground hover:bg-accent hover:text-accent-foreground",
                    )}
                  >
                    <ProjectMark
                      projectName={opt.project.name}
                      iconConfig={projectIconsById.get(opt.project.id)}
                      faviconDataUrl={faviconsByProjectId.get(opt.project.id)}
                      className="size-4 shrink-0"
                    />
                    <span className="min-w-0 flex-1 truncate font-medium">{opt.project.name}</span>
                    {isSelected ? <CheckIcon className="size-3.5 shrink-0 text-primary" /> : null}
                  </button>
                );
              })
            )}
          </div>
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  );
}
