// Unified multi-draft store for T3 Inbox + T3 New Thread Compose page.
//
// Ground-truth design verified against Cloudroom v195+ and T3 Code:
// - Each T3 Compose draft owns an isolated native Cloudroom `draftKey` (`t3-inbox:<draftId>`),
//   stored by Cloudroom at `room.promptbox.contents-plugin-draft-${encodeURIComponent("t3-inbox:" + id)}-3`.
// - Live composer handles are authoritative (prevents stale 250ms-debounced localStorage from
//   resurrecting cleared drafts).
// - Persisted tombstones prevent discarded/submitted drafts from resurrecting across reload
//   within Cloudroom's 250ms debounce window.
// - Brand-new drafts stay `listed: false` while open (even across Cmd+R reload on that URL),
//   become `listed: true` on leave, sort stably by `createdAt` desc, and freeze preview while open.
// - Per-thread `useHasThreadDraft(threadId)` returns a primitive boolean so typing causes ZERO
//   re-renders in unrelated sidebar rows.
import { useSyncExternalStore } from "react";
import type { PluginComposerApi } from "@cloudroom-dev/plugin-sdk/app";
import {
  areExecutionStatesEqual,
  mergeExecutionState,
  sanitizeSavedDraftExecutionState,
  type SavedDraftExecutionState,
} from "./composer-execution.ts";

export type CompatComposerHandle = PluginComposerApi & {
  setText?: (text: string) => void;
  clear?: () => void;
  onSubmitted?: (listener: () => void) => () => void;
};

export interface SavedNewThreadDraft {
  id: string;
  projectId: string | null;
  text: string;
  attachmentCount: number;
  listed: boolean;
  createdAt: number;
  updatedAt: number;
  /** Saved provider, model, effort, service tier, access mode, and Local/Cloud/Worktree selection. */
  execution?: SavedDraftExecutionState;
}

export interface SavedThreadDraftPreview {
  threadId: string;
  text: string;
  attachmentCount: number;
  updatedAt: number;
}

export interface DraftStoreState {
  newThreadDrafts: Record<string, SavedNewThreadDraft>;
  threadDrafts: Record<string, SavedThreadDraftPreview>;
  /** The T3 Compose draftId currently open on screen, if any. */
  activeDraftId: string | null;
}

const STORAGE_KEY = "room-plugin-t3-inbox:drafts:v3";
const TOMBSTONE_STORAGE_KEY = "room-plugin-t3-inbox:draft-tombstones:v1";
const MAX_PERSISTED_TOMBSTONES = 40;
const CLOUDROOM_PROMPT_PREFIX = "room.promptbox.contents";
const CLOUDROOM_PROMPT_VERSION = "3";
const NATIVE_ROOT_DRAFT_KEY = `${CLOUDROOM_PROMPT_PREFIX}-draft-${CLOUDROOM_PROMPT_VERSION}`;
const PERSIST_DEBOUNCE_MS = 250;

type Listener = () => void;
const listeners = new Set<Listener>();

let persistTimer: ReturnType<typeof setTimeout> | null = null;

// Retained composer handles (off-screen writes still persist in Cloudroom).
let rootNewThreadHandle: CompatComposerHandle | null = null;
const composeDraftHandles = new Map<string, CompatComposerHandle>();
const pendingExecutionByDraftId = new Map<string, SavedDraftExecutionState>();
const threadHandles = new Map<string, CompatComposerHandle>();

function loadTombstones(): Set<string> {
  if (typeof window === "undefined") return new Set();
  try {
    const raw = window.localStorage.getItem(TOMBSTONE_STORAGE_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return new Set(parsed.filter((v): v is string => typeof v === "string").slice(-MAX_PERSISTED_TOMBSTONES));
    }
  } catch {
    // ignore
  }
  return new Set();
}

const tombstonedDraftIds = loadTombstones();

