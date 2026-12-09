import assert from "node:assert/strict";
import test from "node:test";
import type { PluginSidebarThread } from "@cloudroom-dev/plugin-sdk/app";
import {
  isEffectiveSettled,
  isEffectiveSnoozed,
  isThreadWorking,
  partitionT3Inbox,
  resolveRowStatus,
  resolveUnseenWokeAt,
} from "./inbox-model.ts";
import { classifyHostMachine, detectIssueKeysFromText, type ThreadLifecycleRecord } from "./shared.ts";

function makeThread(overrides: Partial<PluginSidebarThread> = {}): PluginSidebarThread {
  return {
    id: overrides.id ?? "thr_1",
    projectId: overrides.projectId ?? "proj_1",
    title: overrides.title ?? "Test thread",
    titleFallback: overrides.titleFallback ?? null,
    displayTitle: overrides.displayTitle ?? overrides.title ?? "Test thread",
    parentThreadId: overrides.parentThreadId ?? null,
    lifecycleOwnerThreadId: null,
    sourceThreadId: null,
    sectionId: null,
    originKind: null,
    originPluginId: null,
    providerId: "claude-code",
    status: overrides.status ?? "idle",
    runtimeStatus: overrides.runtimeStatus ?? "idle",
    queuedWork: overrides.queuedWork ?? "none",
    hasPendingInteraction: overrides.hasPendingInteraction ?? false,
    activity: overrides.activity ?? {
      workflows: 0,
      backgroundAgents: 0,
      backgroundCommands: 0,
      planMode: 0,
      goals: 0,
    },
    indicator: overrides.indicator ?? "none",
    indicatorLabel: null,
    isUnread: overrides.isUnread ?? false,
    isPinned: overrides.isPinned ?? false,
    pinnedAt: overrides.pinnedAt ?? null,
    pinSortKey: overrides.pinSortKey ?? null,
    isArchived: overrides.isArchived ?? false,
    archivedAt: null,
    href: `/projects/${overrides.projectId ?? "proj_1"}/threads/${overrides.id ?? "thr_1"}`,
    isHidden: overrides.isHidden ?? false,
    environment: overrides.environment ?? {
      id: "env_1",
      name: "Checkout",
      branchName: "main",
      path: "/tmp/repo",
      isWorktree: false,
      providerId: null,
      workspaceDisplayKind: null,
    },
    host: overrides.host ?? { id: "host_1", name: "MacBook Pro" },
    createdAt: overrides.createdAt ?? 1000,
    updatedAt: overrides.updatedAt ?? 1000,
    lastReadAt: overrides.lastReadAt ?? null,
    latestAttentionAt: overrides.latestAttentionAt ?? 1000,
  };
}

test("working threads move into Working shelf, except when blocked on input or pinned", () => {
  const running = makeThread({ id: "thr_run", status: "active", runtimeStatus: "active" });
  const needsInput = makeThread({
    id: "thr_input",
    status: "active",
    runtimeStatus: "active",
    hasPendingInteraction: true,
    indicator: "waiting-for-input",
  });
  const pinnedRun = makeThread({
    id: "thr_pin",
    status: "active",
    runtimeStatus: "active",
    isPinned: true,
    pinnedAt: 2000,
  });

  assert.equal(isThreadWorking(running), true);
  assert.equal(isThreadWorking(needsInput), false);

  const partitioned = partitionT3Inbox({
    threads: [running, needsInput, pinnedRun],
    lifecycleById: new Map(),
    projectId: null,
    workingShelfEnabled: true,
    nowMs: 5000,
  });

  assert.deepEqual(partitioned.pinned.map((t) => t.id), ["thr_pin"]);
  assert.deepEqual(partitioned.inbox.map((t) => t.id), ["thr_input"]);
  assert.deepEqual(partitioned.working.map((t) => t.id), ["thr_run"]);
});

test("newly completed thread pops to the top of Inbox with Done status", () => {
  const older = makeThread({ id: "thr_old", createdAt: 1000, latestAttentionAt: 1000 });
  const justDone = makeThread({
    id: "thr_done",
    createdAt: 500,
    latestAttentionAt: 9000,
    isUnread: true,
    indicator: "unread-success",
  });

  const partitioned = partitionT3Inbox({
    threads: [older, justDone],
    lifecycleById: new Map(),
    projectId: null,
    workingShelfEnabled: true,
    nowMs: 10_000,
  });

  assert.deepEqual(partitioned.inbox.map((t) => t.id), ["thr_done", "thr_old"]);
  assert.equal(resolveRowStatus(justDone, undefined, 10_000).kind, "done");
  assert.equal(partitioned.unreadCount, 1);
});

