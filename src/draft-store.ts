// Client-side draft store capturing unfinished new-thread drafts (and existing-thread
// draft previews) from Cloudroom's composer customization hook so tabbing out of a
// new thread shows T3 Code's yellow unfinished draft card at the top of the sidebar.
import { useSyncExternalStore } from "react";

export interface SavedNewThreadDraft {
  id: string;
  projectId: string | null;
  text: string;
  attachmentCount: number;
  updatedAt: number;
}

export interface SavedThreadDraftPreview {
  threadId: string;
  text: string;
  attachmentCount: number;
  updatedAt: number;
}

interface DraftStoreState {
  /** Keyed by projectId (or "__root__" for projectless compose). */
  newThreadDrafts: Record<string, SavedNewThreadDraft>;
  /** Preview snippets for existing threads that hold unsent text. */
  threadDrafts: Record<string, SavedThreadDraftPreview>;
  /** Set while the user is actively viewing a new-thread compose screen. */
  activeComposeKey: string | null;
}

const STORAGE_KEY = "room-plugin-t3-inbox:drafts:v1";

type Listener = () => void;
const listeners = new Set<Listener>();

let state: DraftStoreState = loadInitialState();

function loadInitialState(): DraftStoreState {
  if (typeof window === "undefined") {
    return { newThreadDrafts: {}, threadDrafts: {}, activeComposeKey: null };
  }
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return { newThreadDrafts: {}, threadDrafts: {}, activeComposeKey: null };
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
      activeComposeKey: null,
    };
  } catch {
    return { newThreadDrafts: {}, threadDrafts: {}, activeComposeKey: null };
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
    // Ignore quota or storage unavailability.
  }
}

function emit() {
  for (const listener of listeners) listener();
}

export function composeDraftKey(projectId: string | null): string {
  return projectId ?? "__root__";
}

// Track live composer clear callbacks so clicking "Discard draft" in the sidebar
// also clears the mounted composer immediately.
const activeClearers = new Map<string, () => void>();

export function registerComposerClearer(key: string, clear: () => void): () => void {
  activeClearers.set(key, clear);
  return () => {
    if (activeClearers.get(key) === clear) {
      activeClearers.delete(key);
    }
  };
}

export function setActiveComposeKey(key: string | null) {
  if (state.activeComposeKey === key) return;
  state = { ...state, activeComposeKey: key };
  emit();
}

export function upsertNewThreadDraft(input: {
  projectId: string | null;
  text: string;
  attachmentCount: number;
}) {
  const key = composeDraftKey(input.projectId);
  const trimmed = input.text.trim();
  const hasContent = trimmed.length > 0 || input.attachmentCount > 0;

  if (!hasContent) {
    if (!(key in state.newThreadDrafts)) return;
    const next = { ...state.newThreadDrafts };
    delete next[key];
    state = { ...state, newThreadDrafts: next };
    persistState();
    emit();
    return;
  }

  const prev = state.newThreadDrafts[key];
  if (
    prev &&
    prev.text === input.text &&
    prev.attachmentCount === input.attachmentCount &&
    prev.projectId === input.projectId
  ) {
    return;
  }

  state = {
    ...state,
    newThreadDrafts: {
      ...state.newThreadDrafts,
      [key]: {
        id: key,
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

export function discardNewThreadDraft(key: string) {
  const clearer = activeClearers.get(`new:${key}`);
  if (clearer) clearer();
  if (!(key in state.newThreadDrafts)) return;
  const next = { ...state.newThreadDrafts };
  delete next[key];
  state = { ...state, newThreadDrafts: next };
  persistState();
  emit();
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