function persistTombstones() {
  if (typeof window === "undefined") return;
  try {
    const trimmed = Array.from(tombstonedDraftIds).slice(-MAX_PERSISTED_TOMBSTONES);
    window.localStorage.setItem(TOMBSTONE_STORAGE_KEY, JSON.stringify(trimmed));
  } catch {
    // ignore
  }
}

export function isDraftTombstoned(draftId: string | null | undefined): boolean {
  if (!draftId) return false;
  return tombstonedDraftIds.has(draftId);
}

function addTombstone(draftId: string) {
  tombstonedDraftIds.add(draftId);
  if (tombstonedDraftIds.size > MAX_PERSISTED_TOMBSTONES) {
    const first = tombstonedDraftIds.values().next().value;
    if (first) tombstonedDraftIds.delete(first);
  }
  persistTombstones();
}

export function extractDraftIdFromComposerKey(key: string | null | undefined): string | null {
  if (!key) return null;
  const pluginPrefix = `${CLOUDROOM_PROMPT_PREFIX}-plugin-draft-`;
  const suffix = `-${CLOUDROOM_PROMPT_VERSION}`;

  if (key.startsWith(pluginPrefix) && key.endsWith(suffix)) {
    const inner = key.slice(pluginPrefix.length, -suffix.length);
    let decoded = inner;
    try {
      decoded = decodeURIComponent(inner);
    } catch {
      // keep inner if malformed
    }
    const exact = decoded.match(/^t3-inbox:(draft_[a-zA-Z0-9_-]+)$/);
    return exact?.[1] ?? null;
  }

  let decoded = key;
  try {
    decoded = decodeURIComponent(key);
  } catch {
    // keep raw
  }
  const direct = decoded.match(/^t3-inbox:(draft_[a-zA-Z0-9_-]+)$/);
  return direct?.[1] ?? null;
}

export function draftStorageKeyFor(draftId: string): string {
  return `t3-inbox:${draftId}`;
}

export function cloudroomPluginDraftLocalStorageKey(draftId: string): string {
  const key = encodeURIComponent(draftStorageKeyFor(draftId).trim());
  return `${CLOUDROOM_PROMPT_PREFIX}-plugin-draft-${key}-${CLOUDROOM_PROMPT_VERSION}`;
}

export function cloudroomThreadDraftLocalStorageKey(threadId: string): string {
  const key = encodeURIComponent(threadId.trim());
  return `${CLOUDROOM_PROMPT_PREFIX}-thread-${key}-${CLOUDROOM_PROMPT_VERSION}`;
}

interface ParsedCloudroomDraft {
  text: string;
  attachmentCount: number;
  raw: string;
}

function parseCloudroomPromptboxRaw(raw: string | null): ParsedCloudroomDraft | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as {
      text?: unknown;
      attachments?: unknown;
      contexts?: unknown;
    };
    const text = typeof parsed.text === "string" ? parsed.text : "";
    const attachments = Array.isArray(parsed.attachments) ? parsed.attachments.length : 0;
    const contexts = Array.isArray(parsed.contexts) ? parsed.contexts.length : 0;
    const attachmentCount = attachments + contexts;
    if (text.trim().length === 0 && attachmentCount === 0) return null;
    return { text, attachmentCount, raw };
  } catch {
    return null;
  }
}

export function readCloudroomPluginDraft(draftId: string): ParsedCloudroomDraft | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(cloudroomPluginDraftLocalStorageKey(draftId));
    return parseCloudroomPromptboxRaw(raw);
  } catch {
    return null;
  }
}

