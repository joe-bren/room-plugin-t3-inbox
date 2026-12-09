// Singleton client store for T3 Inbox state.
//
// Performance design:
// - One shared module-level store across T3InboxSidebar, T3ComposePage, and SettingsSection
//   (zero duplicate bootstrap RPCs, zero duplicate Map allocations, zero duplicate timers).
// - Lifecycle-only realtime events call the lightweight `lifecycle` RPC instead of re-fetching
//   hosts, favicons, and base64 uploaded project images.
// - Realtime bursts are coalesced behind a 150ms debounce.
// - `nowMs` only updates on actual snooze wake deadlines (relative timestamps tick in a
//   lightweight 60s leaf clock so cards never re-render on time ticks).
import { useEffect, useMemo, useSyncExternalStore } from "react";
import {
  useRealtime,
  useRealtimeConnectionState,
  useRpc,
  type PluginRpcClient,
} from "@cloudroom-dev/plugin-sdk/app";
import type { t3InboxRpcContract } from "../server";
import {
  T3_INBOX_CHANNEL,
  type HostSummary,
  type ProjectIconColor,
  type ProjectIconConfig,
  type ProjectIconKind,
  type ProjectScriptRecord,
  type ThreadIssueRecord,
  type ThreadIssueState,
  type ThreadIssueTracker,
  type ThreadLifecycleRecord,
} from "./shared";

type InboxRpc = PluginRpcClient<typeof t3InboxRpcContract>;

interface StoreSnapshot {
  loaded: boolean;
  lifecycleById: ReadonlyMap<string, ThreadLifecycleRecord>;
  projectIconsById: ReadonlyMap<string, ProjectIconConfig>;
  faviconsByProjectId: ReadonlyMap<string, string | null>;
  issuesByThreadId: ReadonlyMap<string, readonly ThreadIssueRecord[]>;
  projectScriptsByProjectId: ReadonlyMap<string, readonly ProjectScriptRecord[]>;
  hosts: readonly HostSummary[];
  hostsById: ReadonlyMap<string, HostSummary>;
  defaultProjectsRoot: string;
  regeneratingTitleIds: ReadonlySet<string>;
  nowMs: number;
}

export interface T3InboxStore extends StoreSnapshot {
  settle: (threadId: string) => void;
  settleOnPrMerge: (threadId: string) => void;
  unsettle: (threadId: string) => void;
  setAutoSettleDisabled: (threadId: string, disabled: boolean) => void;
  snooze: (threadId: string, snoozedUntil: number) => void;
  unsnooze: (threadId: string) => void;
  acknowledgeWoke: (threadId: string, acknowledgedAt?: number) => void;
  regenerateTitle: (threadId: string) => Promise<string | null>;
  setProjectIcon: (
    projectId: string,
    next: { kind: ProjectIconKind; value: string; color: ProjectIconColor | null },
  ) => void;
  clearProjectIcon: (projectId: string) => void;
  attachIssue: (input: {
    threadId: string;
    issueKey: string;
    title: string;
    url?: string | null;
    state?: ThreadIssueState;
    tracker?: ThreadIssueTracker;
  }) => Promise<void>;
  updateIssueState: (id: string, state: ThreadIssueState) => void;
  removeIssue: (id: string) => void;
  addProjectScript: (input: {
    projectId: string;
    name: string;
    command: string;
  }) => Promise<ProjectScriptRecord | null>;
  deleteProjectScript: (id: string, projectId: string) => void;
  refreshFavicons: () => Promise<void>;
}

const LIFECYCLE_ONLY_REASONS = new Set([
  "settle",
  "unsettle",
  "snooze",
  "unsnooze",
  "acknowledge-woke",
  "pr-merged-settle",
  "auto-settle-pref",
  "thread-active",
  "thread-idle",
  "thread-failed",
  "interaction-wake",
  "settle-older",
  "cli-settle",
  "cli-unsettle",
  "cli-snooze",
  "cli-wake",
]);

let snapshot: StoreSnapshot = {
  loaded: false,
  lifecycleById: new Map(),
  projectIconsById: new Map(),
  faviconsByProjectId: new Map(),
  issuesByThreadId: new Map(),
  projectScriptsByProjectId: new Map(),
  hosts: [],
  hostsById: new Map(),
  defaultProjectsRoot: "",
  regeneratingTitleIds: new Set(),
  nowMs: Date.now(),
};

