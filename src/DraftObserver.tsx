import { useEffect, useRef } from "react";
import { useComposer } from "@cloudroom-dev/plugin-sdk/app";
import {
  clearNativeRootMirrorOnSubmit,
  flushDraftStorageNow,
  mirrorNativeRootCompose,
  registerThreadComposerHandle,
  syncComposeDraft,
  upsertThreadDraftPreview,
  useDraftStore,
  type CompatComposerHandle,
} from "./draft-store";

/**
 * Extract our `draft_<id>` from an embedded `experimental_NewThreadComposer` composer key
 * (e.g. `room.promptbox.contents-plugin-draft-t3-inbox%3Adraft_abc123-3`).
 */
function extractDraftIdFromComposerKey(key: string | null | undefined): string | null {
  if (!key) return null;
  try {
    const decoded = decodeURIComponent(key);
    const match = decoded.match(/t3-inbox:(draft_[a-zA-Z0-9_-]+)/);
    return match?.[1] ?? null;
  } catch {
    const match = key.match(/t3-inbox[:%3A]+(draft_[a-zA-Z0-9_-]+)/i);
    return match?.[1] ?? null;
  }
}

/**
 * Invisible composer observer mounted on ["new-thread", "thread"].
 *
 * - Inside our T3 New Thread compose page (`draftKey = "t3-inbox:<draftId>"`):
 *   mirrors text, attachments, and selected project into that exact draft card.
 * - Inside Cloudroom's built-in root `/` compose screen:
 *   mirrors snapshot so navigating away parks it into a yellow draft card and clears `/`
 *   (using dual-compat `clearComposerSafely` — never throws on v195).
 * - Inside any existing thread:
 *   retains the off-screen-writable composer handle and tracks unsent draft presence so
 *   both the T3 yellow Notepad indicator and hover `×` discard work on v195 and 0.6.58+.
 */
export function DraftObserverBanner() {
  const composer = useComposer() as CompatComposerHandle;
  const { activeDraftId } = useDraftStore();

  const scopeKind = composer.scope.kind;
  const projectId = composer.scope.kind === "new-thread" ? composer.scope.projectId : null;
  const threadId = composer.scope.kind === "thread" ? composer.scope.threadId : null;
  const text = composer.text ?? "";
  const attachmentCount = composer.attachmentCount ?? 0;
  const isSubmitting = composer.isSubmitting === true;
  const composerKey = composer.key ?? "";

  // Determine whether this banner is mounted inside our T3 Compose panel or native `/`.
  const keyDraftId = extractDraftIdFromComposerKey(composerKey);
  const composeDraftId =
    scopeKind === "new-thread" ? keyDraftId ?? activeDraftId : null;

  const wasSubmittingRef = useRef(false);

  // Subscribe to `onSubmitted` when available on newer Cloudroom hosts.
  useEffect(() => {
    if (typeof composer.onSubmitted !== "function") return undefined;
    return composer.onSubmitted(() => {
      if (scopeKind === "new-thread" && !composeDraftId) {
        clearNativeRootMirrorOnSubmit();
      } else if (scopeKind === "thread" && threadId) {
        upsertThreadDraftPreview({
          threadId,
          text: "",
          attachmentCount: 0,
          handle: composer,
        });
      }
    });
  }, [composer, scopeKind, composeDraftId, threadId]);

  // Flush debounced storage on unmount.
  useEffect(() => {
    return () => {
      flushDraftStorageNow();
    };
  }, []);

  // Mirror state for T3 Compose drafts, native `/` compose, and existing threads.
  useEffect(() => {
    if (scopeKind === "new-thread") {
      if (composeDraftId) {
        syncComposeDraft({
          draftId: composeDraftId,
          projectId,
          text,
          attachmentCount,
          handle: composer,
        });
      } else {
        mirrorNativeRootCompose({
          handle: composer,
          projectId,
          text,
          attachmentCount,
          isSubmitting,
        });
        if (wasSubmittingRef.current && !isSubmitting && text.trim().length === 0 && attachmentCount === 0) {
          clearNativeRootMirrorOnSubmit();
        }
      }
      wasSubmittingRef.current = isSubmitting;
      return;
    }

    if (scopeKind === "thread" && threadId) {
      registerThreadComposerHandle(threadId, composer);
      if (isSubmitting) {
        // Don't delete on failed submit; wait for empty text or onSubmitted.
        wasSubmittingRef.current = true;
        return;
      }
      wasSubmittingRef.current = false;
      upsertThreadDraftPreview({
        threadId,
        text,
        attachmentCount,
        handle: composer,
      });
    }
  }, [composer, scopeKind, composeDraftId, projectId, threadId, text, attachmentCount, isSubmitting]);

  return null;
}