/** Read live text & attachment count from a composer handle (uses live `.draft` getter when present). */
export function readLiveHandleState(handle: CompatComposerHandle): {
  text: string;
  attachmentCount: number;
  projectId: string | null;
} {
  let text = "";
  let attachmentCount = 0;
  try {
    const liveDraft = handle.draft;
    if (liveDraft && typeof liveDraft === "object") {
      text = typeof liveDraft.text === "string" ? liveDraft.text : handle.text ?? "";
      attachmentCount = Array.isArray(liveDraft.attachments)
        ? liveDraft.attachments.length
        : handle.attachmentCount ?? 0;
    } else {
      text = handle.text ?? "";
      attachmentCount = handle.attachmentCount ?? 0;
    }
  } catch {
    text = handle.text ?? "";
    attachmentCount = handle.attachmentCount ?? 0;
  }
  const projectId = handle.scope?.kind === "new-thread" ? handle.scope.projectId ?? null : null;
  return { text, attachmentCount, projectId };
}

export function clearComposerSafely(handle: CompatComposerHandle | null | undefined): boolean {
  if (!handle) return false;
  try {
    if (typeof handle.replace === "function") {
      handle.replace({ text: "", mentions: [], attachments: [] });
      return true;
    }
    if (typeof handle.clear === "function") {
      handle.clear();
      return true;
    }
    if (typeof handle.setText === "function") {
      handle.setText("");
      return true;
    }
  } catch {
    // Handle may no longer be active.
  }
  return false;
}

function currentRouteComposeDraftId(): string | null {
  if (typeof window === "undefined") return null;
  const match = window.location.pathname.match(/\/compose\/(draft_[a-zA-Z0-9_-]+)\/?$/);
  return match?.[1] ?? null;
}

export function loadInitialState(): DraftStoreState {
  if (typeof window === "undefined") {
    return { newThreadDrafts: {}, threadDrafts: {}, activeDraftId: null };
  }
  const newThreadDrafts: Record<string, SavedNewThreadDraft> = {};
  const threadDrafts: Record<string, SavedThreadDraftPreview> = {};
  const routeDraftId = currentRouteComposeDraftId();

  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<DraftStoreState>;
      if (parsed && typeof parsed.newThreadDrafts === "object" && parsed.newThreadDrafts !== null) {
        for (const [id, entry] of Object.entries(parsed.newThreadDrafts)) {
          if (!entry || typeof entry !== "object" || tombstonedDraftIds.has(id)) continue;
          // Ground truth: only retain drafts whose Cloudroom promptbox key still exists!
          const live = readCloudroomPluginDraft(id);
          if (!live) continue;
          // Preserve `listed: false` when reloading the exact brand-new draft URL.
          const isUnlistedCurrentRoute = entry.listed === false && routeDraftId === id;
          const execution = sanitizeSavedDraftExecutionState(entry.execution);
          newThreadDrafts[id] = {
            id,
            projectId: typeof entry.projectId === "string" ? entry.projectId : null,
            text: live.text,
            attachmentCount: live.attachmentCount,
            listed: !isUnlistedCurrentRoute,
            createdAt: typeof entry.createdAt === "number" ? entry.createdAt : Date.now(),
            updatedAt: typeof entry.updatedAt === "number" ? entry.updatedAt : Date.now(),
            ...(execution ? { execution } : {}),
          };
        }
      }
    }

    // Reconcile directly against Cloudroom's live localStorage keys for BOTH plugin drafts
    // and existing threads (building `threadDrafts` strictly from live keys so stale entries never linger).
    const pluginPrefix = `${CLOUDROOM_PROMPT_PREFIX}-plugin-draft-`;
    const threadPrefix = `${CLOUDROOM_PROMPT_PREFIX}-thread-`;
    const suffix = `-${CLOUDROOM_PROMPT_VERSION}`;
    for (let i = 0; i < window.localStorage.length; i++) {
      const k = window.localStorage.key(i);
      if (!k || !k.endsWith(suffix)) continue;
      if (k.startsWith(pluginPrefix)) {
        const inner = k.slice(pluginPrefix.length, -suffix.length);
        let decoded = inner;
        try {
          decoded = decodeURIComponent(inner);
        } catch {
          // ignore
        }
        const match = decoded.match(/^t3-inbox:(draft_[a-zA-Z0-9_-]+)$/);
        const draftId = match?.[1];
        if (!draftId || draftId in newThreadDrafts || tombstonedDraftIds.has(draftId)) continue;
        const parsed = parseCloudroomPromptboxRaw(window.localStorage.getItem(k));
        if (!parsed) continue;
        const now = Date.now();
        newThreadDrafts[draftId] = {
          id: draftId,
          projectId: null,
          text: parsed.text,
          attachmentCount: parsed.attachmentCount,
          listed: routeDraftId !== draftId,
          createdAt: now,
          updatedAt: now,
        };
      } else if (k.startsWith(threadPrefix)) {
        const inner = k.slice(threadPrefix.length, -suffix.length);
        let threadId = inner;
        try {
          threadId = decodeURIComponent(inner);
        } catch {
          // ignore
        }
        if (!threadId) continue;
        const parsed = parseCloudroomPromptboxRaw(window.localStorage.getItem(k));
        if (parsed) {
          threadDrafts[threadId] = {
            threadId,
            text: parsed.text,
            attachmentCount: parsed.attachmentCount,
            updatedAt: Date.now(),
          };
        }
      }
    }
  } catch {
    // Ignore storage errors.
  }

  return { newThreadDrafts, threadDrafts, activeDraftId: null };
}

