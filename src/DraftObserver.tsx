import { useEffect, useRef } from "react";
import { useComposer } from "@cloudroom-dev/plugin-sdk/app";
import {
  flushDraftStorageNow,
  registerNativeRootComposerHandle,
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
 *   tracks text, attachments, and selected project into that exact draft card without
 *   ever deleting an existing draft on transient empty mount/project-switch frames.
 * - Inside Cloudroom's native `/` compose screen:
 *   captures the root handle so migrating `/` into a T3 yellow draft card clears `/` cleanly.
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

  const keyDraftId = extractDraftIdFromComposerKey(composerKey);
  const composeDraftId =
    scopeKind === "new-thread" ? keyDraftId ?? activeDraftId : null;

  // Track whether we've observed non-empty content for the current composeDraftId in this mount.
  // Only then can transitioning to empty delete the draft card (guards against frame-0 empty wipes!).
  const sawNonEmptyForDraftRef = useRef<string | null>(null);

  useEffect(() => {
    if (typeof composer.onSubmitted !== "function") return undefined;
    return composer.onSubmitted(() => {
      if (scopeKind === "thread" && threadId) {
        upsertThreadDraftPreview({
          threadId,
          text: "",
          attachmentCount: 0,
          handle: composer,
        });
      }
    });
  }, [composer, scopeKind, threadId]);

  useEffect(() => {
    return () => {
      flushDraftStorageNow();
    };
  }, []);

  useEffect(() => {
    if (scopeKind === "new-thread") {
      if (composeDraftId) {
        const hasContent = text.trim().length > 0 || attachmentCount > 0;
        if (hasContent) {
          sawNonEmptyForDraftRef.current = composeDraftId;
        }
        syncComposeDraft({
          draftId: composeDraftId,
          projectId,
          text,
          attachmentCount,
          allowEmptyDelete: sawNonEmptyForDraftRef.current === composeDraftId,
          handle: composer,
        });
      } else {
        registerNativeRootComposerHandle(composer);
      }
      return;
    }

    if (scopeKind === "thread" && threadId) {
      registerThreadComposerHandle(threadId, composer);
      if (isSubmitting) {
        // Don't delete on failed submit; wait for empty text or onSubmitted.
        return;
      }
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
