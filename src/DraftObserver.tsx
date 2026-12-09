import { useEffect, useRef } from "react";
import { useComposer } from "@cloudroom-dev/plugin-sdk/app";
import {
  composeDraftKey,
  discardNewThreadDraft,
  registerComposerClearer,
  setActiveComposeKey,
  upsertNewThreadDraft,
  upsertThreadDraftPreview,
} from "./draft-store";

/**
 * Invisible composer observer registered on ["new-thread", "thread"].
 * Captures unsent draft text & attachment counts so tabbing out of a new thread
 * immediately displays T3 Code's yellow unfinished draft card at the top of the sidebar.
 */
export function DraftObserverBanner() {
  const composer = useComposer();
  const prevSubmittingRef = useRef(false);

  const scopeKind = composer.scope.kind;
  const projectId = composer.scope.kind === "new-thread" ? composer.scope.projectId : null;
  const threadId = composer.scope.kind === "thread" ? composer.scope.threadId : null;
  const text = composer.text;
  const attachmentCount = composer.attachmentCount;
  const isSubmitting = composer.isSubmitting;

  // Register a clear callback so clicking "X" on a sidebar draft card clears the mounted composer too.
  useEffect(() => {
    const clearKey =
      scopeKind === "new-thread"
        ? `new:${composeDraftKey(projectId)}`
        : scopeKind === "thread" && threadId
          ? `thread:${threadId}`
          : null;
    if (!clearKey) return;
    return registerComposerClearer(clearKey, () => {
      composer.replace({ text: "", mentions: [], attachments: [] });
    });
  }, [composer, scopeKind, projectId, threadId]);

  // Track whether the user is currently on the new-thread compose route.
  useEffect(() => {
    if (scopeKind !== "new-thread") return;
    const key = composeDraftKey(projectId);
    setActiveComposeKey(key);
    return () => {
      setActiveComposeKey(null);
    };
  }, [scopeKind, projectId]);

  // Sync draft state into our persistent store.
  useEffect(() => {
    if (scopeKind === "new-thread") {
      const key = composeDraftKey(projectId);
      if (isSubmitting && !prevSubmittingRef.current) {
        discardNewThreadDraft(key);
      } else if (!isSubmitting) {
        upsertNewThreadDraft({ projectId, text, attachmentCount });
      }
      prevSubmittingRef.current = isSubmitting;
      return;
    }

    if (scopeKind === "thread" && threadId) {
      if (isSubmitting) {
        upsertThreadDraftPreview({ threadId, text: "", attachmentCount: 0 });
      } else {
        upsertThreadDraftPreview({ threadId, text, attachmentCount });
      }
    }
    prevSubmittingRef.current = isSubmitting;
  }, [scopeKind, projectId, threadId, text, attachmentCount, isSubmitting]);

  return null;
}