let state: DraftStoreState = loadInitialState();

export function flushDraftStorageNow() {
  if (persistTimer !== null) {
    clearTimeout(persistTimer);
    persistTimer = null;
  }
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        newThreadDrafts: state.newThreadDrafts,
        threadDrafts: state.threadDrafts,
      }),
    );
  } catch {
    // Ignore storage quota errors.
  }
}

function schedulePersist() {
  if (typeof window === "undefined") return;
  if (persistTimer !== null) clearTimeout(persistTimer);
  persistTimer = setTimeout(() => {
    persistTimer = null;
    flushDraftStorageNow();
  }, PERSIST_DEBOUNCE_MS);
}

if (typeof window !== "undefined") {
  window.addEventListener("pagehide", flushDraftStorageNow);
  window.addEventListener("storage", (event) => {
    if (event.key === STORAGE_KEY) {
      const next = loadInitialState();
      // Preserve our tab's active unlisted draft so another window never promotes it mid-typing.
      const activeId = state.activeDraftId;
      if (activeId && state.newThreadDrafts[activeId] && !state.newThreadDrafts[activeId]!.listed) {
        next.newThreadDrafts[activeId] = state.newThreadDrafts[activeId]!;
      }
      state = { ...next, activeDraftId: activeId };
      emit();
    }
  });
}

function emit() {
  for (const listener of listeners) listener();
}

export function generateDraftId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `draft_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
  }
  return `draft_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
}

export function getDraftById(draftId: string | null | undefined): SavedNewThreadDraft | null {
  if (!draftId) return null;
  return state.newThreadDrafts[draftId] ?? null;
}

/** Track which T3 Compose draft route is currently mounted on screen. */
export function setActiveComposeDraftId(draftId: string | null) {
  if (state.activeDraftId === draftId) return;
  state = { ...state, activeDraftId: draftId };
  emit();
}

/**
 * Sync live edits for a T3 Compose draft.
 * - `allowEmptyDelete` is true only after non-empty content was observed in this session.
 * - Preserves `listed: false` on brand-new drafts while editing.
 * - Does not emit unnecessary sidebar re-renders while typing on an unlisted or frozen active draft
 *   unless visibility-relevant state changed.
 */
