// Multi-draft client store modeled 1-to-1 after T3 Code:
// - Every unfinished new-thread draft gets its own unique ID so you can hold
//   multiple independent yellow drafts at the top of the sidebar.
// - Leaving a new thread snapshots the draft and marks the next blank New Thread
//   to start completely empty instead of reopening the previous draft.
import { useSyncExternalStore } from "react";

export interface SavedNewThreadDraft {
  id: string;
  projectId: string | null;
  text: string;
  attachmentCount: number;
  createdAt: number;
  updatedAt: number;
}

export interface SavedThreadDraftPreview {
  threadId: string;
  text: string;
  attachmentCount: number;
  updatedAt: number;
}

interface DraftStoreState {
  /** Independent unfinished new-thread drafts keyed by unique draftId. */
  newThreadDrafts: Record<string, SavedNewThreadDraft>;
  /** Preview snippets for existing threads holding unsent text. */
  threadDrafts: Record<string, SavedThreadDraftPreview>;
  /** The draftId currently open in the new-thread composer (if any). */
  activeDraftId: string | null;
}

const STORAGE_KEY = "room-plugin-t3-inbox:drafts:v2";

type Listener = () => void;
const listeners = new Set<Listener>();

let state: DraftStoreState = loadInitialState();

// Ephemeral navigation handoff flags (never persisted).
let pendingOpenDraftId: string | null = null;
let shouldClearNextBlankCompose = false;

function loadInitialState(): DraftStoreState {
  if (typeof window === "undefined") {
    return { newThreadDrafts: {}, threadDrafts: {}, activeDraftId: null };
  }
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return { newThreadDrafts: {}, threadDrafts: {}, activeDraftId: null };
    const parsed = JSON.parse(raw) as Partial<DraftStoreState>;
    return {
      newThreadDrafts:
        parsed && typeof parsed.newThreadDrafts === "object" && parsed.newThreadDrafts !== null
          ? parsed.newThreadDrafts
          : {},
      threadDrafts:
        parsed && typeof parsed.threadDrafts === "object" && parsed.threadDrafts !== null
          ? parsed.threadDrafts
          : {},
      activeDraftId: null,
    };
  } catch {
    return { newThreadDrafts: {}, threadDrafts: {}, activeDraftId: null };
  }
}

function persistState() {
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
    // Ignore storage errors.
  }
}

function emit() {
  for (const listener of listeners) listener();
}

