import test from "node:test";
import assert from "node:assert/strict";
import {
  _resetDraftStoreForTests,
  clearComposerSafely,
  cloudroomPluginDraftLocalStorageKey,
  completeComposeDraftOnSubmit,
  discardNewThreadDraft,
  discardThreadDraft,
  extractDraftIdFromComposerKey,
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

test("extractDraftIdFromComposerKey strips Cloudroom -3 version suffix without creating ghost IDs", () => {
  const id = generateDraftId();
  assert.equal(id.includes("-"), false);
  const realKey = cloudroomPluginDraftLocalStorageKey(id);
  assert.equal(extractDraftIdFromComposerKey(realKey), id);

  // Also verify legacy hyphenated draft IDs with trailing -3 version suffix.
  const legacyKey = "room.promptbox.contents-plugin-draft-t3-inbox%3Adraft_f47ac10b-5-3";
  assert.equal(extractDraftIdFromComposerKey(legacyKey), "draft_f47ac10b-5");

  // Native root & thread keys must return null.
  assert.equal(extractDraftIdFromComposerKey("room.promptbox.contents-draft-3"), null);
  assert.equal(extractDraftIdFromComposerKey("room.promptbox.contents-thread-thr_abc-3"), null);
});

test("brand-new draft stays unlisted while typing and parks as ONE single listed card on leave", () => {
  _resetDraftStoreForTests();
  const id = generateDraftId();
  setActiveComposeDraftId(id);

  // Typing on brand-new draft keeps listed === false (never pops up in sidebar while on page).
  syncComposeDraft({ draftId: id, projectId: "proj_1", text: "Hello world", attachmentCount: 0 });
  assert.equal(getDraftById(id)?.listed, false);

  // Leaving parks it as ONE listed card (no duplicates).
  parkComposeDraft(id, "proj_1");
  setActiveComposeDraftId(null);
  assert.equal(getDraftById(id)?.listed, true);
  assert.equal(getDraftById(id)?.text, "Hello world");

  // Reopening and clearing text temporarily keeps row stable until leaving empty.
  setActiveComposeDraftId(id);
  syncComposeDraft({
    draftId: id,
    projectId: "proj_1",
    text: "",
    attachmentCount: 0,
    allowEmptyDelete: true,
  });
  assert.equal(getDraftById(id)?.listed, true);

  // Leaving while still empty removes the card cleanly.
  parkComposeDraft(id, "proj_1");
  setActiveComposeDraftId(null);
  assert.equal(getDraftById(id), null);
});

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

test("clear-then-park within 250ms respects live empty handle and never resurrects stale text", () => {
  _resetDraftStoreForTests();
  const id = generateDraftId();
  const handleObj = fakeV195Handle("Draft to clear");

  setActiveComposeDraftId(id);
  syncComposeDraft({
    draftId: id,
    projectId: "proj_1",
    text: "Draft to clear",
    attachmentCount: 0,
    handle: handleObj.handle,
  });
  parkComposeDraft(id, "proj_1");
  assert.equal(getDraftById(id)?.listed, true);

  // Reopen, clear composer synchronously (before 250ms localStorage debounce flushes), and leave.
  setActiveComposeDraftId(id);
  handleObj.handle.clear?.();
  parkComposeDraft(id, "proj_1");
  setActiveComposeDraftId(null);
  assert.equal(getDraftById(id), null);
});

test("repeated migrateNativeRootDraftIfAny does not create duplicate drafts", () => {
  _resetDraftStoreForTests();
  const v195 = fakeV195Handle("Root prompt");
  registerNativeRootComposerHandle(v195.handle);

  const firstId = migrateNativeRootDraftIfAny("proj_1");
  assert.ok(firstId);
  const secondId = migrateNativeRootDraftIfAny("proj_1");
  assert.equal(secondId, null);
});

test("allowProjectOverwrite: false protects Draft B saved project during navigation", () => {
  _resetDraftStoreForTests();
  const idB = generateDraftId();
  setActiveComposeDraftId(idB);
  syncComposeDraft({ draftId: idB, projectId: "proj_B", text: "Body B", attachmentCount: 0 });
  parkComposeDraft(idB, "proj_B");

  // Reopening Draft B while host composer briefly reports proj_A on mount must NOT overwrite proj_B.
  setActiveComposeDraftId(idB);
  syncComposeDraft({
    draftId: idB,
    projectId: "proj_A",
    text: "Body B edited",
    attachmentCount: 0,
    allowProjectOverwrite: false,
  });
  assert.equal(getDraftById(idB)?.projectId, "proj_B");

  // Explicit user project switch (allowProjectOverwrite: true) DOES update projectId.
  syncComposeDraft({
    draftId: idB,
    projectId: "proj_C",
    text: "Body B edited",
    attachmentCount: 0,
    allowProjectOverwrite: true,
  });
  assert.equal(getDraftById(idB)?.projectId, "proj_C");
});

import {
  dedupeDesktopComputers,
  matchDollarSkillTrigger,
  parseGitDetailsOutput,
  parseGitForEachRef,
  parseGitWorktreePorcelain,
  rankAndFilterSkills,
} from "./shared.ts";

test("dedupeDesktopComputers preserves online/self Macs and drops duplicate offline entries", () => {
  const deduped = dedupeDesktopComputers([
    { handle: "mac1", name: "Joe's MacBook Pro", self: true, online: true },
    { handle: "mac1-old", name: "Joe's MacBook Pro", self: false, online: false },
    { handle: "mac2", name: "Joe-Mama", self: false, online: true },
    { handle: "mac2-old", name: "Joe-Mama", self: false, online: false },
    { handle: "mac3-a", name: "Office Mini", self: false, online: false },
    { handle: "mac3-b", name: "Office Mini", self: false, online: false },
  ]);
  assert.deepEqual(
    deduped.map((c) => c.handle),
    ["mac1", "mac2", "mac3-a"],
  );
});

test("parseGitWorktreePorcelain and parseGitForEachRef classify current, worktree, remote, and plain local refs", () => {
  const worktreeOut = [
    "worktree /repo",
    "HEAD abc123",
    "branch refs/heads/master",
    "",
    "worktree /repo-wt-feat",
    "HEAD def456",
    "branch refs/heads/feat/details",
    "",
  ].join("\n");

  const wtMap = parseGitWorktreePorcelain(worktreeOut);
  assert.equal(wtMap.get("master"), "/repo");
  assert.equal(wtMap.get("feat/details"), "/repo-wt-feat");

  const forEachOut = [
    " \trefs/heads/plain-local\tplain-local",
    "*\trefs/heads/master\tmaster",
    " \trefs/heads/feat/details\tfeat/details",
    " \trefs/remotes/origin/HEAD\torigin/HEAD",
    " \trefs/remotes/origin/main\torigin/main",
  ].join("\n");

  const refs = parseGitForEachRef({
    forEachRefOutput: forEachOut,
    worktreeByBranch: wtMap,
    currentRepoRoot: "/repo",
  });

  assert.deepEqual(
    refs.map((r) => ({
      name: r.name,
      current: r.isCurrent,
      worktree: r.isWorktree,
      remote: r.isRemote,
    })),
    [
      { name: "master", current: true, worktree: false, remote: false },
      { name: "feat/details", current: false, worktree: true, remote: false },
      { name: "plain-local", current: false, worktree: false, remote: false },
      { name: "origin/main", current: false, worktree: false, remote: true },
    ],
  );
});

test("parseGitDetailsOutput parses real NUL-delimited (-z) renames, non-ASCII paths, and unborn headers", () => {
  // Real `git status --porcelain=v1 -b -unormal -z` format:
  // Renames emit `XY newPath\0oldPath\0`
  const porcelainZ = [
    "## master...origin/master [ahead 2, behind 1]",
    " M src/app.ts",
    "RM src/new.ts",
    "src/old.ts",
    " M src/café notes.ts",
    "?? src/untracked.ts",
    "",
  ].join("\0");
  // Real `git diff --numstat -z` format:
  // Renames emit `<add>\t<del>\t\0oldPath\0newPath\0`
  const numstatZ = [
    "12\t4\tsrc/app.ts",
    "3\t1\t",
    "src/old.ts",
    "src/new.ts",
    "5\t2\tsrc/café notes.ts",
    "-\t-\tassets/logo.png",
    "",
  ].join("\0");
  const untracked = new Map([["src/untracked.ts", 25]]);

  const parsed = parseGitDetailsOutput({
    porcelainBranchZOutput: porcelainZ,
    numstatZOutput: numstatZ,
    repoRoot: "/repo",
    untrackedLineCounts: untracked,
    checkedAt: 1000,
  });

  assert.equal(parsed.isGitRepo, true);
  assert.equal(parsed.repoRoot, "/repo");
  assert.equal(parsed.branch, "master");
  assert.equal(parsed.upstream, "origin/master");
  assert.equal(parsed.ahead, 2);
  assert.equal(parsed.behind, 1);
  assert.equal(parsed.hasStagedChanges, true);
  assert.equal(parsed.additions, 45);
  assert.equal(parsed.deletions, 7);
  // Zero duplicate rows for renames or non-ASCII paths!
  assert.equal(parsed.dirtyCount, 5);
  assert.equal(parsed.files.some((f) => f.path === "src/old.ts"), false);
  assert.equal(parsed.files.find((f) => f.path === "src/new.ts")?.additions, 3);
  assert.equal(parsed.files.find((f) => f.path === "src/café notes.ts")?.additions, 5);
  assert.equal(parsed.files.find((f) => f.path === "src/untracked.ts")?.additions, 25);

  // Legacy git unborn header (`## Initial commit on main`)
  const unborn = parseGitDetailsOutput({
    porcelainBranchZOutput: "## Initial commit on main\0",
    numstatZOutput: "",
    checkedAt: 1000,
  });
  assert.equal(unborn.branch, "main");
});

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