export function syncComposeDraft(input: {
  draftId: string;
  projectId: string | null;
  text: string;
  attachmentCount: number;
  execution?: SavedDraftExecutionState;
  allowEmptyDelete?: boolean;
  allowProjectOverwrite?: boolean;
  handle?: CompatComposerHandle | null;
}) {
  if (tombstonedDraftIds.has(input.draftId)) return;
  if (input.handle) {
    composeDraftHandles.set(input.draftId, input.handle);
  }
  if (input.execution) {
    const mergedPending = mergeExecutionState(
      pendingExecutionByDraftId.get(input.draftId),
      input.execution,
    );
    if (mergedPending) {
      pendingExecutionByDraftId.set(input.draftId, mergedPending);
    }
  }

  const hasContent = input.text.trim().length > 0 || input.attachmentCount > 0;
  const existing = state.newThreadDrafts[input.draftId];

  if (!hasContent) {
    if (!existing || !input.allowEmptyDelete) return;
    // Match T3 Code: while editing an already-listed draft, keep its row stable until leave/submit.
    if (existing.listed && state.activeDraftId === input.draftId) {
      if (existing.text === "" && existing.attachmentCount === 0) return;
      state = {
        ...state,
        newThreadDrafts: {
          ...state.newThreadDrafts,
          [input.draftId]: {
            ...existing,
            text: "",
            attachmentCount: 0,
            updatedAt: Date.now(),
          },
        },
      };
      schedulePersist();
      emit();
      return;
    }
    const next = { ...state.newThreadDrafts };
    delete next[input.draftId];
    state = { ...state, newThreadDrafts: next };
    schedulePersist();
    emit();
    return;
  }

  const nextProjectId =
    existing && existing.projectId !== null && !input.allowProjectOverwrite
      ? existing.projectId
      : input.projectId ?? existing?.projectId ?? null;

  const nextExecution = mergeExecutionState(
    mergeExecutionState(existing?.execution, pendingExecutionByDraftId.get(input.draftId)),
    input.execution,
  );

  if (
    existing &&
    existing.text === input.text &&
    existing.projectId === nextProjectId &&
    existing.attachmentCount === input.attachmentCount &&
    areExecutionStatesEqual(existing.execution, nextExecution)
  ) {
    return;
  }

  const now = Date.now();
  state = {
    ...state,
    newThreadDrafts: {
      ...state.newThreadDrafts,
      [input.draftId]: {
        id: input.draftId,
        projectId: nextProjectId,
        text: input.text,
        attachmentCount: input.attachmentCount,
        listed: existing?.listed ?? false,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
        ...(nextExecution ? { execution: nextExecution } : {}),
      },
    },
  };
  schedulePersist();
  emit();
}

/** Update saved execution/picker state (model, effort, cloud/local, access) for a T3 Compose draft. */
export function syncComposeDraftExecution(
  draftId: string,
  execution: SavedDraftExecutionState | undefined,
  options?: { replace?: boolean },
) {
  if (!execution || tombstonedDraftIds.has(draftId)) return;
  const sanitized = sanitizeSavedDraftExecutionState(execution);
  if (!sanitized) return;

  const nextPending = options?.replace
    ? sanitized
    : mergeExecutionState(pendingExecutionByDraftId.get(draftId), sanitized);
  if (nextPending) {
    pendingExecutionByDraftId.set(draftId, nextPending);
  }

  const existing = state.newThreadDrafts[draftId];
  if (!existing) return;

  const nextExecution = options?.replace
    ? sanitized
    : mergeExecutionState(existing.execution, sanitized);
  if (areExecutionStatesEqual(existing.execution, nextExecution)) return;

  state = {
    ...state,
    newThreadDrafts: {
      ...state.newThreadDrafts,
      [draftId]: {
        ...existing,
        ...(nextExecution ? { execution: nextExecution } : {}),
        updatedAt: Date.now(),
      },
    },
  };
  schedulePersist();
  emit();
}