function generateDraftId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `draft_${crypto.randomUUID().slice(0, 10)}`;
  }
  return `draft_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

const activeClearers = new Map<string, () => void>();
let activeNewThreadSwitcher: ((draft: SavedNewThreadDraft) => void) | null = null;

export function registerComposerClearer(key: string, clear: () => void): () => void {
  activeClearers.set(key, clear);
  return () => {
    if (activeClearers.get(key) === clear) {
      activeClearers.delete(key);
    }
  };
}

export function registerActiveNewThreadSwitcher(
  switcher: (draft: SavedNewThreadDraft) => void,
): () => void {
  activeNewThreadSwitcher = switcher;
  return () => {
    if (activeNewThreadSwitcher === switcher) {
      activeNewThreadSwitcher = null;
    }
  };
}

/** Called right before navigating to compose from a yellow draft card click. */
export function prepareOpenSavedDraft(draftId: string) {
  const draft = state.newThreadDrafts[draftId];
  if (activeNewThreadSwitcher && draft) {
    // Already mounted on the new-thread screen — switch live so current text gets parked first.
    pendingOpenDraftId = null;
    shouldClearNextBlankCompose = false;
    activeNewThreadSwitcher(draft);
    return;
  }
  pendingOpenDraftId = draftId;
  shouldClearNextBlankCompose = false;
}

export function setActiveDraftId(draftId: string | null) {
  if (state.activeDraftId === draftId) return;
  state = { ...state, activeDraftId: draftId };
  emit();
}

export function matchesAnyParkedDraftText(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  return Object.values(state.newThreadDrafts).some((d) => d.text.trim() === trimmed);
}

/** Consumed when DraftObserverBanner mounts on the new-thread screen. */
export function consumeComposeMountIntent(): {
  openDraft: SavedNewThreadDraft | null;
  shouldClearStaleComposer: boolean;
} {
  if (pendingOpenDraftId !== null) {
    const draft = state.newThreadDrafts[pendingOpenDraftId] ?? null;
    pendingOpenDraftId = null;
    shouldClearNextBlankCompose = false;
    state = { ...state, activeDraftId: draft?.id ?? null };
    emit();
    return { openDraft: draft, shouldClearStaleComposer: false };
  }

  const clearStale = shouldClearNextBlankCompose || Object.keys(state.newThreadDrafts).length > 0;
  shouldClearNextBlankCompose = false;
  if (state.activeDraftId !== null) {
    state = { ...state, activeDraftId: null };
    emit();
  }
  return { openDraft: null, shouldClearStaleComposer: clearStale };
}

/**
 * Called when the user leaves the new-thread composer with unsent content.
 * Creates a new independent draft card (or updates the one they were editing)
 * and arms `shouldClearNextBlankCompose` so clicking New Thread next starts blank!
 */
export function parkNewThreadDraft(input: {
  draftId: string | null;
  projectId: string | null;
  text: string;
  attachmentCount: number;
}): string | null {
  const trimmed = input.text.trim();
  const hasContent = trimmed.length > 0 || input.attachmentCount > 0;

  if (!hasContent) {
    if (input.draftId && input.draftId in state.newThreadDrafts) {
      const next = { ...state.newThreadDrafts };
      delete next[input.draftId];
      state = { ...state, newThreadDrafts: next, activeDraftId: null };
      persistState();
      emit();
    } else if (state.activeDraftId !== null) {
      state = { ...state, activeDraftId: null };
      emit();
    }
    return null;
  }

  const now = Date.now();
  const existing = input.draftId ? state.newThreadDrafts[input.draftId] : undefined;
  const id = existing?.id ?? generateDraftId();

  // Dedupe: if there's already an identical parked draft for the same project & text, reuse it.
  if (!existing) {
    const duplicate = Object.values(state.newThreadDrafts).find(
      (d) => d.projectId === input.projectId && d.text === input.text && d.attachmentCount === input.attachmentCount,
    );
    if (duplicate) {
      shouldClearNextBlankCompose = true;
      state = { ...state, activeDraftId: null };
      emit();
      return duplicate.id;
    }
  }

  shouldClearNextBlankCompose = true;
  state = {
    ...state,
    activeDraftId: null,
    newThreadDrafts: {
      ...state.newThreadDrafts,
      [id]: {
        id,
        projectId: input.projectId,
        text: input.text,
        attachmentCount: input.attachmentCount,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
      },
    },
  };
  persistState();
  emit();
  return id;
}

/** Live-update an already-open saved draft while the user edits it. */
export function updateOpenSavedDraft(input: {
  draftId: string;
  projectId: string | null;
  text: string;
  attachmentCount: number;
}) {
  const existing = state.newThreadDrafts[input.draftId];
  if (!existing) return;
  if (
    existing.text === input.text &&
    existing.projectId === input.projectId &&
    existing.attachmentCount === input.attachmentCount
  ) {
    return;
  }
  state = {
    ...state,
    newThreadDrafts: {
      ...state.newThreadDrafts,
      [input.draftId]: {
        ...existing,
        projectId: input.projectId,
        text: input.text,
        attachmentCount: input.attachmentCount,
        updatedAt: Date.now(),
      },
    },
  };
  persistState();
  emit();
}

export function discardNewThreadDraft(draftId: string) {
  const clearer = activeClearers.get(`new:${draftId}`);
  if (clearer) clearer();
  if (!(draftId in state.newThreadDrafts)) return;
  const next = { ...state.newThreadDrafts };
  delete next[draftId];
  state = {
    ...state,
    newThreadDrafts: next,
    activeDraftId: state.activeDraftId === draftId ? null : state.activeDraftId,
  };
  persistState();
  emit();
}

export function clearActiveDraftOnSubmit(draftId: string | null) {
  shouldClearNextBlankCompose = false;
  if (draftId && draftId in state.newThreadDrafts) {
    const next = { ...state.newThreadDrafts };
    delete next[draftId];
    state = { ...state, newThreadDrafts: next, activeDraftId: null };
    persistState();
    emit();
  } else if (state.activeDraftId !== null) {
    state = { ...state, activeDraftId: null };
    emit();
  }
}

export function upsertThreadDraftPreview(input: {
  threadId: string;
  text: string;
  attachmentCount: number;
}) {
  const trimmed = input.text.trim();
  const hasContent = trimmed.length > 0 || input.attachmentCount > 0;
  if (!hasContent) {
    if (!(input.threadId in state.threadDrafts)) return;
    const next = { ...state.threadDrafts };
    delete next[input.threadId];
    state = { ...state, threadDrafts: next };
    persistState();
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
  persistState();
  emit();
}

export function discardThreadDraft(threadId: string) {
  const clearer = activeClearers.get(`thread:${threadId}`);
  if (clearer) clearer();
  if (!(threadId in state.threadDrafts)) return;
  const next = { ...state.threadDrafts };
  delete next[threadId];
  state = { ...state, threadDrafts: next };
  persistState();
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
