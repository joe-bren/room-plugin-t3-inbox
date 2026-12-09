// Unified multi-draft store for T3 Inbox + T3 New Thread Compose page.
//
// Ground-truth design for Cloudroom v195+ and SDK 0.6.58+:
// - Each T3 Compose draft owns an isolated native Cloudroom `draftKey` (`t3-inbox:<draftId>`),
//   stored by Cloudroom at `room.promptbox.contents-plugin-draft-${encodeURIComponent("t3-inbox:" + id)}-3`.
// - On startup and on route leave, we reconcile directly against Cloudroom's localStorage
//   keys so drafts NEVER vanish on fast navigation, project switches, or page reloads.
// - Migrating a native `/` draft copies its exact raw JSON (text + mentions + attachments)
//   into a new isolated plugin draft key and clears `room.promptbox.contents-draft-3` synchronously.
// - Per-thread `useHasThreadDraft(threadId)` returns a primitive boolean so typing in any
//   composer causes ZERO re-renders in unrelated sidebar thread rows.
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
  listed: boolean;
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
const CLOUDROOM_PROMPT_PREFIX = "room.promptbox.contents";
const CLOUDROOM_PROMPT_VERSION = "3";
const NATIVE_ROOT_DRAFT_KEY = `${CLOUDROOM_PROMPT_PREFIX}-draft-${CLOUDROOM_PROMPT_VERSION}`;
const PERSIST_DEBOUNCE_MS = 250;

type Listener = () => void;
const listeners = new Set<Listener>();

const tombstonedDraftIds = new Set<string>();
let persistTimer: ReturnType<typeof setTimeout> | null = null;

// Retained composer handles (off-screen writes still persist in Cloudroom).
let rootNewThreadHandle: CompatComposerHandle | null = null;
const composeDraftHandles = new Map<string, CompatComposerHandle>();
const threadHandles = new Map<string, CompatComposerHandle>();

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
    // Handle may have been invalidated.
  }
  return false;
}