/** Update just the selected project for a T3 Compose draft. */
export function updateComposeDraftProject(draftId: string, projectId: string | null) {
  if (tombstonedDraftIds.has(draftId)) return;
  const existing = state.newThreadDrafts[draftId];
  if (!existing || existing.projectId === projectId) return;
  state = {
    ...state,
    newThreadDrafts: {
      ...state.newThreadDrafts,
      [draftId]: { ...existing, projectId, updatedAt: Date.now() },
    },
  };
  schedulePersist();
  emit();
}

/**
 * Park a T3 Compose draft as a visible yellow card at the top of the sidebar.
 * Trusts the live composer handle even when empty (so clearing & leaving within 250ms
 * never resurrects stale text from Cloudroom's debounced localStorage!).
 */
export function parkComposeDraft(
  draftId: string,
  fallbackProjectId?: string | null,
  fallbackExecution?: SavedDraftExecutionState | null,
) {
  if (tombstonedDraftIds.has(draftId)) return;

  const existing = state.newThreadDrafts[draftId];
  const handle = composeDraftHandles.get(draftId);

  let text: string;
  let attachmentCount: number;
  let handleProjectId: string | null = null;

  if (handle) {
    const live = readLiveHandleState(handle);
    text = live.text;
    attachmentCount = live.attachmentCount;
    handleProjectId = live.projectId;
  } else {
    const fromStorage = readCloudroomPluginDraft(draftId);
    text = fromStorage?.text ?? existing?.text ?? "";
    attachmentCount = fromStorage?.attachmentCount ?? existing?.attachmentCount ?? 0;
  }

  const hasContent = text.trim().length > 0 || attachmentCount > 0;
  if (!hasContent) {
    composeDraftHandles.delete(draftId);
    pendingExecutionByDraftId.delete(draftId);
    if (typeof window !== "undefined") {
      try {
        // Clear underlying Cloudroom promptbox key too so a cleared draft left within
        // Cloudroom's 250ms debounce can never resurrect on Cmd+R reload.
        window.localStorage.removeItem(cloudroomPluginDraftLocalStorageKey(draftId));
      } catch {
        // ignore
      }
    }
    if (existing) {
      const next = { ...state.newThreadDrafts };
      delete next[draftId];
      state = { ...state, newThreadDrafts: next };
      flushDraftStorageNow();
      emit();
    }
    return;
  }

  const mergedExecution = mergeExecutionState(
    mergeExecutionState(existing?.execution, pendingExecutionByDraftId.get(draftId)),
    fallbackExecution ?? undefined,
  );
  const now = Date.now();
  state = {
    ...state,
    newThreadDrafts: {
      ...state.newThreadDrafts,
      [draftId]: {
        id: draftId,
        projectId: existing?.projectId ?? handleProjectId ?? fallbackProjectId ?? null,
        text,
        attachmentCount,
        listed: true,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
        ...(mergedExecution ? { execution: mergedExecution } : {}),
      },
    },
  };
  flushDraftStorageNow();
  emit();
}

/** Delete a draft card after confirmed successful thread spawn. */
export function completeComposeDraftOnSubmit(draftId: string) {
  addTombstone(draftId);
  composeDraftHandles.delete(draftId);
  pendingExecutionByDraftId.delete(draftId);
  if (typeof window !== "undefined") {
    try {
      window.localStorage.removeItem(cloudroomPluginDraftLocalStorageKey(draftId));
    } catch {
      // ignore
    }
  }
  const next = { ...state.newThreadDrafts };
  delete next[draftId];
  state = {
    ...state,
    newThreadDrafts: next,
    activeDraftId: state.activeDraftId === draftId ? null : state.activeDraftId,
  };
  flushDraftStorageNow();
  emit();
}

