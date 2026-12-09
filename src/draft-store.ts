// Unified multi-draft store for T3 Inbox + T3 New Thread Compose page.
//
// Works on BOTH Cloudroom v195 (legacy useComposer with setText/clear + stubbed
// useSidebarThreadDraft) AND newer SDK 0.6.58+ hosts (replace/onSubmitted/setSelection):
// - Every T3 Compose draft gets its own unique `draftId` and native Cloudroom
//   `experimental_NewThreadComposer` `draftKey` (`t3-inbox:<draftId>`), so multiple
//   drafts never collide, survive reloads, and preserve mentions & attachments.
// - Native `/` New Thread drafts are also parked on thread navigation and cleared via
//   dual-compat `clearComposerSafely` (`replace` or `clear` or `setText("")`) so
//   native New Thread always starts blank too.
// - Existing-thread unsent drafts retain their composer handle off-screen so both the
//   T3 Notepad indicator and the hover `×` discard button work reliably on v195+.
import { useSyncExternalStore } from "react";
import type { PluginComposerApi } from "@cloudroom-dev/plugin-sdk/app";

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
  /** True once parked or seeded from native compose; controls sidebar card visibility. */
  listed: boolean;
  /** True if parked from native `/` and needs `initialPrompt` seeded on first open in T3 Compose. */
  needsInitialPromptSeed?: boolean;
  createdAt: number;
  updatedAt: number;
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
const PERSIST_DEBOUNCE_MS = 250;

type Listener = () => void;
const listeners = new Set<Listener>();

let state: DraftStoreState = loadInitialState();
let persistTimer: ReturnType<typeof setTimeout> | null = null;
const tombstonedDraftIds = new Set<string>();

// Retained handles (off-screen writes still persist per Cloudroom's composer contract).
let rootNewThreadHandle: CompatComposerHandle | null = null;
let rootNewThreadSnapshot: {
  projectId: string | null;
  text: string;
  attachmentCount: number;
  isSubmitting: boolean;
} | null = null;
const composeDraftHandles = new Map<string, CompatComposerHandle>();
const threadHandles = new Map<string, CompatComposerHandle>();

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

function loadInitialState(): DraftStoreState {
  if (typeof window === "undefined") {
    return { newThreadDrafts: {}, threadDrafts: {}, activeDraftId: null };
  }
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return { newThreadDrafts: {}, threadDrafts: {}, activeDraftId: null };
    const parsed = JSON.parse(raw) as Partial<DraftStoreState>;
    const newThreadDrafts: Record<string, SavedNewThreadDraft> = {};
    if (parsed && typeof parsed.newThreadDrafts === "object" && parsed.newThreadDrafts !== null) {
      for (const [id, entry] of Object.entries(parsed.newThreadDrafts)) {
        if (!entry || typeof entry !== "object") continue;
        const text = typeof entry.text === "string" ? entry.text : "";
        const attachmentCount = typeof entry.attachmentCount === "number" ? entry.attachmentCount : 0;
        if (text.trim().length === 0 && attachmentCount === 0) continue;
        newThreadDrafts[id] = {
          id,
          projectId: typeof entry.projectId === "string" ? entry.projectId : null,
          text,
          attachmentCount,
          listed: entry.listed !== false,
          needsInitialPromptSeed: entry.needsInitialPromptSeed === true,
          createdAt: typeof entry.createdAt === "number" ? entry.createdAt : Date.now(),
          updatedAt: typeof entry.updatedAt === "number" ? entry.updatedAt : Date.now(),
        };
      }
    }
    const threadDrafts: Record<string, SavedThreadDraftPreview> = {};
    if (parsed && typeof parsed.threadDrafts === "object" && parsed.threadDrafts !== null) {
      for (const [tid, entry] of Object.entries(parsed.threadDrafts)) {
        if (!entry || typeof entry !== "object") continue;
        const text = typeof entry.text === "string" ? entry.text : "";
        const attachmentCount = typeof entry.attachmentCount === "number" ? entry.attachmentCount : 0;
        if (text.trim().length === 0 && attachmentCount === 0) continue;
        threadDrafts[tid] = {
          threadId: tid,
          text,
          attachmentCount,
          updatedAt: typeof entry.updatedAt === "number" ? entry.updatedAt : Date.now(),
        };
      }
    }
    return { newThreadDrafts, threadDrafts, activeDraftId: null };
  } catch {
    return { newThreadDrafts: {}, threadDrafts: {}, activeDraftId: null };
  }
}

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
      state = { ...next, activeDraftId: state.activeDraftId };
      emit();
    }
  });
}