const listeners = new Set<() => void>();
let activeRpc: InboxRpc | null = null;
let bootstrapRequested = false;
let pendingRefreshKind: "none" | "lifecycle" | "full" = "none";
let refreshDebounceTimer: ReturnType<typeof setTimeout> | null = null;
let wakeDeadlineTimer: ReturnType<typeof setTimeout> | null = null;

function emit() {
  for (const listener of listeners) listener();
}

function scheduleNextSnoozeWake() {
  if (wakeDeadlineTimer !== null) {
    clearTimeout(wakeDeadlineTimer);
    wakeDeadlineTimer = null;
  }
  if (typeof window === "undefined") return;
  const now = Date.now();
  let soonest: number | null = null;
  for (const row of snapshot.lifecycleById.values()) {
    if (row.snoozedUntil !== null && row.snoozedUntil > now) {
      if (soonest === null || row.snoozedUntil < soonest) {
        soonest = row.snoozedUntil;
      }
    }
  }
  if (soonest === null) return;
  const delay = Math.min(Math.max(50, soonest - now + 100), 24 * 60 * 60 * 1000);
  wakeDeadlineTimer = setTimeout(() => {
    wakeDeadlineTimer = null;
    snapshot = { ...snapshot, nowMs: Date.now() };
    emit();
    scheduleNextSnoozeWake();
  }, delay);
}

function buildIssuesMap(rows: readonly ThreadIssueRecord[]): ReadonlyMap<string, readonly ThreadIssueRecord[]> {
  const map = new Map<string, ThreadIssueRecord[]>();
  for (const issue of rows) {
    const list = map.get(issue.threadId);
    if (list) list.push(issue);
    else map.set(issue.threadId, [issue]);
  }
  return map;
}

function buildScriptsMap(
  rows: readonly ProjectScriptRecord[],
): ReadonlyMap<string, readonly ProjectScriptRecord[]> {
  const map = new Map<string, ProjectScriptRecord[]>();
  for (const script of rows) {
    const list = map.get(script.projectId);
    if (list) list.push(script);
    else map.set(script.projectId, [script]);
  }
  return map;
}

function runFullRefresh(rpc: InboxRpc) {
  void rpc
    .call("bootstrap", null)
    .then((res) => {
      snapshot = {
        ...snapshot,
        loaded: true,
        lifecycleById: new Map(res.lifecycle.map((r) => [r.threadId, r])),
        projectIconsById: new Map(res.projectIcons.map((i) => [i.projectId, i])),
        faviconsByProjectId: new Map(res.projectFavicons.map((f) => [f.projectId, f.dataUrl])),
        issuesByThreadId: buildIssuesMap(res.threadIssues),
        projectScriptsByProjectId: buildScriptsMap(res.projectScripts),
        hosts: res.hosts,
        hostsById: new Map(res.hosts.map((h) => [h.id, h])),
        defaultProjectsRoot: res.defaultProjectsRoot,
        nowMs: Date.now(),
      };
      emit();
      scheduleNextSnoozeWake();
    })
    .catch(() => {
      // Keep optimistic state on transient error.
    });
}

function runLifecycleRefresh(rpc: InboxRpc) {
  void rpc
    .call("lifecycle", null)
    .then((res) => {
      snapshot = {
        ...snapshot,
        lifecycleById: new Map(res.lifecycle.map((r) => [r.threadId, r])),
        nowMs: Date.now(),
      };
      emit();
      scheduleNextSnoozeWake();
    })
    .catch(() => {
      // Keep optimistic state on transient error.
    });
}

function scheduleRealtimeRefresh(kind: "lifecycle" | "full") {
  if (kind === "full") {
    pendingRefreshKind = "full";
  } else if (pendingRefreshKind === "none") {
    pendingRefreshKind = "lifecycle";
  }
  if (refreshDebounceTimer !== null) return;
  refreshDebounceTimer = setTimeout(() => {
    refreshDebounceTimer = null;
    const toRun = pendingRefreshKind;
    pendingRefreshKind = "none";
    const rpc = activeRpc;
    if (!rpc) return;
    if (toRun === "full") runFullRefresh(rpc);
    else if (toRun === "lifecycle") runLifecycleRefresh(rpc);
  }, 150);
}