/** Discard a yellow draft card (from hover X or context menu). */
export function discardNewThreadDraft(draftId: string) {
  addTombstone(draftId);
  pendingExecutionByDraftId.delete(draftId);
  const handle = composeDraftHandles.get(draftId);
  if (handle) {
    clearComposerSafely(handle);
    composeDraftHandles.delete(draftId);
  }
  if (typeof window !== "undefined") {
    try {
      window.localStorage.removeItem(cloudroomPluginDraftLocalStorageKey(draftId));
    } catch {
      // Ignore storage errors.
    }
  }
  if (!(draftId in state.newThreadDrafts)) {
    if (state.activeDraftId === draftId) {
      state = { ...state, activeDraftId: null };
      emit();
    }
    return;
  }
  const next = { ...state.newThreadDrafts };
  delete next[draftId];
  state = {
    ...state,
    newThreadDrafts: next,
    activeDraftId: state.activeDraftId === draftId ? null : state.activeDraftId,
  };
  flushDraftStorageNow();
  emit();
}

/**
 * Migrate any unsent text sitting in Cloudroom's native `/` root compose draft
 * (`room.promptbox.contents-draft-3`) into an isolated T3 Compose yellow draft card
 * and clear the native root draft synchronously.
 */
export function registerNativeRootComposerHandle(handle: CompatComposerHandle) {
  // Only accept Cloudroom's own native `/` root composer (never another plugin's composer!).
  if (handle.key && handle.key !== NATIVE_ROOT_DRAFT_KEY) return;
  if (extractDraftIdFromComposerKey(handle.key) !== null) return;
  rootNewThreadHandle = handle;
}

export function unregisterNativeRootComposerHandle(handle: CompatComposerHandle) {
  if (rootNewThreadHandle === handle) {
    rootNewThreadHandle = null;
  }
}

export function migrateNativeRootDraftIfAny(projectId: string | null = null): string | null {
  let text = "";
  let attachmentCount = 0;
  let rawJson: string | null = null;
  let resolvedProjectId = projectId;

  const handle = rootNewThreadHandle;
  const diskParsed =
    typeof window !== "undefined"
      ? parseCloudroomPromptboxRaw(window.localStorage.getItem(NATIVE_ROOT_DRAFT_KEY))
      : null;

  if (handle) {
    const live = readLiveHandleState(handle);
    if (resolvedProjectId === null && live.projectId) {
      resolvedProjectId = live.projectId;
    }
    if (live.text.trim().length > 0 || live.attachmentCount > 0) {
      text = live.text;
      attachmentCount = live.attachmentCount;
      // Use full disk JSON if text matches (preserves mentions & attachments), else serialize live draft.
      if (diskParsed && diskParsed.text === live.text && diskParsed.attachmentCount === live.attachmentCount) {
        rawJson = diskParsed.raw;
      } else {
        const liveDraft = handle.draft;
        rawJson = JSON.stringify({
          text: live.text,
          ...(liveDraft?.mentions && liveDraft.mentions.length > 0 ? { mentions: liveDraft.mentions } : {}),
          attachments: liveDraft?.attachments ?? [],
        });
      }
    }
  } else if (diskParsed) {
    text = diskParsed.text;
    attachmentCount = diskParsed.attachmentCount;
    rawJson = diskParsed.raw;
  }

  // Detach & clear root handle immediately so an unmounted handle can never duplicate on repeat calls!
  rootNewThreadHandle = null;
  if (handle) {
    clearComposerSafely(handle);
  }
  if (typeof window !== "undefined") {
    try {
      window.localStorage.removeItem(NATIVE_ROOT_DRAFT_KEY);
    } catch {
      // ignore
    }
  }

  if (text.trim().length === 0 && attachmentCount === 0) return null;

  const id = generateDraftId();
  const now = Date.now();

  if (typeof window !== "undefined" && rawJson) {
    try {
      window.localStorage.setItem(cloudroomPluginDraftLocalStorageKey(id), rawJson);
    } catch {
      // ignore
    }
  }

  state = {
    ...state,
    newThreadDrafts: {
      ...state.newThreadDrafts,
      [id]: {
        id,
        projectId: resolvedProjectId,
        text,
        attachmentCount,
        listed: true,
        createdAt: now,
        updatedAt: now,
      },
    },
  };
  flushDraftStorageNow();
  emit();
  return id;
}

