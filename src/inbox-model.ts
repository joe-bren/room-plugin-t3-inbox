import type { PluginSidebarThread } from "@cloudroom-dev/plugin-sdk/app";
import type { ThreadLifecycleRecord } from "./shared";

export const SETTLED_INITIAL_COUNT = 10;
export const SETTLED_PAGE_COUNT = 25;

export type T3ThreadSection = "pinned" | "inbox" | "working" | "snoozed" | "settled";

export type T3RowStatusKind =
  | "approval"
  | "input"
  | "failed"
  | "connecting"
  | "preparing"
  | "working"
  | "waiting"
  | "woke"
  | "done"
  | "ready";

export interface T3RowStatusPresentation {
  kind: T3RowStatusKind;
  label: string | null;
}

export function threadDisplayTitle(thread: PluginSidebarThread): string {
  const display = thread.displayTitle?.trim();
  if (display) return display;
  const title = thread.title?.trim();
  if (title) return title;
  const fallback = thread.titleFallback?.trim();
  return fallback ? fallback : "Untitled thread";
}

/**
 * Whether a thread is currently running/working and belongs in the collapsible Working shelf
 * (matching T3 Code's `isThreadWorking`). Threads blocked on user input/approval or failed
 * NEVER stay hidden in Working — they surface immediately in Inbox!
 */
export function isThreadWorking(thread: PluginSidebarThread): boolean {
  if (thread.hasPendingInteraction || thread.indicator === "waiting-for-input") {
    return false;
  }
  if (thread.runtimeStatus === "error" || thread.indicator === "unread-error") {
    return false;
  }
  if (
    thread.status === "active" ||
    thread.status === "starting" ||
    thread.status === "stopping" ||
    thread.runtimeStatus === "active" ||
    thread.runtimeStatus === "starting" ||
    thread.runtimeStatus === "stopping" ||
    thread.runtimeStatus === "provisioning" ||
    thread.runtimeStatus === "waiting-for-host"
  ) {
    return true;
  }
  if (
    thread.indicator === "runtime" ||
    thread.indicator === "working-draft" ||
    thread.indicator === "goal" ||
    thread.indicator === "workflow" ||
    thread.indicator === "background-agent"
  ) {
    return true;
  }
  return false;
}

/**
 * Whether a thread is currently actively snoozed (timer has not passed and thread did not raise hand).
 */
export function isEffectiveSnoozed(
  thread: PluginSidebarThread,
  record: ThreadLifecycleRecord | undefined,
  nowMs: number,
): boolean {
  if (!record || record.snoozedUntil === null) return false;
  if (record.snoozedUntil <= nowMs) return false;
  // Raising hand (approval / user input / fresh error) wakes a snoozed thread early.
  if (thread.hasPendingInteraction || thread.indicator === "waiting-for-input") return false;
  if (
    (thread.runtimeStatus === "error" || thread.indicator === "unread-error") &&
    (record.snoozedAt === null || thread.latestAttentionAt > record.snoozedAt)
  ) {
    return false;
  }
  return true;
}

/**
 * Returns the wake timestamp if this thread woke from snooze and the user hasn't dismissed/visited it yet.
 */
export function resolveUnseenWokeAt(
  thread: PluginSidebarThread,
  record: ThreadLifecycleRecord | undefined,
  nowMs: number,
): number | null {
  if (!record || record.snoozedUntil === null) return null;
  if (record.settledAt !== null) return null;

  let wokeAt: number | null = null;
  if (record.snoozedUntil <= nowMs) {
    wokeAt = record.snoozedUntil;
  } else if (thread.hasPendingInteraction || thread.indicator === "waiting-for-input") {
    wokeAt = Math.max(record.snoozedAt ?? 0, thread.latestAttentionAt);
  }
  if (wokeAt === null) return null;

  if (record.wokeAcknowledgedAt !== null && record.wokeAcknowledgedAt >= wokeAt) {
    return null;
  }
  if (thread.lastReadAt !== null && thread.lastReadAt >= wokeAt) {
    return null;
  }
  return wokeAt;
}

