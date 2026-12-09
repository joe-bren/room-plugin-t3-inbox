import assert from "node:assert/strict";
import test from "node:test";
import {
  clearActiveDraftOnSubmit,
  consumeComposeMountIntent,
  discardNewThreadDraft,
  parkNewThreadDraft,
  prepareOpenSavedDraft,
} from "./draft-store.ts";

test("parking multiple drafts keeps them independent and arms blank New Thread", () => {
  const id1 = parkNewThreadDraft({
    draftId: null,
    projectId: "proj_a",
    text: "First unfinished prompt",
    attachmentCount: 0,
  });
  assert.ok(id1);

  // Next blank New Thread should clear stale root composer text and NOT open id1.
  const blankIntent = consumeComposeMountIntent();
  assert.equal(blankIntent.openDraft, null);
  assert.equal(blankIntent.shouldClearStaleComposer, true);

  // Parking a second draft in the SAME project creates a distinct draft card.
  const id2 = parkNewThreadDraft({
    draftId: null,
    projectId: "proj_a",
    text: "Second unfinished prompt",
    attachmentCount: 0,
  });
  assert.ok(id2);
  assert.notEqual(id1, id2);

  // Clicking draft #1 specifically opens draft #1 without clearing.
  prepareOpenSavedDraft(id1);
  const openIntent = consumeComposeMountIntent();
  assert.equal(openIntent.openDraft?.id, id1);
  assert.equal(openIntent.openDraft?.text, "First unfinished prompt");
  assert.equal(openIntent.shouldClearStaleComposer, false);

  // Submitting draft #1 removes only draft #1; draft #2 stays intact.
  clearActiveDraftOnSubmit(id1);
  prepareOpenSavedDraft(id2);
  const open2 = consumeComposeMountIntent();
  assert.equal(open2.openDraft?.id, id2);

  discardNewThreadDraft(id2);
});