/** Existing-thread unsent draft tracking (works on both v195 and 0.6.58+). */
export function registerThreadComposerHandle(threadId: string, handle: CompatComposerHandle) {
  threadHandles.set(threadId, handle);
}

export function upsertThreadDraftPreview(input: {
  threadId: string;
  text: string;
  attachmentCount: number;
  handle?: CompatComposerHandle;
}) {
  if (input.handle) {
    threadHandles.set(input.threadId, input.handle);
  }
  const hasContent = input.text.trim().length > 0 || input.attachmentCount > 0;
  if (!hasContent) {
    if (!(input.threadId in state.threadDrafts)) return;
    const next = { ...state.threadDrafts };
    delete next[input.threadId];
    state = { ...state, threadDrafts: next };
    schedulePersist();
    emit();
    return;
  }

  const prev = state.threadDrafts[input.threadId];
  if (prev && prev.text === input.text && prev.attachmentCount === input.attachmentCount) {
    return;
  }

  state = {
    ...state,
    threadDrafts: {
      ...state.threadDrafts,
      [input.threadId]: {
        threadId: input.threadId,
        text: input.text,
        attachmentCount: input.attachmentCount,
        updatedAt: Date.now(),
      },
    },
  };
  schedulePersist();
  emit();
}

export function discardThreadDraft(threadId: string): boolean {
  const handle = threadHandles.get(threadId);
  const clearedHost = clearComposerSafely(handle);
  if (typeof window !== "undefined") {
    try {
      window.localStorage.removeItem(cloudroomThreadDraftLocalStorageKey(threadId));
    } catch {
      // ignore
    }
  }
  if (threadId in state.threadDrafts) {
    const next = { ...state.threadDrafts };
    delete next[threadId];
    state = { ...state, threadDrafts: next };
    flushDraftStorageNow();
    emit();
  }
  return clearedHost;
}

/** Reset internal state (for unit tests only). */
export function _resetDraftStoreForTests() {
  state = { newThreadDrafts: {}, threadDrafts: {}, activeDraftId: null };
  tombstonedDraftIds.clear();
  rootNewThreadHandle = null;
  composeDraftHandles.clear();
  pendingExecutionByDraftId.clear();
  threadHandles.clear();
  if (persistTimer !== null) {
    clearTimeout(persistTimer);
    persistTimer = null;
  }
  emit();
}

function subscribe(listener: Listener) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): DraftStoreState {
  return state;
}

export function useDraftStore(): DraftStoreState {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/** Narrow selector for new-thread drafts only (immune to typing in existing threads!). */
export function useNewThreadDrafts(): Record<string, SavedNewThreadDraft> {
  return useSyncExternalStore(
    subscribe,
    () => state.newThreadDrafts,
    () => state.newThreadDrafts,
  );
}

/** Narrow selector for active compose draft ID only. */
export function useActiveDraftId(): string | null {
  return useSyncExternalStore(
    subscribe,
    () => state.activeDraftId,
    () => null,
  );
}

/**
 * Per-row primitive boolean selector!
 * Typing in any composer does NOT re-render unrelated ThreadCard / SlimRow rows.
 */
export function useHasThreadDraft(threadId: string): boolean {
  return useSyncExternalStore(
    subscribe,
    () => Boolean(state.threadDrafts[threadId]),
    () => false,
  );
}

export function formatDraftPreview(text: string, attachmentCount: number): string {
  const firstLine =
    text
      .trim()
      .split(/\r?\n/u, 1)[0]
      ?.trim() ?? "";
  if (firstLine.length > 0) return firstLine;
  if (attachmentCount === 1) return "1 attachment";
  if (attachmentCount > 1) return `${attachmentCount} attachments`;
  return "Unsent draft";
}
