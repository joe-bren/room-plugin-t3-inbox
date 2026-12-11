import test from "node:test";
import assert from "node:assert/strict";
import {
  adaptExecutionForProjectSwitch,
  extractExecutionStateFromComposerProps,
  mergeExecutionState,
  resolveNewThreadComposerSeed,
  sanitizeSavedDraftExecutionState,
  type SavedDraftExecutionState,
} from "./composer-execution.ts";
import {
  _resetDraftStoreForTests,
  cloudroomPluginDraftLocalStorageKey,
  flushDraftStorageNow,
  generateDraftId,
  getDraftById,
  loadInitialState,
  parkComposeDraft,
  setActiveComposeDraftId,
  syncComposeDraft,
  syncComposeDraftExecution,
} from "./draft-store.ts";

class MemoryStorage {
  private map = new Map<string, string>();
  get length() {
    return this.map.size;
  }
  key(index: number) {
    return Array.from(this.map.keys())[index] ?? null;
  }
  getItem(key: string) {
    return this.map.get(key) ?? null;
  }
  setItem(key: string, value: string) {
    this.map.set(key, value);
  }
  removeItem(key: string) {
    this.map.delete(key);
  }
  clear() {
    this.map.clear();
  }
}

function installFakeWindow() {
  const storage = new MemoryStorage();
  const fakeWindow = {
    localStorage: storage,
    location: { pathname: "/" },
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  (globalThis as unknown as { window?: unknown }).window = fakeWindow;
  return storage;
}

test("extractExecutionStateFromComposerProps captures local worktree, model, effort, tier, and access", () => {
  const bridge = extractExecutionStateFromComposerProps({
    execution: {
      provider: { selectedId: "codex" },
      model: { active: { model: "gpt-5.4" }, selected: "gpt-5.4", isLoading: false },
      reasoning: { value: "xhigh" },
      serviceTier: { value: "fast", supported: true },
    },
    modeConfig: {
      environment: {
        cloud: { selected: false, onSelect: () => {} },
        value: "provider:git-worktree",
        selectedProviderHostId: "host_mac_studio",
        isLoading: false,
        providers: [{ id: "git-worktree", inputs: { type: "object" } }],
      },
      worktree: { value: null },
      permission: { value: "auto", supported: true },
      environmentProviderInputsSlot: {
        props: {
          children: {
            props: {
              value: { branch: { kind: "named", name: "release/v2" } },
            },
          },
        },
      },
    },
  });

  assert.ok(bridge);
  assert.equal(bridge.isModelLoading, false);
  assert.equal(bridge.cloudSelected, false);
  assert.deepEqual(bridge.state, {
    executionTarget: "local",
    providerId: "codex",
    model: "gpt-5.4",
    reasoningLevel: "xhigh",
    serviceTier: "fast",
    permissionMode: "auto",
    environment: {
      type: "provider",
      environmentProviderId: "git-worktree",
      machine: { type: "existing", hostId: "host_mac_studio" },
      inputs: { branch: { kind: "named", name: "release/v2" } },
    },
  });
});

test("extractExecutionStateFromComposerProps captures cloud + branch without overwriting local access mode", () => {
  const prev: SavedDraftExecutionState = {
    providerId: "claude-code",
    model: "claude-opus-4-6",
    reasoningLevel: "max",
    permissionMode: "accept-edits",
    executionTarget: "local",
  };

  let cloudSelectedCalled = false;
  const bridge = extractExecutionStateFromComposerProps({
    execution: {
      provider: { selectedId: "claude-code" },
      model: { active: { model: "claude-opus-4-6" }, selected: "claude-opus-4-6", isLoading: false },
      reasoning: { value: "max" },
      serviceTier: { value: "default", supported: false },
    },
    modeConfig: {
      environment: {
        cloud: {
          selected: true,
          onSelect: () => {
            cloudSelectedCalled = true;
          },
        },
        value: "provider:git-worktree",
        isLoading: false,
        providers: [],
      },
      worktree: { value: null },
      // Cloudroom forces value:"full" with supported:false in Cloud mode.
      permission: { value: "full", supported: false },
      cloudInputsSlot: {
        props: {
          children: [
            { props: { projectId: "proj_1", fromRemote: true, value: "main", onChange: () => {} } },
            { props: { enabled: true, value: "cenv_123", onChange: () => {} } },
          ],
        },
      },
    },
  });

  assert.ok(bridge);
  assert.equal(bridge.cloudSelected, true);
  assert.equal(bridge.state.permissionMode, undefined);
  assert.equal(bridge.state.executionTarget, "cloud");
  assert.equal(bridge.state.cloudBaseBranch, "main");
  assert.equal(bridge.state.cloudEnvironmentId, "cenv_123");

  bridge.selectCloud?.();
  assert.equal(cloudSelectedCalled, true);

  // Merging cloud observation preserves prior local permissionMode.
  const merged = mergeExecutionState(prev, bridge.state);
  assert.equal(merged?.executionTarget, "cloud");
  assert.equal(merged?.permissionMode, "accept-edits");
});

test("loading frames do not erase saved model or reasoning effort", () => {
  const saved: SavedDraftExecutionState = {
    providerId: "codex",
    model: "gpt-5.4",
    reasoningLevel: "xhigh",
    serviceTier: "fast",
    permissionMode: "full",
    executionTarget: "local",
  };

  const loadingBridge = extractExecutionStateFromComposerProps({
    execution: {
      provider: { selectedId: "codex" },
      model: { active: undefined, selected: "", isLoading: true },
      reasoning: { value: "medium" },
      serviceTier: { value: "default", supported: true },
    },
    modeConfig: {
      environment: {
        cloud: { selected: false },
        value: "",
        isLoading: true,
        providers: [],
      },
      permission: { value: "accept-edits", supported: true, displayOverride: "Choose access" },
    },
  });

  assert.ok(loadingBridge);
  assert.equal(loadingBridge.state.model, undefined);
  assert.equal(loadingBridge.state.reasoningLevel, undefined);
  assert.equal(loadingBridge.state.permissionMode, undefined);

  const merged = mergeExecutionState(saved, loadingBridge.state);
  assert.deepEqual(merged, saved);
});

test("resolveNewThreadComposerSeed maps local, cloud, and fallback local environments accurately", () => {
  const localConcrete = resolveNewThreadComposerSeed({
    providerId: "claude-code",
    model: "claude-sonnet-4-6",
    reasoningLevel: "high",
    serviceTier: "fast",
    permissionMode: "auto",
    executionTarget: "local",
    environment: { type: "reuse", environmentId: "env_wt1" },
  });
  assert.deepEqual(localConcrete, {
    defaultProviderId: "claude-code",
    defaultModel: "claude-sonnet-4-6",
    defaultReasoningLevel: "high",
    defaultServiceTier: "fast",
    defaultPermissionMode: "auto",
    defaultEnvironment: { type: "reuse", environmentId: "env_wt1" },
  });

  // Local without explicit environment still passes project-default so Cloudroom stays Local.
  const localDefault = resolveNewThreadComposerSeed({
    providerId: "codex",
    model: "gpt-5.4",
    executionTarget: "local",
  });
  assert.deepEqual(localDefault.defaultEnvironment, { type: "project-default" });

  // Cloud omits defaultEnvironment so Cloudroom does not force local mode.
  const cloudSeed = resolveNewThreadComposerSeed({
    providerId: "codex",
    model: "gpt-5.4",
    reasoningLevel: "max",
    executionTarget: "cloud",
  });
  assert.equal(cloudSeed.defaultEnvironment, undefined);
  assert.equal(cloudSeed.defaultModel, "gpt-5.4");
  assert.equal(cloudSeed.defaultReasoningLevel, "max");
});

test("adaptExecutionForProjectSwitch keeps model, effort, access, and target while dropping stale project refs", () => {
  const reuseExec: SavedDraftExecutionState = {
    providerId: "codex",
    model: "gpt-5.4",
    reasoningLevel: "xhigh",
    permissionMode: "full",
    executionTarget: "local",
    environment: { type: "reuse", environmentId: "env_old_proj" },
  };
  const switchedReuse = adaptExecutionForProjectSwitch(reuseExec, {
    fromPersonal: false,
    toPersonal: false,
  });
  assert.equal(switchedReuse?.model, "gpt-5.4");
  assert.equal(switchedReuse?.reasoningLevel, "xhigh");
  assert.equal(switchedReuse?.permissionMode, "full");
  assert.equal(switchedReuse?.executionTarget, "local");
  assert.equal(switchedReuse?.environment, undefined);

  const worktreeExec: SavedDraftExecutionState = {
    providerId: "claude-code",
    model: "claude-opus-4-6",
    reasoningLevel: "max",
    permissionMode: "auto",
    executionTarget: "local",
    environment: {
      type: "provider",
      environmentProviderId: "git-worktree",
      machine: { type: "existing", hostId: "host_1" },
      inputs: { branch: { kind: "named", name: "old-repo-branch" } },
    },
  };
  const switchedRepo = adaptExecutionForProjectSwitch(worktreeExec, {
    fromPersonal: false,
    toPersonal: false,
  });
  assert.deepEqual(switchedRepo?.environment, {
    type: "provider",
    environmentProviderId: "git-worktree",
    machine: { type: "existing", hostId: "host_1" },
    inputs: null,
  });
});

test("sanitizeSavedDraftExecutionState rejects invalid enums and keeps valid fields", () => {
  const sanitized = sanitizeSavedDraftExecutionState({
    providerId: "claude-code",
    model: "claude-opus-4-6",
    reasoningLevel: "bogus",
    serviceTier: "fast",
    permissionMode: "superadmin",
    executionTarget: "cloud",
    environment: { type: "reuse", environmentId: "" },
  });
  assert.deepEqual(sanitized, {
    providerId: "claude-code",
    model: "claude-opus-4-6",
    serviceTier: "fast",
    executionTarget: "cloud",
  });
});

test("draft-store persists and reloads complete execution state across park and picker-only edits", () => {
  const storage = installFakeWindow();
  _resetDraftStoreForTests();

  const id = generateDraftId();
  setActiveComposeDraftId(id);

  // User picks model, effort, cloud, and access BEFORE typing text.
  const pickedBeforeTyping: SavedDraftExecutionState = {
    providerId: "codex",
    model: "gpt-5.4",
    reasoningLevel: "xhigh",
    serviceTier: "fast",
    permissionMode: "auto",
    executionTarget: "cloud",
  };
  syncComposeDraftExecution(id, pickedBeforeTyping);

  // Now user types text (and Cloudroom writes its promptbox storage key).
  storage.setItem(
    cloudroomPluginDraftLocalStorageKey(id),
    JSON.stringify({ text: "Ship the refactor", attachments: [] }),
  );
  syncComposeDraft({
    draftId: id,
    projectId: "proj_alpha",
    text: "Ship the refactor",
    attachmentCount: 0,
  });

  // User leaves -> draft parks with full execution state.
  parkComposeDraft(id, "proj_alpha");
  setActiveComposeDraftId(null);

  const parked = getDraftById(id);
  assert.equal(parked?.projectId, "proj_alpha");
  assert.equal(parked?.text, "Ship the refactor");
  assert.deepEqual(parked?.execution, pickedBeforeTyping);

  // User reopens draft and ONLY changes model + switches to Local + Full access (without editing text).
  setActiveComposeDraftId(id);
  const updatedExec: SavedDraftExecutionState = {
    providerId: "claude-code",
    model: "claude-opus-4-6",
    reasoningLevel: "max",
    permissionMode: "full",
    executionTarget: "local",
    environment: {
      type: "provider",
      environmentProviderId: "git-worktree",
      machine: { type: "existing", hostId: "host_mbp" },
      inputs: null,
    },
  };
  syncComposeDraftExecution(id, updatedExec);
  flushDraftStorageNow();

  // Simulate full browser reload (`loadInitialState()`).
  const reloaded = loadInitialState();
  const reloadedDraft = reloaded.newThreadDrafts[id];
  assert.ok(reloadedDraft);
  assert.equal(reloadedDraft.projectId, "proj_alpha");
  assert.equal(reloadedDraft.text, "Ship the refactor");
  assert.equal(reloadedDraft.execution?.providerId, "claude-code");
  assert.equal(reloadedDraft.execution?.model, "claude-opus-4-6");
  assert.equal(reloadedDraft.execution?.reasoningLevel, "max");
  assert.equal(reloadedDraft.execution?.permissionMode, "full");
  assert.equal(reloadedDraft.execution?.executionTarget, "local");
  assert.deepEqual(reloadedDraft.execution?.environment, updatedExec.environment);
});
