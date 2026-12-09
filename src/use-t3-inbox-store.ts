import { useCallback, useEffect, useMemo, useState } from "react";
import {
  useRealtime,
  useRealtimeConnectionState,
  useRpc,
} from "@cloudroom-dev/plugin-sdk/app";
import type { t3InboxRpcContract } from "../server";
import {
  T3_INBOX_CHANNEL,
  type HostSummary,
  type ProjectIconColor,
  type ProjectIconConfig,
  type ProjectIconKind,
  type ThreadIssueRecord,
  type ThreadIssueState,
  type ThreadIssueTracker,
  type ThreadLifecycleRecord,
} from "./shared";

export interface T3InboxStore {
  loaded: boolean;
  lifecycleById: ReadonlyMap<string, ThreadLifecycleRecord>;
  projectIconsById: ReadonlyMap<string, ProjectIconConfig>;
  faviconsByProjectId: ReadonlyMap<string, string | null>;
  issuesByThreadId: ReadonlyMap<string, readonly ThreadIssueRecord[]>;
  hostsById: ReadonlyMap<string, HostSummary>;
  nowMs: number;
  settle: (threadId: string) => void;
  unsettle: (threadId: string) => void;
  snooze: (threadId: string, snoozedUntil: number) => void;
  unsnooze: (threadId: string) => void;
  acknowledgeWoke: (threadId: string, acknowledgedAt?: number) => void;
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
  refreshFavicons: () => Promise<void>;
}