function loadInitialState(): DraftStoreState {
  if (typeof window === "undefined") {
    return { newThreadDrafts: {}, threadDrafts: {}, activeDraftId: null };
  }
  const newThreadDrafts: Record<string, SavedNewThreadDraft> = {};
  const threadDrafts: Record<string, SavedThreadDraftPreview> = {};

  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<DraftStoreState>;
      if (parsed && typeof parsed.newThreadDrafts === "object" && parsed.newThreadDrafts !== null) {
        for (const [id, entry] of Object.entries(parsed.newThreadDrafts)) {
          if (!entry || typeof entry !== "object") continue;
          // Prefer Cloudroom's ground-truth promptbox draft if present in localStorage.
          const live = readCloudroomPluginDraft(id);
          const text = live ? live.text : typeof entry.text === "string" ? entry.text : "";
          const attachmentCount = live
            ? live.attachmentCount
            : typeof entry.attachmentCount === "number"
              ? entry.attachmentCount
              : 0;
          if (text.trim().length === 0 && attachmentCount === 0) continue;
          newThreadDrafts[id] = {
            id,
            projectId: typeof entry.projectId === "string" ? entry.projectId : null,
            text,
            attachmentCount,
            listed: true,
            createdAt: typeof entry.createdAt === "number" ? entry.createdAt : Date.now(),
            updatedAt: typeof entry.updatedAt === "number" ? entry.updatedAt : Date.now(),
          };
        }
      }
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
    }

    // Reconcile any Cloudroom promptbox keys on startup so reloads never drop drafts
    // and existing threads with unsent text immediately show the T3 Notepad indicator!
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
        if (!draftId || draftId in newThreadDrafts) continue;
        const parsed = parseCloudroomPromptboxRaw(window.localStorage.getItem(k));
        if (!parsed) continue;
        const now = Date.now();
        newThreadDrafts[draftId] = {
          id: draftId,
          projectId: null,
          text: parsed.text,
          attachmentCount: parsed.attachmentCount,
          listed: true,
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
            updatedAt: threadDrafts[threadId]?.updatedAt ?? Date.now(),
          };
        } else {
          delete threadDrafts[threadId];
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
 * `allowEmptyDelete` must be true only when the user actually cleared text in this session,
 * preventing transient frame-0 empty renders on mount or project-switch from wiping a draft!
 */
export function syncComposeDraft(input: {
  draftId: string;
  projectId: string | null;
  text: string;
  attachmentCount: number;
  allowEmptyDelete?: boolean;
  handle?: CompatComposerHandle | null;
}) {
  if (tombstonedDraftIds.has(input.draftId)) return;
  if (input.handle) {
    composeDraftHandles.set(input.draftId, input.handle);
  }

  const hasContent = input.text.trim().length > 0 || input.attachmentCount > 0;
  const existing = state.newThreadDrafts[input.draftId];

  if (!hasContent) {
    if (!existing || !input.allowEmptyDelete) return;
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
    existing.attachmentCount === input.attachmentCount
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
        projectId: input.projectId ?? existing?.projectId ?? null,
        text: input.text,
        attachmentCount: input.attachmentCount,
        listed: existing?.listed ?? false,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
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
 * Reconciles with both the retained composer handle and Cloudroom's localStorage key
 * so fast navigation before React commits can never drop typed text.
 */
export function parkComposeDraft(draftId: string, fallbackProjectId?: string | null) {
  if (tombstonedDraftIds.has(draftId)) return;

  const existing = state.newThreadDrafts[draftId];
  const handle = composeDraftHandles.get(draftId);
  const fromHandleText = handle ? handle.text ?? "" : "";
  const fromHandleAttachments = handle ? handle.attachmentCount ?? 0 : 0;
  const fromStorage = readCloudroomPluginDraft(draftId);

  const text =
    fromHandleText.trim().length > 0
      ? fromHandleText
      : fromStorage?.text ?? existing?.text ?? "";
  const attachmentCount =
    fromHandleAttachments > 0
      ? fromHandleAttachments
      : fromStorage?.attachmentCount ?? existing?.attachmentCount ?? 0;

  const hasContent = text.trim().length > 0 || attachmentCount > 0;
  if (!hasContent) {
    if (existing) {
      const next = { ...state.newThreadDrafts };
      delete next[draftId];
      state = { ...state, newThreadDrafts: next };
      flushDraftStorageNow();
      emit();
    }
    return;
  }

  const now = Date.now();
  state = {
    ...state,
    newThreadDrafts: {
      ...state.newThreadDrafts,
      [draftId]: {
        id: draftId,
        projectId: existing?.projectId ?? fallbackProjectId ?? null,
        text,
        attachmentCount,
        listed: true,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
      },
    },
  };
  flushDraftStorageNow();
  emit();
}

/** Delete a draft card after confirmed successful thread spawn. */
export function completeComposeDraftOnSubmit(draftId: string) {
  tombstonedDraftIds.add(draftId);
  composeDraftHandles.delete(draftId);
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
  tombstonedDraftIds.add(draftId);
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
 * and clear the native root draft synchronously. Preserves full raw JSON (mentions + attachments).
 */
export function registerNativeRootComposerHandle(handle: CompatComposerHandle) {
  rootNewThreadHandle = handle;
}

export function migrateNativeRootDraftIfAny(projectId: string | null = null): string | null {
  let text = "";
  let attachmentCount = 0;
  let rawJson: string | null = null;

  if (typeof window !== "undefined") {
    try {
      const parsed = parseCloudroomPromptboxRaw(window.localStorage.getItem(NATIVE_ROOT_DRAFT_KEY));
      if (parsed) {
        text = parsed.text;
        attachmentCount = parsed.attachmentCount;
        rawJson = parsed.raw;
      }
    } catch {
      // ignore
    }
  }

  if (text.trim().length === 0 && attachmentCount === 0 && rootNewThreadHandle) {
    const hText = rootNewThreadHandle.text ?? "";
    const hAtt = rootNewThreadHandle.attachmentCount ?? 0;
    if (hText.trim().length > 0 || hAtt > 0) {
      text = hText;
      attachmentCount = hAtt;
      rawJson = JSON.stringify({ text: hText, attachments: [] });
    }
  }

  if (text.trim().length === 0 && attachmentCount === 0) return null;

  const id = generateDraftId();
  const now = Date.now();

  if (typeof window !== "undefined" && rawJson) {
    try {
      window.localStorage.setItem(cloudroomPluginDraftLocalStorageKey(id), rawJson);
      window.localStorage.removeItem(NATIVE_ROOT_DRAFT_KEY);
    } catch {
      // ignore
    }
  }
  clearComposerSafely(rootNewThreadHandle);

  state = {
    ...state,
    newThreadDrafts: {
      ...state.newThreadDrafts,
      [id]: {
        id,
        projectId,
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