test("snoozed thread parks until wake time, then wakes with Woke badge and returns to Inbox", () => {
  const thread = makeThread({ id: "thr_s", createdAt: 1000, lastReadAt: 2000 });
  const record: ThreadLifecycleRecord = {
    threadId: "thr_s",
    settledAt: null,
    snoozedAt: 3000,
    snoozedUntil: 8000,
    wokeAcknowledgedAt: null,
    workingStartedAt: null,
    lastCompletedAt: null,
    autoSettleDisabled: false,
  };

  assert.equal(isEffectiveSnoozed(thread, record, 5000), true);
  assert.equal(resolveUnseenWokeAt(thread, record, 5000), null);

  // After wake time passes:
  assert.equal(isEffectiveSnoozed(thread, record, 9000), false);
  assert.equal(resolveUnseenWokeAt(thread, record, 9000), 8000);
  assert.equal(resolveRowStatus(thread, record, 9000).kind, "woke");

  // After acknowledging wake:
  const acked = { ...record, wokeAcknowledgedAt: 8500 };
  assert.equal(resolveUnseenWokeAt(thread, acked, 9000), null);
});

test("settled thread stays at the bottom unless new unread activity arrives after settle", () => {
  const thread = makeThread({ id: "thr_set", latestAttentionAt: 2000, isUnread: false });
  const record: ThreadLifecycleRecord = {
    threadId: "thr_set",
    settledAt: 3000,
    snoozedAt: null,
    snoozedUntil: null,
    wokeAcknowledgedAt: null,
    workingStartedAt: null,
    lastCompletedAt: null,
    autoSettleDisabled: false,
  };

  assert.equal(isEffectiveSettled(thread, record), true);

  const newlyCompleted = makeThread({ id: "thr_set", latestAttentionAt: 5000, isUnread: true });
  assert.equal(isEffectiveSettled(newlyCompleted, record), false);

  // Auto-settle after 72h unless opted out via unsettle:
  const oldMs = 100 * 60 * 60 * 1000;
  const oldThread = makeThread({ id: "thr_old", createdAt: 1000, latestAttentionAt: 1000, isUnread: false });
  assert.equal(isEffectiveSettled(oldThread, undefined, { nowMs: oldMs, autoSettleHours: 72 }), true);
  assert.equal(
    isEffectiveSettled(
      oldThread,
      { ...record, threadId: "thr_old", settledAt: null, autoSettleDisabled: true },
      { nowMs: oldMs, autoSettleHours: 72 },
    ),
    false,
  );
});

test("child threads hide when parent is visible and remain visible if orphaned", () => {
  const parent = makeThread({ id: "thr_p", createdAt: 1000 });
  const child = makeThread({ id: "thr_c", parentThreadId: "thr_p", createdAt: 2000 });
  const orphan = makeThread({ id: "thr_o", parentThreadId: "thr_missing", createdAt: 3000 });

  const partitioned = partitionT3Inbox({
    threads: [parent, child, orphan],
    lifecycleById: new Map(),
    projectId: null,
    workingShelfEnabled: true,
    nowMs: 5000,
  });

  assert.deepEqual(partitioned.inbox.map((t) => t.id), ["thr_o", "thr_p"]);
});

test("host classification distinguishes Local vs Cloud vs Remote SSH", () => {
  assert.deepEqual(
    classifyHostMachine({ id: "h1", name: "Joe's MacBook Pro", type: "persistent", platform: "darwin", machineProviderId: null }),
    { kind: "laptop", isCloud: false, isLocal: true },
  );
  assert.deepEqual(
    classifyHostMachine({ id: "h2", name: "Cloud sandbox", type: "ephemeral", platform: "linux", machineProviderId: "cloud" }),
    { kind: "cloud", isCloud: true, isLocal: false },
  );
  assert.deepEqual(
    classifyHostMachine({ id: "h3", name: "prod-box", type: "persistent", platform: "linux", machineProviderId: "ssh" }),
    { kind: "server", isCloud: false, isLocal: false },
  );
});

test("detectIssueKeysFromText finds Linear/Jira keys and ignores technical tokens", () => {
  assert.deepEqual(detectIssueKeysFromText("Fix ENG-142 and LUM-7 for UTF-8 / HTTP-2"), [
    "ENG-142",
    "LUM-7",
  ]);
});