function optimisticUpdateLifecycle(
  threadId: string,
  updater: (prev: ThreadLifecycleRecord | undefined) => ThreadLifecycleRecord,
) {
  const nextMap = new Map(snapshot.lifecycleById);
  nextMap.set(threadId, updater(nextMap.get(threadId)));
  snapshot = { ...snapshot, lifecycleById: nextMap, nowMs: Date.now() };
  emit();
  scheduleNextSnoozeWake();
}

// Stable action functions (identical reference forever — preserves React.memo across all rows!).
const stableActions = {
  settle(threadId: string) {
    const at = Date.now();
    optimisticUpdateLifecycle(threadId, (prev) => ({
      threadId,
      settledAt: at,
      snoozedUntil: null,
      snoozedAt: null,
      wokeAcknowledgedAt: null,
      workingStartedAt: prev?.workingStartedAt ?? null,
      lastCompletedAt: prev?.lastCompletedAt ?? null,
      autoSettleDisabled: false,
    }));
    const rpc = activeRpc;
    if (rpc) void rpc.call("settle", { threadId }).catch(() => scheduleRealtimeRefresh("lifecycle"));
  },

  settleOnPrMerge(threadId: string) {
    const existing = snapshot.lifecycleById.get(threadId);
    if (existing?.autoSettleDisabled || existing?.settledAt !== null) return;
    const at = Date.now();
    optimisticUpdateLifecycle(threadId, (prev) => ({
      threadId,
      settledAt: at,
      snoozedUntil: null,
      snoozedAt: null,
      wokeAcknowledgedAt: null,
      workingStartedAt: prev?.workingStartedAt ?? null,
      lastCompletedAt: prev?.lastCompletedAt ?? null,
      autoSettleDisabled: false,
    }));
    const rpc = activeRpc;
    if (rpc) {
      void rpc
        .call("settleOnPrMerge", { threadId })
        .catch(() => scheduleRealtimeRefresh("lifecycle"));
    }
  },

  unsettle(threadId: string) {
    optimisticUpdateLifecycle(threadId, (prev) => ({
      threadId,
      settledAt: null,
      snoozedUntil: prev?.snoozedUntil ?? null,
      snoozedAt: prev?.snoozedAt ?? null,
      wokeAcknowledgedAt: prev?.wokeAcknowledgedAt ?? null,
      workingStartedAt: prev?.workingStartedAt ?? null,
      lastCompletedAt: Date.now(),
      autoSettleDisabled: true,
    }));
    const rpc = activeRpc;
    if (rpc) void rpc.call("unsettle", { threadId }).catch(() => scheduleRealtimeRefresh("lifecycle"));
  },

  setAutoSettleDisabled(threadId: string, disabled: boolean) {
    optimisticUpdateLifecycle(threadId, (prev) => ({
      threadId,
      settledAt: disabled ? null : prev?.settledAt ?? null,
      snoozedUntil: prev?.snoozedUntil ?? null,
      snoozedAt: prev?.snoozedAt ?? null,
      wokeAcknowledgedAt: prev?.wokeAcknowledgedAt ?? null,
      workingStartedAt: prev?.workingStartedAt ?? null,
      lastCompletedAt: prev?.lastCompletedAt ?? null,
      autoSettleDisabled: disabled,
    }));
    const rpc = activeRpc;
    if (rpc) {
      void rpc
        .call("setAutoSettleDisabled", { threadId, disabled })
        .catch(() => scheduleRealtimeRefresh("lifecycle"));
    }
  },

  snooze(threadId: string, snoozedUntil: number) {
    const at = Date.now();
    optimisticUpdateLifecycle(threadId, (prev) => ({
      threadId,
      settledAt: null,
      snoozedUntil,
      snoozedAt: at,
      wokeAcknowledgedAt: null,
      workingStartedAt: prev?.workingStartedAt ?? null,
      lastCompletedAt: prev?.lastCompletedAt ?? null,
      autoSettleDisabled: prev?.autoSettleDisabled ?? false,
    }));
    const rpc = activeRpc;
    if (rpc) {
      void rpc
        .call("snooze", { threadId, snoozedUntil })
        .catch(() => scheduleRealtimeRefresh("lifecycle"));
    }
  },

  unsnooze(threadId: string) {
    optimisticUpdateLifecycle(threadId, (prev) => ({
      threadId,
      settledAt: null,
      snoozedUntil: null,
      snoozedAt: null,
      wokeAcknowledgedAt: null,
      workingStartedAt: prev?.workingStartedAt ?? null,
      lastCompletedAt: Date.now(),
      autoSettleDisabled: prev?.autoSettleDisabled ?? false,
    }));
    const rpc = activeRpc;
    if (rpc) void rpc.call("unsnooze", { threadId }).catch(() => scheduleRealtimeRefresh("lifecycle"));
  },

  acknowledgeWoke(threadId: string, acknowledgedAt?: number) {
    const at = acknowledgedAt ?? Date.now();
    optimisticUpdateLifecycle(threadId, (prev) => ({
      threadId,
      settledAt: prev?.settledAt ?? null,
      snoozedUntil: prev?.snoozedUntil ?? null,
      snoozedAt: prev?.snoozedAt ?? null,
      wokeAcknowledgedAt: at,
      workingStartedAt: prev?.workingStartedAt ?? null,
      lastCompletedAt: prev?.lastCompletedAt ?? null,
      autoSettleDisabled: prev?.autoSettleDisabled ?? false,
    }));
    const rpc = activeRpc;
    if (rpc) {
      void rpc
        .call("acknowledgeWoke", { threadId, acknowledgedAt: at })
        .catch(() => scheduleRealtimeRefresh("lifecycle"));
    }
  },

  async regenerateTitle(threadId: string): Promise<string | null> {
    const rpc = activeRpc;
    if (!rpc) return null;
    const nextAdding = new Set(snapshot.regeneratingTitleIds);
    nextAdding.add(threadId);
    snapshot = { ...snapshot, regeneratingTitleIds: nextAdding };
    emit();
    try {
      const res = await rpc.call("regenerateTitle", { threadId });
      return res.title;
    } catch {
      return null;
    } finally {
      const nextRemoving = new Set(snapshot.regeneratingTitleIds);
      nextRemoving.delete(threadId);
      snapshot = { ...snapshot, regeneratingTitleIds: nextRemoving };
      emit();
    }
  },

  setProjectIcon(
    projectId: string,
    next: { kind: ProjectIconKind; value: string; color: ProjectIconColor | null },
  ) {
    const updated: ProjectIconConfig = {
      projectId,
      kind: next.kind,
      value: next.value,
      color: next.color,
      updatedAt: Date.now(),
    };
    const nextIcons = new Map(snapshot.projectIconsById);
    nextIcons.set(projectId, updated);
    snapshot = { ...snapshot, projectIconsById: nextIcons };
    emit();
    const rpc = activeRpc;
    if (rpc) {
      void rpc
        .call("setProjectIcon", {
          projectId,
          kind: next.kind,
          value: next.value,
          color: next.color,
        })
        .catch(() => scheduleRealtimeRefresh("full"));
    }
  },

  clearProjectIcon(projectId: string) {
    const nextIcons = new Map(snapshot.projectIconsById);
    nextIcons.delete(projectId);
    snapshot = { ...snapshot, projectIconsById: nextIcons };
    emit();
    const rpc = activeRpc;
    if (rpc) {
      void rpc.call("clearProjectIcon", { projectId }).catch(() => scheduleRealtimeRefresh("full"));
    }
  },

  async attachIssue(input: {
    threadId: string;
    issueKey: string;
    title: string;
    url?: string | null;
    state?: ThreadIssueState;
    tracker?: ThreadIssueTracker;
  }) {
    const rpc = activeRpc;
    if (!rpc) return;
    const created = await rpc.call("attachIssue", {
      threadId: input.threadId,
      issueKey: input.issueKey,
      title: input.title,
      url: input.url ?? null,
      state: input.state ?? "open",
      tracker: input.tracker ?? "github",
    });
    const nextMap = new Map(snapshot.issuesByThreadId);
    const prev = nextMap.get(created.threadId) ?? [];
    nextMap.set(created.threadId, [...prev, created]);
    snapshot = { ...snapshot, issuesByThreadId: nextMap };
    emit();
  },

  updateIssueState(id: string, state: ThreadIssueState) {
    const nextMap = new Map<string, readonly ThreadIssueRecord[]>();
    for (const [tid, list] of snapshot.issuesByThreadId.entries()) {
      let changed = false;
      const mapped = list.map((issue) => {
        if (issue.id === id) {
          changed = true;
          return { ...issue, state };
        }
        return issue;
      });
      nextMap.set(tid, changed ? mapped : list);
    }
    snapshot = { ...snapshot, issuesByThreadId: nextMap };
    emit();
    const rpc = activeRpc;
    if (rpc) void rpc.call("updateIssueState", { id, state }).catch(() => scheduleRealtimeRefresh("full"));
  },

  removeIssue(id: string) {
    const nextMap = new Map<string, readonly ThreadIssueRecord[]>();
    for (const [tid, list] of snapshot.issuesByThreadId.entries()) {
      const filtered = list.filter((issue) => issue.id !== id);
      if (filtered.length > 0) nextMap.set(tid, filtered);
    }
    snapshot = { ...snapshot, issuesByThreadId: nextMap };
    emit();
    const rpc = activeRpc;
    if (rpc) void rpc.call("removeIssue", { id }).catch(() => scheduleRealtimeRefresh("full"));
  },

  async addProjectScript(input: { projectId: string; name: string; command: string }) {
    const rpc = activeRpc;
    if (!rpc) return null;
    const created = await rpc.call("addProjectScript", {
      projectId: input.projectId,
      name: input.name,
      command: input.command,
    });
    const nextMap = new Map(snapshot.projectScriptsByProjectId);
    const prev = nextMap.get(created.projectId) ?? [];
    nextMap.set(created.projectId, [...prev, created]);
    snapshot = { ...snapshot, projectScriptsByProjectId: nextMap };
    emit();
    return created;
  },

  deleteProjectScript(id: string, projectId: string) {
    const nextMap = new Map<string, readonly ProjectScriptRecord[]>();
    for (const [pid, list] of snapshot.projectScriptsByProjectId.entries()) {
      const filtered = pid === projectId ? list.filter((s) => s.id !== id) : list;
      if (filtered.length > 0) nextMap.set(pid, filtered);
    }
    snapshot = { ...snapshot, projectScriptsByProjectId: nextMap };
    emit();
    const rpc = activeRpc;
    if (rpc) {
      void rpc.call("deleteProjectScript", { id, projectId }).catch(() => scheduleRealtimeRefresh("full"));
    }
  },

  async refreshFavicons() {
    const rpc = activeRpc;
    if (!rpc) return;
    const res = await rpc.call("refreshFavicons", null);
    snapshot = {
      ...snapshot,
      faviconsByProjectId: new Map(res.projectFavicons.map((f) => [f.projectId, f.dataUrl])),
    };
    emit();
  },
};

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): StoreSnapshot {
  return snapshot;
}

