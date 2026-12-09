import { useEffect, useRef } from "react";
import { useComposer } from "@cloudroom-dev/plugin-sdk/app";
import {
  clearActiveDraftOnSubmit,
  consumeComposeMountIntent,
  matchesAnyParkedDraftText,
  parkNewThreadDraft,
  registerActiveNewThreadSwitcher,
  registerComposerClearer,
  setActiveDraftId,
  updateOpenSavedDraft,
  upsertThreadDraftPreview,
} from "./draft-store";

/**
 * Invisible composer observer registered on ["new-thread", "thread"].
 *
 * Multi-draft behavior matching T3 Code:
 * - Typing in a New Thread and leaving parks it as an independent yellow draft card
 *   at the top of the sidebar, and clears the underlying root composer so the next
 *   time you open New Thread it starts completely blank.
 * - Clicking a yellow draft card reopens that specific draft (even if you are already
 *   on the New Thread screen, parking whatever you were typing first).
 */
export function DraftObserverBanner() {
  const composer = useComposer();
  const scopeKind = composer.scope.kind;
  const projectId = composer.scope.kind === "new-thread" ? composer.scope.projectId : null;
  const threadId = composer.scope.kind === "thread" ? composer.scope.threadId : null;
  const text = composer.text;
  const attachmentCount = composer.attachmentCount;
  const isSubmitting = composer.isSubmitting;

  const editingDraftIdRef = useRef<string | null>(null);
  const submittedRef = useRef(false);
  // Window during which an async rehydration of an already-parked draft text is auto-cleared.
  const blankHydrationGuardUntilRef = useRef<number>(0);
  const latestRef = useRef({
    projectId,
    text,
    attachmentCount,
    composer,
  });
  latestRef.current = { projectId, text, attachmentCount, composer };

  // Mount & unmount lifecycle for the New Thread composer.
  useEffect(() => {
    if (scopeKind !== "new-thread") return;
    submittedRef.current = false;
    const { openDraft, shouldClearStaleComposer } = consumeComposeMountIntent();
    editingDraftIdRef.current = openDraft?.id ?? null;

    if (openDraft) {
      blankHydrationGuardUntilRef.current = 0;
      if (latestRef.current.text !== openDraft.text) {
        latestRef.current.composer.replace({
          text: openDraft.text,
          mentions: [],
        });
      }
    } else if (shouldClearStaleComposer) {
      blankHydrationGuardUntilRef.current = Date.now() + 350;
      if (!latestRef.current.composer.isEmpty) {
        latestRef.current.composer.replace({
          text: "",
          mentions: [],
          attachments: [],
        });
      }
    } else {
      blankHydrationGuardUntilRef.current = 0;
    }

    const unregisterSwitcher = registerActiveNewThreadSwitcher((targetDraft) => {
      if (editingDraftIdRef.current === targetDraft.id) return;
      const snap = latestRef.current;
      const hasContent = snap.text.trim().length > 0 || snap.attachmentCount > 0;
      if (hasContent) {
        parkNewThreadDraft({
          draftId: editingDraftIdRef.current,
          projectId: snap.projectId,
          text: snap.text,
          attachmentCount: snap.attachmentCount,
        });
      }
      blankHydrationGuardUntilRef.current = 0;
      editingDraftIdRef.current = targetDraft.id;
      setActiveDraftId(targetDraft.id);
      snap.composer.replace({
        text: targetDraft.text,
        mentions: [],
      });
    });

    return () => {
      unregisterSwitcher();
      if (submittedRef.current) return;
      const snap = latestRef.current;
      const hasContent = snap.text.trim().length > 0 || snap.attachmentCount > 0;
      if (hasContent) {
        parkNewThreadDraft({
          draftId: editingDraftIdRef.current,
          projectId: snap.projectId,
          text: snap.text,
          attachmentCount: snap.attachmentCount,
        });
      } else if (editingDraftIdRef.current) {
        parkNewThreadDraft({
          draftId: editingDraftIdRef.current,
          projectId: snap.projectId,
          text: "",
          attachmentCount: 0,
        });
      }
      editingDraftIdRef.current = null;
    };
  }, [scopeKind]);

  // Register clearer so clicking X on an open draft card wipes the composer too.
  useEffect(() => {
    if (scopeKind === "new-thread" && editingDraftIdRef.current) {
      return registerComposerClearer(`new:${editingDraftIdRef.current}`, () => {
        editingDraftIdRef.current = null;
        composer.replace({ text: "", mentions: [], attachments: [] });
      });
    }
    if (scopeKind === "thread" && threadId) {
      return registerComposerClearer(`thread:${threadId}`, () => {
        composer.replace({ text: "", mentions: [], attachments: [] });
      });
    }
    return undefined;
  }, [composer, scopeKind, threadId, text]);

  // Track edits, async stale rehydration, and submits while mounted.
  useEffect(() => {
    if (scopeKind === "new-thread") {
      if (isSubmitting) {
        submittedRef.current = true;
        blankHydrationGuardUntilRef.current = 0;
        clearActiveDraftOnSubmit(editingDraftIdRef.current);
        editingDraftIdRef.current = null;
        return;
      }
      if (
        editingDraftIdRef.current === null &&
        blankHydrationGuardUntilRef.current > Date.now() &&
        text.trim().length > 0 &&
        matchesAnyParkedDraftText(text)
      ) {
        blankHydrationGuardUntilRef.current = 0;
        composer.replace({ text: "", mentions: [], attachments: [] });
        return;
      }
      if (editingDraftIdRef.current) {
        updateOpenSavedDraft({
          draftId: editingDraftIdRef.current,
          projectId,
          text,
          attachmentCount,
        });
      }
      return;
    }

    if (scopeKind === "thread" && threadId) {
      if (isSubmitting) {
        upsertThreadDraftPreview({ threadId, text: "", attachmentCount: 0 });
      } else {
        upsertThreadDraftPreview({ threadId, text, attachmentCount });
      }
    }
  }, [composer, scopeKind, projectId, threadId, text, attachmentCount, isSubmitting]);

  return null;
}