export function useT3InboxStore(): T3InboxStore {
  const rpc = useRpc<typeof t3InboxRpcContract>();
  const connectionState = useRealtimeConnectionState();

  const [loaded, setLoaded] = useState(false);
  const [lifecycleRows, setLifecycleRows] = useState<ThreadLifecycleRecord[]>([]);
  const [projectIcons, setProjectIcons] = useState<ProjectIconConfig[]>([]);
  const [threadIssues, setThreadIssues] = useState<ThreadIssueRecord[]>([]);
  const [hosts, setHosts] = useState<HostSummary[]>([]);
  const [favicons, setFavicons] = useState<Array<{ projectId: string; dataUrl: string | null }>>([]);

  // Quantized minute clock + exact snooze-wake timer so snoozed threads wake on the exact second!
  const [nowMs, setNowMs] = useState(() => Date.now());

  const refresh = useCallback(() => {
    void rpc
      .call("bootstrap", null)
      .then((res) => {
        setLifecycleRows(res.lifecycle);
        setProjectIcons(res.projectIcons);
        setThreadIssues(res.threadIssues);
        setHosts(res.hosts);
        setFavicons(res.projectFavicons);
        setLoaded(true);
      })
      .catch(() => {
        // Keep current optimistic state on transient error.
      });
  }, [rpc]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  useEffect(() => {
    if (connectionState === "connected" && loaded) {
      refresh();
    }
  }, [connectionState, loaded, refresh]);

  useRealtime(T3_INBOX_CHANNEL, refresh);

  // Regular minute tick for relative times & snooze countdown labels.
  useEffect(() => {
    const interval = setInterval(() => setNowMs(Date.now()), 30_000);
    return () => clearInterval(interval);
  }, []);

  // Exact wake timer for the soonest snoozed thread (matches T3 Code's useSnoozeWakeClock).
  useEffect(() => {
    let soonest: number | null = null;
    for (const row of lifecycleRows) {
      if (row.snoozedUntil !== null && row.snoozedUntil > nowMs) {
        if (soonest === null || row.snoozedUntil < soonest) {
          soonest = row.snoozedUntil;
        }
      }
    }
    if (soonest === null) return;
    // Cap timeout at 24h so setTimeout never overflows 32-bit signed int for indefinite snoozes.
    const delay = Math.min(Math.max(50, soonest - Date.now() + 100), 24 * 60 * 60 * 1000);
    const timer = setTimeout(() => setNowMs(Date.now()), delay);
    return () => clearTimeout(timer);
  }, [lifecycleRows, nowMs]);

  const lifecycleById = useMemo(
    () => new Map(lifecycleRows.map((row) => [row.threadId, row])),
    [lifecycleRows],
  );

  const projectIconsById = useMemo(
    () => new Map(projectIcons.map((icon) => [icon.projectId, icon])),
    [projectIcons],
  );

  const faviconsByProjectId = useMemo(
    () => new Map(favicons.map((entry) => [entry.projectId, entry.dataUrl])),
    [favicons],
  );

  const hostsById = useMemo(() => new Map(hosts.map((host) => [host.id, host])), [hosts]);

  const issuesByThreadId = useMemo(() => {
    const map = new Map<string, ThreadIssueRecord[]>();
    for (const issue of threadIssues) {
      const list = map.get(issue.threadId);
      if (list) list.push(issue);
      else map.set(issue.threadId, [issue]);
    }
    return map;
  }, [threadIssues]);

  const optimisticUpdateLifecycle = useCallback(
    (threadId: string, updater: (prev: ThreadLifecycleRecord | undefined) => ThreadLifecycleRecord) => {
      setLifecycleRows((prev) => {
        const idx = prev.findIndex((r) => r.threadId === threadId);
        const nextRow = updater(idx === -1 ? undefined : prev[idx]);
        if (idx === -1) return [...prev, nextRow];
        const copy = prev.slice();
        copy[idx] = nextRow;
        return copy;
      });
    },
    [],
  );

  const settle = useCallback(
    (threadId: string) => {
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
      void rpc.call("settle", { threadId }).catch(refresh);
    },
    [optimisticUpdateLifecycle, rpc, refresh],
  );

  const unsettle = useCallback(
    (threadId: string) => {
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
      void rpc.call("unsettle", { threadId }).catch(refresh);
    },
    [optimisticUpdateLifecycle, rpc, refresh],
  );

  const snooze = useCallback(
    (threadId: string, snoozedUntil: number) => {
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
      void rpc.call("snooze", { threadId, snoozedUntil }).catch(refresh);
    },
    [optimisticUpdateLifecycle, rpc, refresh],
  );

  const unsnooze = useCallback(
    (threadId: string) => {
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
      void rpc.call("unsnooze", { threadId }).catch(refresh);
    },
    [optimisticUpdateLifecycle, rpc, refresh],
  );

  const acknowledgeWoke = useCallback(
    (threadId: string, acknowledgedAt?: number) => {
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
      void rpc.call("acknowledgeWoke", { threadId, acknowledgedAt: at }).catch(refresh);
    },
    [optimisticUpdateLifecycle, rpc, refresh],
  );

  const setProjectIcon = useCallback(
    (
      projectId: string,
      next: { kind: ProjectIconKind; value: string; color: ProjectIconColor | null },
    ) => {
      const updated: ProjectIconConfig = {
        projectId,
        kind: next.kind,
        value: next.value,
        color: next.color,
        updatedAt: Date.now(),
      };
      setProjectIcons((prev) => {
        const filtered = prev.filter((item) => item.projectId !== projectId);
        return [...filtered, updated];
      });
      void rpc
        .call("setProjectIcon", {
          projectId,
          kind: next.kind,
          value: next.value,
          color: next.color,
        })
        .catch(refresh);
    },
    [rpc, refresh],
  );

  const clearProjectIcon = useCallback(
    (projectId: string) => {
      setProjectIcons((prev) => prev.filter((item) => item.projectId !== projectId));
      void rpc.call("clearProjectIcon", { projectId }).catch(refresh);
    },
    [rpc, refresh],
  );

  const attachIssue = useCallback(
    async (input: {
      threadId: string;
      issueKey: string;
      title: string;
      url?: string | null;
      state?: ThreadIssueState;
      tracker?: ThreadIssueTracker;
    }) => {
      const created = await rpc.call("attachIssue", {
        threadId: input.threadId,
        issueKey: input.issueKey,
        title: input.title,
        url: input.url ?? null,
        state: input.state ?? "open",
        tracker: input.tracker ?? "github",
      });
      setThreadIssues((prev) => [...prev, created]);
    },
    [rpc],
  );

  const updateIssueState = useCallback(
    (id: string, state: ThreadIssueState) => {
      setThreadIssues((prev) =>
        prev.map((issue) => (issue.id === id ? { ...issue, state } : issue)),
      );
      void rpc.call("updateIssueState", { id, state }).catch(refresh);
    },
    [rpc, refresh],
  );

  const removeIssue = useCallback(
    (id: string) => {
      setThreadIssues((prev) => prev.filter((issue) => issue.id !== id));
      void rpc.call("removeIssue", { id }).catch(refresh);
    },
    [rpc, refresh],
  );

  const refreshFavicons = useCallback(async () => {
    const res = await rpc.call("refreshFavicons", null);
    setFavicons(res.projectFavicons);
  }, [rpc]);

  return {
    loaded,
    lifecycleById,
    projectIconsById,
    faviconsByProjectId,
    issuesByThreadId,
    hostsById,
    nowMs,
    settle,
    unsettle,
    snooze,
    unsnooze,
    acknowledgeWoke,
    setProjectIcon,
    clearProjectIcon,
    attachIssue,
    updateIssueState,
    removeIssue,
    refreshFavicons,
  };
}