// Shared 60-second minute clock for relative-time leaf labels only.
let minuteNow = Date.now();
const minuteListeners = new Set<() => void>();
let minuteInterval: ReturnType<typeof setInterval> | null = null;

function subscribeMinuteClock(listener: () => void) {
  minuteListeners.add(listener);
  if (minuteInterval === null && typeof window !== "undefined") {
    minuteInterval = setInterval(() => {
      minuteNow = Date.now();
      for (const l of minuteListeners) l();
    }, 60_000);
  }
  return () => {
    minuteListeners.delete(listener);
    if (minuteListeners.size === 0 && minuteInterval !== null) {
      clearInterval(minuteInterval);
      minuteInterval = null;
    }
  };
}

function getMinuteNow(): number {
  return minuteNow;
}

export function useMinuteNow(): number {
  return useSyncExternalStore(subscribeMinuteClock, getMinuteNow, getMinuteNow);
}

export function useT3InboxStore(): T3InboxStore {
  const rpc = useRpc<typeof t3InboxRpcContract>();
  const connectionState = useRealtimeConnectionState();
  const state = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

  activeRpc = rpc;

  useEffect(() => {
    activeRpc = rpc;
    if (!bootstrapRequested) {
      bootstrapRequested = true;
      runFullRefresh(rpc);
    }
  }, [rpc]);

  useEffect(() => {
    if (connectionState === "connected" && state.loaded) {
      scheduleRealtimeRefresh("full");
    }
  }, [connectionState, state.loaded]);

  useRealtime(T3_INBOX_CHANNEL, (payload) => {
    const reason =
      payload && typeof payload === "object" && "reason" in payload
        ? String((payload as { reason?: unknown }).reason ?? "")
        : "";
    if (LIFECYCLE_ONLY_REASONS.has(reason)) {
      scheduleRealtimeRefresh("lifecycle");
    } else {
      scheduleRealtimeRefresh("full");
    }
  });

  return useMemo(() => ({ ...state, ...stableActions }), [state]);
}