export function isEffectiveSettled(
  thread: PluginSidebarThread,
  record: ThreadLifecycleRecord | undefined,
  options?: { nowMs?: number; autoSettleHours?: number },
): boolean {
  if (isThreadWorking(thread)) return false;
  if (thread.hasPendingInteraction || thread.indicator === "waiting-for-input") return false;
  if (thread.isPinned) return false;

  if (record && record.settledAt !== null) {
    // Fresh unread completion or failure after settle brings the thread back to Inbox automatically.
    if (thread.isUnread && thread.latestAttentionAt > record.settledAt) return false;
    return true;
  }

  const autoHours = options?.autoSettleHours ?? 0;
  const nowMs = options?.nowMs;
  if (
    autoHours > 0 &&
    nowMs !== undefined &&
    !record?.autoSettleDisabled &&
    !thread.isUnread &&
    thread.indicator !== "unread-success" &&
    thread.indicator !== "unread-error"
  ) {
    const lastMeaningfulAt = Math.max(
      thread.createdAt,
      thread.latestAttentionAt,
      record?.lastCompletedAt ?? 0,
    );
    if (nowMs - lastMeaningfulAt >= autoHours * 60 * 60 * 1000) {
      return true;
    }
  }

  return false;
}

export function canParkThread(thread: PluginSidebarThread): boolean {
  if (thread.hasPendingInteraction || thread.indicator === "waiting-for-input") return false;
  if (thread.runtimeStatus === "provisioning" || thread.runtimeStatus === "starting") return false;
  return true;
}

export function resolveRowStatus(
  thread: PluginSidebarThread,
  record: ThreadLifecycleRecord | undefined,
  nowMs: number,
): T3RowStatusPresentation {
  if (thread.hasPendingInteraction || thread.indicator === "waiting-for-input") {
    return { kind: "input", label: "Input" };
  }
  if (thread.runtimeStatus === "error" || thread.indicator === "unread-error") {
    return { kind: "failed", label: "Failed" };
  }
  if (thread.runtimeStatus === "host-reconnecting") {
    return { kind: "connecting", label: "Reconnecting" };
  }
  if (thread.runtimeStatus === "provisioning" || thread.runtimeStatus === "starting") {
    return { kind: "preparing", label: "Setting up" };
  }
  if (thread.runtimeStatus === "waiting-for-host") {
    return { kind: "waiting", label: "Waiting" };
  }
  if (isThreadWorking(thread)) {
    const label = thread.activity.goals > 0 ? "Goal" : "Working";
    return { kind: "working", label };
  }
  if (thread.queuedWork === "waiting") {
    return { kind: "waiting", label: "Queued" };
  }
  const wokeAt = resolveUnseenWokeAt(thread, record, nowMs);
  if (wokeAt !== null) {
    return { kind: "woke", label: "Woke" };
  }
  if (thread.isUnread || thread.indicator === "unread-success") {
    return { kind: "done", label: "Done" };
  }
  return { kind: "ready", label: null };
}

/**
 * T3 inbox recession rule: unread, woke, failed, input/approval, draft, and active rows
 * stay crisp & bold; busy rows and already-read idle rows step back gently.
 */
export function shouldRecedeRow(input: {
  status: T3RowStatusKind;
  isActive: boolean;
  hasDraft: boolean;
}): boolean {
  if (input.isActive || input.hasDraft) return false;
  if (
    input.status === "input" ||
    input.status === "approval" ||
    input.status === "failed" ||
    input.status === "woke" ||
    input.status === "done"
  ) {
    return false;
  }
  return true;
}

export function visibleNonArchivedThreads(
  threads: readonly PluginSidebarThread[],
): PluginSidebarThread[] {
  return threads.filter((thread) => !thread.isArchived && !thread.isHidden);
}

export function filterByProject(
  threads: readonly PluginSidebarThread[],
  projectId: string | null,
): PluginSidebarThread[] {
  if (projectId === null) return [...threads];
  return threads.filter((thread) => thread.projectId === projectId);
}

/**
 * Child/subagent threads nest under their parent's badge & header chip rather than
 * cluttering the top-level inbox — unless their parent isn't visible in this scope.
 */
export function hideChildrenOfVisibleParents(
  threads: readonly PluginSidebarThread[],
): PluginSidebarThread[] {
  const visibleIds = new Set(threads.map((t) => t.id));
  return threads.filter(
    (thread) => thread.parentThreadId === null || !visibleIds.has(thread.parentThreadId),
  );
}

export function childrenOf(
  threads: readonly PluginSidebarThread[],
  parentThreadId: string,
): PluginSidebarThread[] {
  return threads
    .filter(
      (thread) =>
        !thread.isArchived && !thread.isHidden && thread.parentThreadId === parentThreadId,
    )
    .sort((left, right) => left.createdAt - right.createdAt);
}

export function parentOf(
  threads: readonly PluginSidebarThread[],
  threadId: string,
): PluginSidebarThread | null {
  const thread = threads.find((candidate) => candidate.id === threadId);
  if (!thread?.parentThreadId) return null;
  return threads.find((candidate) => candidate.id === thread.parentThreadId) ?? null;
}

