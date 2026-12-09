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
  migrateNativeRootDraftIfAny,
  parkComposeDraft,
  registerNativeRootComposerHandle,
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
      get text() {
        return current;
      },
      attachmentCount: 0,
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
      get text() {
        return current;
      },
      attachmentCount: 0,
      replace(next: { text: string }) {
        current = next.text;
      },
    } as unknown as CompatComposerHandle,
  };
}

test("multiple T3 Compose drafts stay independent and survive transient empty mount frames", () => {
  _resetDraftStoreForTests();

  const idA = generateDraftId();
  setActiveComposeDraftId(idA);
  syncComposeDraft({ draftId: idA, projectId: "proj_1", text: "First draft", attachmentCount: 0 });
  parkComposeDraft(idA);

  // Reopening A with a transient empty frame-0 render MUST NOT delete A!
  syncComposeDraft({
    draftId: idA,
    projectId: "proj_1",
    text: "",
    attachmentCount: 0,
    allowEmptyDelete: false,
  });
  assert.equal(getDraftById(idA)?.text, "First draft");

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

test("native root draft migrates into an isolated yellow draft and clears v195 or modern root handle", () => {
  _resetDraftStoreForTests();

  const v195 = fakeV195Handle("Native root draft");
  registerNativeRootComposerHandle(v195.handle);

  const migratedId = migrateNativeRootDraftIfAny("proj_1");
  assert.ok(migratedId);
  assert.equal(getDraftById(migratedId)?.text, "Native root draft");
  assert.equal(getDraftById(migratedId)?.listed, true);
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

import { matchDollarSkillTrigger, rankAndFilterSkills } from "./shared.ts";

test("$ skill trigger matches skills, ignores prices, and ranks prefix matches first", () => {
  assert.deepEqual(matchDollarSkillTrigger("$"), { start: 0, end: 1, query: "" });
  assert.deepEqual(matchDollarSkillTrigger("Use $addy-perf"), {
    start: 4,
    end: 14,
    query: "addy-perf",
  });
  assert.equal(matchDollarSkillTrigger("costs $50"), null);
  assert.equal(matchDollarSkillTrigger("foo$bar"), null);

  const ranked = rankAndFilterSkills(
    [
      { name: "t3-inbox", description: "Manage inbox performance", origin: "cloudroom" },
      { name: "perf-audit", description: "Audit performance", origin: "user" },
      { name: "addy-perf", description: "Optimize speed", origin: "user" },
    ],
    "perf",
  );
  assert.deepEqual(
    ranked.map((s) => s.name),
    ["perf-audit", "addy-perf", "t3-inbox"],
  );
});
