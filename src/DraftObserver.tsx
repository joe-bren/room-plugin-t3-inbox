import { useEffect, useRef } from "react";
import { useComposer } from "@cloudroom-dev/plugin-sdk/app";
import { extractExecutionStateFromSdkSelection } from "./composer-execution";
import {
  extractDraftIdFromComposerKey,
  flushDraftStorageNow,
  readLiveHandleState,
  registerNativeRootComposerHandle,
  registerThreadComposerHandle,
  syncComposeDraft,
  unregisterNativeRootComposerHandle,
  upsertThreadDraftPreview,
  useActiveDraftId,
  type CompatComposerHandle,
} from "./draft-store";

const NATIVE_ROOT_DRAFT_KEY = "room.promptbox.contents-draft-3";

/**
 * Invisible composer observer mounted on ["new-thread", "thread"].
 *
 * - Inside our T3 New Thread compose page (`draftKey = "t3-inbox:<draftId>"`):
 *   tracks text, attachments, and selected project into that exact draft record.
 * - Inside Cloudroom's native `/` compose screen (`room.promptbox.contents-draft-3`):
 *   captures the root handle (released on unmount) so migrating `/` clears it cleanly
 *   without touching other plugins' composers.
 * - Inside any existing thread:
 *   stores per-thread handles in a Map keyed by `threadId` so switching Thread A -> Thread B
 *   flushes Thread A using Thread A's own handle (zero cross-thread contamination).
 */
export function DraftObserverBanner() {
  const composer = useComposer() as CompatComposerHandle;
  const activeDraftId = useActiveDraftId();

  const scopeKind = composer.scope.kind;
  const projectId = composer.scope.kind === "new-thread" ? composer.scope.projectId : null;
  const threadId = composer.scope.kind === "thread" ? composer.scope.threadId : null;
  const text = composer.text ?? "";
  const attachmentCount = composer.attachmentCount ?? 0;
  const isSubmitting = composer.isSubmitting === true;
  const composerKey = composer.key ?? "";
  const sdkSelection = composer.selection ?? null;

  const keyDraftId = extractDraftIdFromComposerKey(composerKey);
  const composeDraftId =
    scopeKind === "new-thread" ? (keyDraftId ?? (composerKey ? null : activeDraftId)) : null;

  const sawNonEmptyForDraftRef = useRef<string | null>(null);
  const initialMountProjectRef = useRef<{ draftId: string; projectId: string | null } | null>(null);
  const handleByThreadRef = useRef<Map<string, CompatComposerHandle>>(new Map());

  if (scopeKind === "thread" && threadId) {
    handleByThreadRef.current.set(threadId, composer);
  }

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

  // Register & cleanly release Cloudroom's native `/` root composer handle only.
  useEffect(() => {
    if (scopeKind !== "new-thread" || composeDraftId !== null) return undefined;
    if (composerKey && composerKey !== NATIVE_ROOT_DRAFT_KEY) return undefined;
    registerNativeRootComposerHandle(composer);
    return () => {
      unregisterNativeRootComposerHandle(composer);
    };
  }, [composer, scopeKind, composeDraftId, composerKey]);

  // Flush the exact leaving thread's own handle on unmount / thread switch.
  useEffect(() => {
    if (scopeKind !== "thread" || !threadId) {
      return () => {
        flushDraftStorageNow();
      };
    }
    const mountedThreadId = threadId;
    return () => {
      const ownedHandle = handleByThreadRef.current.get(mountedThreadId);
      handleByThreadRef.current.delete(mountedThreadId);
      if (ownedHandle) {
        const live = readLiveHandleState(ownedHandle);
        upsertThreadDraftPreview({
          threadId: mountedThreadId,
          text: live.text,
          attachmentCount: live.attachmentCount,
          handle: ownedHandle,
        });
      }
      flushDraftStorageNow();
    };
  }, [scopeKind, threadId]);

  useEffect(() => {
    if (scopeKind === "new-thread") {
      if (composeDraftId) {
        const hasContent = text.trim().length > 0 || attachmentCount > 0;
        if (hasContent) {
          sawNonEmptyForDraftRef.current = composeDraftId;
        }
        const prevMount = initialMountProjectRef.current;
        let allowProjectOverwrite = false;
        if (!prevMount || prevMount.draftId !== composeDraftId) {
          initialMountProjectRef.current = { draftId: composeDraftId, projectId };
        } else if (prevMount.projectId !== projectId) {
          allowProjectOverwrite = true;
          initialMountProjectRef.current = { draftId: composeDraftId, projectId };
        }
        syncComposeDraft({
          draftId: composeDraftId,
          projectId,
          text,
          attachmentCount,
          execution: extractExecutionStateFromSdkSelection(sdkSelection),
          allowEmptyDelete: sawNonEmptyForDraftRef.current === composeDraftId,
          allowProjectOverwrite,
          handle: composer,
        });
      }
      return;
    }

    if (scopeKind === "thread" && threadId) {
      registerThreadComposerHandle(threadId, composer);
      const isEmpty = text.trim().length === 0 && attachmentCount === 0;
      if (isSubmitting && !isEmpty) {
        return;
      }
      upsertThreadDraftPreview({
        threadId,
        text,
        attachmentCount,
        handle: composer,
      });
    }
  }, [
    composer,
    scopeKind,
    composeDraftId,
    projectId,
    threadId,
    text,
    attachmentCount,
    isSubmitting,
    sdkSelection,
  ]);

  return null;
}