function inboxReturnTimestamp(
  thread: PluginSidebarThread,
  record: ThreadLifecycleRecord | undefined,
  nowMs: number,
): number {
  const wokeAt = resolveUnseenWokeAt(thread, record, nowMs) ?? 0;
  return Math.max(
    thread.createdAt,
    thread.latestAttentionAt,
    record?.lastCompletedAt ?? 0,
    wokeAt,
  );
}

export interface PartitionedT3Inbox {
  pinned: PluginSidebarThread[];
  inbox: PluginSidebarThread[];
  working: PluginSidebarThread[];
  snoozed: PluginSidebarThread[];
  settled: PluginSidebarThread[];
  unreadCount: number;
}

export function partitionT3Inbox(input: {
  threads: readonly PluginSidebarThread[];
  lifecycleById: ReadonlyMap<string, ThreadLifecycleRecord>;
  projectId: string | null;
  workingShelfEnabled: boolean;
  autoSettleHours?: number;
  nowMs: number;
}): PartitionedT3Inbox {
  const visible = visibleNonArchivedThreads(input.threads);
  const scoped = filterByProject(visible, input.projectId);
  const topLevel = hideChildrenOfVisibleParents(scoped);

  const pinned: PluginSidebarThread[] = [];
  const inbox: PluginSidebarThread[] = [];
  const working: PluginSidebarThread[] = [];
  const snoozed: PluginSidebarThread[] = [];
  const settled: PluginSidebarThread[] = [];
  let unreadCount = 0;

  for (const thread of topLevel) {
    const record = input.lifecycleById.get(thread.id);
    if (isEffectiveSnoozed(thread, record, input.nowMs)) {
      snoozed.push(thread);
      continue;
    }
    if (
      isEffectiveSettled(thread, record, {
        nowMs: input.nowMs,
        autoSettleHours: input.autoSettleHours ?? 0,
      })
    ) {
      settled.push(thread);
      continue;
    }
    if (thread.isPinned) {
      pinned.push(thread);
      if (thread.isUnread || thread.hasPendingInteraction) unreadCount += 1;
      continue;
    }
    if (input.workingShelfEnabled && isThreadWorking(thread)) {
      working.push(thread);
      continue;
    }
    inbox.push(thread);
    const status = resolveRowStatus(thread, record, input.nowMs);
    if (
      status.kind === "done" ||
      status.kind === "input" ||
      status.kind === "approval" ||
      status.kind === "failed" ||
      status.kind === "woke"
    ) {
      unreadCount += 1;
    }
  }

  pinned.sort((left, right) => {
    if (left.pinSortKey && right.pinSortKey) {
      const cmp = left.pinSortKey.localeCompare(right.pinSortKey);
      if (cmp !== 0) return cmp;
    } else if (left.pinSortKey) {
      return -1;
    } else if (right.pinSortKey) {
      return 1;
    }
    return (right.pinnedAt ?? 0) - (left.pinnedAt ?? 0) || left.id.localeCompare(right.id);
  });

  // T3 Inbox order: threads that just finished, raised hand, failed, or woke pop straight to the top!
  inbox.sort((left, right) => {
    const leftRec = input.lifecycleById.get(left.id);
    const rightRec = input.lifecycleById.get(right.id);
    const leftTs = inboxReturnTimestamp(left, leftRec, input.nowMs);
    const rightTs = inboxReturnTimestamp(right, rightRec, input.nowMs);
    return rightTs - leftTs || left.id.localeCompare(right.id);
  });

  // Working shelf: newest started/updated on top.
  working.sort((left, right) => {
    const leftStart = input.lifecycleById.get(left.id)?.workingStartedAt ?? left.updatedAt;
    const rightStart = input.lifecycleById.get(right.id)?.workingStartedAt ?? right.updatedAt;
    return rightStart - leftStart || left.id.localeCompare(right.id);
  });

  // Snoozed shelf: soonest wake first.
  snoozed.sort((left, right) => {
    const leftWake = input.lifecycleById.get(left.id)?.snoozedUntil ?? Number.MAX_SAFE_INTEGER;
    const rightWake = input.lifecycleById.get(right.id)?.snoozedUntil ?? Number.MAX_SAFE_INTEGER;
    return leftWake - rightWake || left.id.localeCompare(right.id);
  });

  // Settled shelf: most recently active/settled on top.
  settled.sort((left, right) => {
    const leftSettled =
      input.lifecycleById.get(left.id)?.settledAt ?? Math.max(left.createdAt, left.latestAttentionAt);
    const rightSettled =
      input.lifecycleById.get(right.id)?.settledAt ?? Math.max(right.createdAt, right.latestAttentionAt);
    return rightSettled - leftSettled || left.id.localeCompare(right.id);
  });

  return { pinned, inbox, working, snoozed, settled, unreadCount };
}