function emit() {
  for (const listener of listeners) listener();
}

export function generateDraftId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `draft_${crypto.randomUUID().slice(0, 10)}`;
  }
  return `draft_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

export function draftStorageKeyFor(draftId: string): string {
  return `t3-inbox:${draftId}`;
}

export function getDraftById(draftId: string | null | undefined): SavedNewThreadDraft | null {
  if (!draftId) return null;
  return state.newThreadDrafts[draftId] ?? null;
}

/** Track which T3 Compose draft route is currently mounted on screen. */
export function setActiveComposeDraftId(draftId: string | null) {
  if (state.activeDraftId === draftId) return;
  const prevId = state.activeDraftId;
  let nextDrafts = state.newThreadDrafts;

  // When leaving a T3 Compose draft that has content, ensure it is marked listed.
  if (prevId && prevId !== draftId) {
    const prev = nextDrafts[prevId];
    if (prev) {
      const hasContent = prev.text.trim().length > 0 || prev.attachmentCount > 0;
      if (hasContent && !prev.listed) {
        nextDrafts = {
          ...nextDrafts,
          [prevId]: { ...prev, listed: true, updatedAt: Date.now() },
        };
      } else if (!hasContent) {
        const copy = { ...nextDrafts };
        delete copy[prevId];
        nextDrafts = copy;
      }
    }
  }

  state = { ...state, newThreadDrafts: nextDrafts, activeDraftId: draftId };
  if (nextDrafts !== state.newThreadDrafts) {
    // no-op guard
  }
  schedulePersist();
  emit();
}

/** Called by T3ComposePage when user edits or switches project on a specific draftId. */
export function syncComposeDraft(input: {
  draftId: string;
  projectId: string | null;
  text: string;
  attachmentCount: number;
  handle?: CompatComposerHandle | null;
}) {
  if (tombstonedDraftIds.has(input.draftId)) return;
  if (input.handle) {
    composeDraftHandles.set(input.draftId, input.handle);
  }
  const hasContent = input.text.trim().length > 0 || input.attachmentCount > 0;
  const existing = state.newThreadDrafts[input.draftId];

  if (!hasContent) {
    if (!existing) return;
    const next = { ...state.newThreadDrafts };
    delete next[input.draftId];
    state = { ...state, newThreadDrafts: next };
    schedulePersist();
    emit();
    return;
  }

  if (
    existing &&
    existing.text === input.text &&
    existing.projectId === input.projectId &&
    existing.attachmentCount === input.attachmentCount &&
    !existing.needsInitialPromptSeed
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
        projectId: input.projectId,
        text: input.text,
        attachmentCount: input.attachmentCount,
        // Keep listed true if already listed; new drafts appear as soon as user leaves
        // OR if they already have content and user clicks away.
        listed: existing?.listed ?? false,
        needsInitialPromptSeed: false,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
      },
    },
  };
  schedulePersist();
  emit();
}

/** Update just the selected project for a T3 Compose draft (e.g., from the Hero project picker). */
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

/** Mark a T3 Compose draft as parked/listed when leaving its route (or starting another blank draft). */
export function parkComposeDraft(draftId: string) {
  if (tombstonedDraftIds.has(draftId)) return;
  const existing = state.newThreadDrafts[draftId];
  if (!existing) return;
  const hasContent = existing.text.trim().length > 0 || existing.attachmentCount > 0;
  if (!hasContent) {
    const next = { ...state.newThreadDrafts };
    delete next[draftId];
    state = {
      ...state,
      newThreadDrafts: next,
      activeDraftId: state.activeDraftId === draftId ? null : state.activeDraftId,
    };
    flushDraftStorageNow();
    emit();
    return;
  }
  state = {
    ...state,
    newThreadDrafts: {
      ...state.newThreadDrafts,
      [draftId]: { ...existing, listed: true, updatedAt: Date.now() },
    },
  };
  flushDraftStorageNow();
  emit();
}

/** Delete a draft card after confirmed successful thread spawn. */
export function completeComposeDraftOnSubmit(draftId: string) {
  tombstonedDraftIds.add(draftId);
  composeDraftHandles.delete(draftId);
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
  tombstonedDraftIds.add(draftId);
  const handle = composeDraftHandles.get(draftId);
  if (handle) {
    clearComposerSafely(handle);
    composeDraftHandles.delete(draftId);
  }
  // Also attempt to remove Cloudroom's plugin-new-thread localStorage key directly if present.
  if (typeof window !== "undefined") {
    try {
      const storageKey = draftStorageKeyFor(draftId);
      const needle = encodeURIComponent(storageKey);
      for (let i = window.localStorage.length - 1; i >= 0; i--) {
        const key = window.localStorage.key(i);
        if (key && (key.includes(storageKey) || key.includes(needle))) {
          window.localStorage.removeItem(key);
        }
      }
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
 * Native `/` New Thread fallback tracking:
 * If the user typed in Cloudroom's built-in root compose screen instead of T3 Compose,
 * mirror its snapshot here. Only when the sidebar observes navigation to a thread
 * (`activeThreadId: null -> thr_...`) do we park it as a yellow draft card and clear
 * the native root composer via `clearComposerSafely` — NEVER on project switches!
 */
export function mirrorNativeRootCompose(input: {
  handle: CompatComposerHandle;
  projectId: string | null;
  text: string;
  attachmentCount: number;
  isSubmitting: boolean;
}) {
  rootNewThreadHandle = input.handle;
  rootNewThreadSnapshot = {
    projectId: input.projectId,
    text: input.text,
    attachmentCount: input.attachmentCount,
    isSubmitting: input.isSubmitting,
  };
}

export function clearNativeRootMirrorOnSubmit() {
  rootNewThreadSnapshot = null;
}

export function parkNativeRootDraftOnLeave(): string | null {
  const snap = rootNewThreadSnapshot;
  rootNewThreadSnapshot = null;
  if (!snap || snap.isSubmitting) return null;
  const hasContent = snap.text.trim().length > 0 || snap.attachmentCount > 0;
  if (!hasContent) return null;

  const id = generateDraftId();
  const now = Date.now();
  state = {
    ...state,
    newThreadDrafts: {
      ...state.newThreadDrafts,
      [id]: {
        id,
        projectId: snap.projectId,
        text: snap.text,
        attachmentCount: snap.attachmentCount,
        listed: true,
        needsInitialPromptSeed: true,
        createdAt: now,
        updatedAt: now,
      },
    },
  };
  flushDraftStorageNow();
  emit();

  // Clear Cloudroom's native root composer off-screen so the next visit to `/` starts blank.
  clearComposerSafely(rootNewThreadHandle);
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
  if (threadId in state.threadDrafts) {
    const next = { ...state.threadDrafts };
    delete next[threadId];
    state = { ...state, threadDrafts: next };
    flushDraftStorageNow();
    emit();
  }
  return clearedHost;
}

export function canDiscardThreadDraftOffscreen(threadId: string): boolean {
  return threadHandles.has(threadId);
}

/** Reset internal state (for unit tests only). */
export function _resetDraftStoreForTests() {
  state = { newThreadDrafts: {}, threadDrafts: {}, activeDraftId: null };
  tombstonedDraftIds.clear();
  rootNewThreadHandle = null;
  rootNewThreadSnapshot = null;
  composeDraftHandles.clear();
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
