import test from "node:test";
import assert from "node:assert/strict";
import {
  _resetDraftStoreForTests,
  clearComposerSafely,
  completeComposeDraftOnSubmit,
  discardNewThreadDraft,
  discardThreadDraft,
  generateDraftId,
  getDraftById,
  mirrorNativeRootCompose,
  parkComposeDraft,
  parkNativeRootDraftOnLeave,
  setActiveComposeDraftId,
  syncComposeDraft,
  upsertThreadDraftPreview,
  type CompatComposerHandle,
} from "./draft-store.ts";

function fakeV195Handle(initial = "") {
  let current = initial;
  return {
    get value() {
      return current;
    },
    handle: {
      text: current,
      clear() {
        current = "";
      },
      setText(next: string) {
        current = next;
      },
    } as unknown as CompatComposerHandle,
  };
}

function fakeModernHandle(initial = "") {
  let current = initial;
  return {
    get value() {
      return current;
    },
    handle: {
      text: current,
      replace(next: { text: string }) {
        current = next.text;
      },
    } as unknown as CompatComposerHandle,
  };
}

test("multiple T3 Compose drafts stay independent across switching, parking, and submitting", () => {
  _resetDraftStoreForTests();

  const idA = generateDraftId();
  setActiveComposeDraftId(idA);
  syncComposeDraft({ draftId: idA, projectId: "proj_1", text: "First draft", attachmentCount: 0 });
  parkComposeDraft(idA);

  const idB = generateDraftId();
  setActiveComposeDraftId(idB);
  syncComposeDraft({ draftId: idB, projectId: "proj_2", text: "Second draft", attachmentCount: 1 });
  parkComposeDraft(idB);

  assert.equal(getDraftById(idA)?.text, "First draft");
  assert.equal(getDraftById(idA)?.listed, true);
  assert.equal(getDraftById(idB)?.text, "Second draft");
  assert.equal(getDraftById(idB)?.attachmentCount, 1);

  // Submitting B removes only B and leaves A intact.
  completeComposeDraftOnSubmit(idB);
  assert.equal(getDraftById(idB), null);
  assert.equal(getDraftById(idA)?.text, "First draft");

  // Late observer sync on tombstoned B cannot resurrect it.
  syncComposeDraft({ draftId: idB, projectId: "proj_2", text: "Second draft", attachmentCount: 1 });
  assert.equal(getDraftById(idB), null);
});

test("native root compose parks into a yellow draft and clears via v195 clear() or modern replace()", () => {
  _resetDraftStoreForTests();

  const v195 = fakeV195Handle("Native root draft");
  mirrorNativeRootCompose({
    handle: v195.handle,
    projectId: "proj_1",
    text: "Native root draft",
    attachmentCount: 0,
    isSubmitting: false,
  });

  const parkedId = parkNativeRootDraftOnLeave();
  assert.ok(parkedId);
  assert.equal(getDraftById(parkedId)?.text, "Native root draft");
  assert.equal(getDraftById(parkedId)?.needsInitialPromptSeed, true);
  assert.equal(v195.value, "");

  const modern = fakeModernHandle("Modern draft");
  assert.equal(clearComposerSafely(modern.handle), true);
  assert.equal(modern.value, "");
});

test("discarding an off-screen existing thread draft clears the retained handle", () => {
  _resetDraftStoreForTests();

  const threadComp = fakeV195Handle("Half-typed reply");
  upsertThreadDraftPreview({
    threadId: "thr_123",
    text: "Half-typed reply",
    attachmentCount: 0,
    handle: threadComp.handle,
  });

  const cleared = discardThreadDraft("thr_123");
  assert.equal(cleared, true);
  assert.equal(threadComp.value, "");

  // Discarding a new-thread draft clears its handle too.
  const draftComp = fakeV195Handle("Oops draft");
  const id = generateDraftId();
  syncComposeDraft({
    draftId: id,
    projectId: "proj_1",
    text: "Oops draft",
    attachmentCount: 0,
    handle: draftComp.handle,
  });
  discardNewThreadDraft(id);
  assert.equal(getDraftById(id), null);
  assert.equal(draftComp.value, "");
});
