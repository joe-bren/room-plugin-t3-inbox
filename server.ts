// room-plugin-t3-inbox backend entry — SQLite-backed T3 Code inbox state,
// snooze/settle/working lifecycle, PR-merge auto-settle, AI title regeneration,
// custom project icons + auto-detected favicons, attached issues, host metadata,
// and T3-style project creation (new repo, local folder, Git URL / GitHub clone).
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import { promisify } from "node:util";
import { defineRpcContract, type RoomPluginApi } from "@cloudroom-dev/plugin-sdk";
import { z } from "zod";
import {
  classifyHostMachine,
  PROJECT_ICON_COLOR_VALUES,
  T3_INBOX_CHANNEL,
  type HostSummary,
  type ProjectFaviconInfo,
  type ProjectIconConfig,
  type SkillSummary,
  type ThreadIssueRecord,
  type ThreadLifecycleRecord,
} from "./src/shared";

const execFileAsync = promisify(execFile);

const migrations = [
  `CREATE TABLE IF NOT EXISTS thread_lifecycle (
     thread_id            TEXT PRIMARY KEY,
     settled_at           INTEGER,
     snoozed_until        INTEGER,
     snoozed_at           INTEGER,
     woke_acknowledged_at INTEGER,
     working_started_at   INTEGER,
     last_completed_at    INTEGER
   )`,
  `CREATE TABLE IF NOT EXISTS project_icons (
     project_id TEXT PRIMARY KEY,
     kind       TEXT NOT NULL,
     value      TEXT NOT NULL,
     color      TEXT,
     updated_at INTEGER NOT NULL
   )`,
  `CREATE TABLE IF NOT EXISTS thread_issues (
     id         TEXT PRIMARY KEY,
     thread_id  TEXT NOT NULL,
     issue_key  TEXT NOT NULL,
     title      TEXT NOT NULL,
     url        TEXT,
     state      TEXT NOT NULL DEFAULT 'open',
     tracker    TEXT NOT NULL DEFAULT 'github',
     created_at INTEGER NOT NULL
   )`,
  `CREATE INDEX IF NOT EXISTS idx_thread_issues_thread_id ON thread_issues (thread_id)`,
  `ALTER TABLE thread_lifecycle ADD COLUMN auto_settle_disabled INTEGER NOT NULL DEFAULT 0`,
];

const colorSchema = z.enum(PROJECT_ICON_COLOR_VALUES);
const iconKindSchema = z.enum(["auto", "emoji", "icon", "monogram", "image"]);
const issueStateSchema = z.enum(["open", "in_progress", "done", "closed"]);
const issueTrackerSchema = z.enum(["github", "linear", "jira", "custom"]);

const lifecycleRowSchema = z.object({
  threadId: z.string(),
  settledAt: z.number().nullable(),
  snoozedUntil: z.number().nullable(),
  snoozedAt: z.number().nullable(),
  wokeAcknowledgedAt: z.number().nullable(),
  workingStartedAt: z.number().nullable(),
  lastCompletedAt: z.number().nullable(),
  autoSettleDisabled: z.boolean(),
});

const projectIconSchema = z.object({
  projectId: z.string(),
  kind: iconKindSchema,
  value: z.string(),
  color: colorSchema.nullable(),
  updatedAt: z.number(),
});

const threadIssueSchema = z.object({
  id: z.string(),
  threadId: z.string(),
  issueKey: z.string(),
  title: z.string(),
  url: z.string().nullable(),
  state: issueStateSchema,
  tracker: issueTrackerSchema,
  source: z.enum(["manual", "detected"]),
  createdAt: z.number(),
});

const hostSummarySchema = z.object({
  id: z.string(),
  name: z.string(),
  kind: z.enum(["laptop", "desktop", "cloud", "server", "linux"]),
  isCloud: z.boolean(),
  isLocal: z.boolean(),
  status: z.enum(["connected", "disconnected"]),
  platform: z.string().nullable(),
});

const projectFaviconSchema = z.object({
  projectId: z.string(),
  dataUrl: z.string().nullable(),
});

const githubRepoSchema = z.object({
  nameWithOwner: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  url: z.string(),
  sshUrl: z.string().nullable(),
  isPrivate: z.boolean(),
  updatedAt: z.string().nullable(),
});

const skillSummarySchema = z.object({
  name: z.string(),
  description: z.string(),
  origin: z.enum(["project", "user", "cloudroom"]),
});

const threadIdInput = z.object({ threadId: z.string().trim().min(1) }).strict();

export const t3InboxRpcContract = defineRpcContract({
  bootstrap: {
    input: z.null(),
    output: z.object({
      lifecycle: z.array(lifecycleRowSchema),
      projectIcons: z.array(projectIconSchema),
      threadIssues: z.array(threadIssueSchema),
      hosts: z.array(hostSummarySchema),
      projectFavicons: z.array(projectFaviconSchema),
      defaultProjectsRoot: z.string(),
    }),
  },
  lifecycle: {
    input: z.null(),
    output: z.object({
      lifecycle: z.array(lifecycleRowSchema),
    }),
  },
  listSkills: {
    input: z
      .object({
        projectId: z.string().nullable().optional(),
      })
      .strict(),
    output: z.object({
      skills: z.array(skillSummarySchema),
    }),
  },
  settle: {
    input: threadIdInput,
    output: z.object({ ok: z.boolean() }),
  },
  settleOnPrMerge: {
    input: threadIdInput,
    output: z.object({ settled: z.boolean() }),
  },
  settleOlder: {
    input: z.object({ hours: z.number().positive() }).strict(),
    output: z.object({ settledCount: z.number().int().nonnegative() }),
  },
  unsettle: {
    input: threadIdInput,
    output: z.object({ ok: z.boolean() }),
  },
  setAutoSettleDisabled: {
    input: z
      .object({
        threadId: z.string().trim().min(1),
        disabled: z.boolean(),
      })
      .strict(),
    output: z.object({ ok: z.boolean() }),
  },
  snooze: {
    input: z
      .object({
        threadId: z.string().trim().min(1),
        snoozedUntil: z.number().int().positive(),
      })
      .strict(),
    output: z.object({ ok: z.boolean() }),
  },
  unsnooze: {
    input: threadIdInput,
    output: z.object({ ok: z.boolean() }),
  },
  acknowledgeWoke: {
    input: z
      .object({
        threadId: z.string().trim().min(1),
        acknowledgedAt: z.number().int().positive().optional(),
      })
      .strict(),
    output: z.object({ ok: z.boolean() }),
  },
  regenerateTitle: {
    input: threadIdInput,
    output: z.object({ title: z.string() }),
  },
  setProjectIcon: {
    input: z
      .object({
        projectId: z.string().trim().min(1),
        kind: iconKindSchema,
        value: z.string().max(300_000),
        color: colorSchema.nullable(),
      })
      .strict(),
    output: z.object({ ok: z.boolean() }),
  },
  clearProjectIcon: {
    input: z.object({ projectId: z.string().trim().min(1) }).strict(),
    output: z.object({ ok: z.boolean() }),
  },
  attachIssue: {
    input: z
      .object({
        threadId: z.string().trim().min(1),
        issueKey: z.string().trim().min(1).max(40),
        title: z.string().trim().min(1).max(200),
        url: z.string().trim().max(500).nullable().optional(),
        state: issueStateSchema.optional(),
        tracker: issueTrackerSchema.optional(),
      })
      .strict(),
    output: threadIssueSchema,
  },
  updateIssueState: {
    input: z
      .object({
        id: z.string().trim().min(1),
        state: issueStateSchema,
      })
      .strict(),
    output: z.object({ ok: z.boolean() }),
  },
  removeIssue: {
    input: z.object({ id: z.string().trim().min(1) }).strict(),
    output: z.object({ ok: z.boolean() }),
  },
  refreshFavicons: {
    input: z.null(),
    output: z.object({ projectFavicons: z.array(projectFaviconSchema) }),
  },
  listGithubRepos: {
    input: z.object({ query: z.string().max(120).optional() }).strict(),
    output: z.object({
      available: z.boolean(),
      repos: z.array(githubRepoSchema),
      error: z.string().nullable(),
    }),
  },
  createNewProject: {
    input: z
      .object({
        hostId: z.string().trim().min(1),
        name: z.string().trim().min(1).max(120),
        parentDir: z.string().trim().min(1).max(500),
        initGit: z.boolean().default(true),
        createGithubRepo: z.boolean().default(false),
        githubVisibility: z.enum(["private", "public"]).default("private"),
      })
      .strict(),
    output: z.object({
      projectId: z.string(),
      name: z.string(),
      path: z.string(),
    }),
  },
  cloneProject: {
    input: z
      .object({
        hostId: z.string().trim().min(1),
        repoUrl: z.string().trim().min(1).max(500),
        destinationPath: z.string().trim().min(1).max(500),
        projectName: z.string().trim().max(120).optional(),
      })
      .strict(),
    output: z.object({
      projectId: z.string(),
      name: z.string(),
      path: z.string(),
    }),
  },
});

interface LifecycleDbRow {
  thread_id: string;
  settled_at: number | null;
  snoozed_until: number | null;
  snoozed_at: number | null;
  woke_acknowledged_at: number | null;
  working_started_at: number | null;
  last_completed_at: number | null;
  auto_settle_disabled: number;
}

interface ProjectIconDbRow {
  project_id: string;
  kind: string;
  value: string;
  color: string | null;
  updated_at: number;
}

interface ThreadIssueDbRow {
  id: string;
  thread_id: string;
  issue_key: string;
  title: string;
  url: string | null;
  state: string;
  tracker: string;
  created_at: number;
}

const FAVICON_CANDIDATE_PATHS = [
  "app/icon.svg",
  "app/icon.png",
  "app/favicon.ico",
  "src/app/icon.svg",
  "src/app/icon.png",
  "src/app/favicon.ico",
  "public/favicon.svg",
  "public/favicon.png",
  "public/icon.svg",
  "public/icon.png",
  "public/favicon.ico",
  "favicon.svg",
  "favicon.png",
  "favicon.ico",
  "assets/icon.svg",
  "assets/icon.png",
  "apps/web/app/icon.svg",
  "apps/web/public/favicon.svg",
  "apps/web/public/favicon.png",
  "apps/web/public/favicon.ico",
];

const MAX_FAVICON_BYTES = 64 * 1024;
const FAVICON_CACHE_TTL_MS = 10 * 60 * 1000;

function mimeTypeForPath(relPath: string): string | null {
  const lower = relPath.toLowerCase();
  if (lower.endsWith(".svg")) return "image/svg+xml";
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".ico")) return "image/x-icon";
  if (lower.endsWith(".webp")) return "image/webp";
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  return null;
}

function isSafeSvg(raw: string): boolean {
  const lower = raw.toLowerCase();
  if (!lower.includes("<svg")) return false;
  if (lower.includes("<script") || lower.includes("javascript:") || /\bon[a-z]+\s*=/i.test(raw)) {
    return false;
  }
  return true;
}

function resolveDefaultProjectsRoot(configured: string | undefined): string {
  const trimmed = configured?.trim();
  if (trimmed) {
    return trimmed.startsWith("~/") ? join(homedir(), trimmed.slice(2)) : trimmed;
  }
  const candidates = ["Repositories", "Repos", "Projects", "Developer", "code", "src"];
  for (const name of candidates) {
    const candidate = join(homedir(), name);
    if (existsSync(candidate)) return candidate;
  }
  return join(homedir(), "Repositories");
}

function normalizeGitCloneUrl(raw: string): string {
  const trimmed = raw.trim();
  // Shorthand `owner/repo` → GitHub HTTPS URL.
  if (/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u.test(trimmed)) {
    return `https://github.com/${trimmed}.git`;
  }
  return trimmed;
}

function deriveRepoNameFromUrl(rawUrl: string): string {
  const cleaned = rawUrl.trim().replace(/\/+$/u, "").replace(/\.git$/iu, "");
  const lastSegment = cleaned.split(/[/:]/u).filter(Boolean).pop();
  return lastSegment || "project";
}

function sanitizeFolderName(name: string): string {
  return name
    .trim()
    .replace(/[\\/]+/gu, "-")
    .replace(/^\.+/u, "")
    .trim();
}

function extractTimelineExcerpt(timeline: unknown): string {
  if (!timeline || typeof timeline !== "object") return "";
  const items =
    "items" in timeline && Array.isArray((timeline as { items?: unknown[] }).items)
      ? (timeline as { items: unknown[] }).items
      : Array.isArray(timeline)
        ? timeline
        : [];
  const snippets: string[] = [];
  for (const item of items) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const kind = typeof rec.kind === "string" ? rec.kind : typeof rec.type === "string" ? rec.type : "";
    const role = typeof rec.role === "string" ? rec.role : kind;
    const text =
      typeof rec.text === "string"
        ? rec.text
        : typeof rec.content === "string"
          ? rec.content
          : Array.isArray(rec.content)
            ? rec.content
                .map((part) =>
                  part && typeof part === "object" && typeof (part as { text?: unknown }).text === "string"
                    ? (part as { text: string }).text
                    : "",
                )
                .filter(Boolean)
                .join(" ")
            : "";
    if (!text.trim()) continue;
    if (role.includes("user") || role.includes("assistant") || kind.includes("message")) {
      snippets.push(`${role || "msg"}: ${text.trim().slice(0, 400)}`);
    }
    if (snippets.length >= 6) break;
  }
  return snippets.join("\n").slice(0, 2200);
}

export default async function plugin(room: RoomPluginApi) {
  const db = room.storage.database();
  room.storage.migrate(db, migrations);

  const settings = room.settings.define({
    workingShelfEnabled: {
      type: "boolean",
      label: "Collapsible Working section",
      default: true,
    },
    showHostName: {
      type: "boolean",
      label: "Show computer name beside Local / Cloud",
      default: true,
    },
    showBranchInSubtitle: {
      type: "boolean",
      label: "Show git branch on card bottom line",
      default: false,
    },
    autoAdvanceOnPark: {
      type: "boolean",
      label: "Open next inbox thread when settling or snoozing",
      default: true,
    },
    autoSettleHours: {
      type: "number",
      label: "Auto-settle inactive threads after hours (0 = off)",
      experimental_schema: z.number().min(0).max(8760),
      default: 72,
    },
    autoSettleOnPrMerge: {
      type: "boolean",
      label: "Auto-settle threads when their PR is merged",
      default: true,
    },
    defaultProjectsRoot: {
      type: "string",
      label: "Default folder for new & cloned projects",
      default: "",
    },
    replaceDefaultNewThread: {
      type: "boolean",
      label: "Replace New thread button & Cmd+N with T3 New Thread",
      default: true,
    },
  });

  const publish = (reason: string, threadId?: string) => {
    room.realtime.publish(T3_INBOX_CHANNEL, {
      reason,
      threadId: threadId ?? null,
      at: Date.now(),
    });
  };

  const readLifecycleRow = (threadId: string): ThreadLifecycleRecord | null => {
    const row = db
      .prepare(
        `SELECT thread_id, settled_at, snoozed_until, snoozed_at,
                woke_acknowledged_at, working_started_at, last_completed_at,
                auto_settle_disabled
           FROM thread_lifecycle
          WHERE thread_id = ?`,
      )
      .get(threadId) as LifecycleDbRow | undefined;
    if (!row) return null;
    return {
      threadId: row.thread_id,
      settledAt: row.settled_at,
      snoozedUntil: row.snoozed_until,
      snoozedAt: row.snoozed_at,
      wokeAcknowledgedAt: row.woke_acknowledged_at,
      workingStartedAt: row.working_started_at,
      lastCompletedAt: row.last_completed_at,
      autoSettleDisabled: row.auto_settle_disabled === 1,
    };
  };

  const readAllLifecycle = (): ThreadLifecycleRecord[] =>
    (
      db
        .prepare(
          `SELECT thread_id, settled_at, snoozed_until, snoozed_at,
                  woke_acknowledged_at, working_started_at, last_completed_at,
                  auto_settle_disabled
             FROM thread_lifecycle`,
        )
        .all() as LifecycleDbRow[]
    ).map((row) => ({
      threadId: row.thread_id,
      settledAt: row.settled_at,
      snoozedUntil: row.snoozed_until,
      snoozedAt: row.snoozed_at,
      wokeAcknowledgedAt: row.woke_acknowledged_at,
      workingStartedAt: row.working_started_at,
      lastCompletedAt: row.last_completed_at,
      autoSettleDisabled: row.auto_settle_disabled === 1,
    }));

  const upsertLifecycle = (
    threadId: string,
    patch: Partial<Omit<ThreadLifecycleRecord, "threadId">>,
    reason: string,
  ): void => {
    const existing = readLifecycleRow(threadId) ?? {
      threadId,
      settledAt: null,
      snoozedUntil: null,
      snoozedAt: null,
      wokeAcknowledgedAt: null,
      workingStartedAt: null,
      lastCompletedAt: null,
      autoSettleDisabled: false,
    };
    const next: ThreadLifecycleRecord = {
      threadId,
      settledAt: patch.settledAt !== undefined ? patch.settledAt : existing.settledAt,
      snoozedUntil: patch.snoozedUntil !== undefined ? patch.snoozedUntil : existing.snoozedUntil,
      snoozedAt: patch.snoozedAt !== undefined ? patch.snoozedAt : existing.snoozedAt,
      wokeAcknowledgedAt:
        patch.wokeAcknowledgedAt !== undefined
          ? patch.wokeAcknowledgedAt
          : existing.wokeAcknowledgedAt,
      workingStartedAt:
        patch.workingStartedAt !== undefined ? patch.workingStartedAt : existing.workingStartedAt,
      lastCompletedAt:
        patch.lastCompletedAt !== undefined ? patch.lastCompletedAt : existing.lastCompletedAt,
      autoSettleDisabled:
        patch.autoSettleDisabled !== undefined
          ? patch.autoSettleDisabled
          : existing.autoSettleDisabled,
    };

    db.prepare(
      `INSERT INTO thread_lifecycle
         (thread_id, settled_at, snoozed_until, snoozed_at,
          woke_acknowledged_at, working_started_at, last_completed_at,
          auto_settle_disabled)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(thread_id) DO UPDATE SET
         settled_at = excluded.settled_at,
         snoozed_until = excluded.snoozed_until,
         snoozed_at = excluded.snoozed_at,
         woke_acknowledged_at = excluded.woke_acknowledged_at,
         working_started_at = excluded.working_started_at,
         last_completed_at = excluded.last_completed_at,
         auto_settle_disabled = excluded.auto_settle_disabled`,
    ).run(
      next.threadId,
      next.settledAt,
      next.snoozedUntil,
      next.snoozedAt,
      next.wokeAcknowledgedAt,
      next.workingStartedAt,
      next.lastCompletedAt,
      next.autoSettleDisabled ? 1 : 0,
    );
    publish(reason, threadId);
  };

  const settleOlderThan = async (hours: number): Promise<number> => {
    const now = Date.now();
    const cutoff = now - Math.round(hours * 60 * 60 * 1000);
    const allOpen: Array<{
      id: string;
      status: string;
      pinnedAt: number | null;
      archivedAt: number | null;
      hasPendingInteraction: boolean;
      createdAt: number;
      latestAttentionAt: number;
    }> = [];
    const pageSize = 200;
    let offset = 0;
    while (true) {
      const batch = await room.sdk.threads.list({
        archived: false,
        limit: pageSize,
        offset,
      });
      allOpen.push(...batch);
      if (batch.length < pageSize) break;
      offset += pageSize;
    }

    const existingById = new Map(readAllLifecycle().map((r) => [r.threadId, r]));
    const stmt = db.prepare(
      `INSERT INTO thread_lifecycle
         (thread_id, settled_at, snoozed_until, snoozed_at,
          woke_acknowledged_at, working_started_at, last_completed_at,
          auto_settle_disabled)
       VALUES (?, ?, NULL, NULL, NULL, NULL, ?, 0)
       ON CONFLICT(thread_id) DO UPDATE SET
         settled_at = excluded.settled_at,
         snoozed_until = NULL,
         snoozed_at = NULL,
         woke_acknowledged_at = NULL,
         auto_settle_disabled = 0`,
    );

    let count = 0;
    const tx = db.transaction(() => {
      for (const thread of allOpen) {
        if (thread.archivedAt !== null || thread.pinnedAt !== null || thread.hasPendingInteraction) {
          continue;
        }
        if (thread.status === "active" || thread.status === "starting" || thread.status === "stopping") {
          continue;
        }
        const existing = existingById.get(thread.id);
        if (existing?.snoozedUntil !== null && existing !== undefined && existing.snoozedUntil > now) {
          continue;
        }
        if (existing?.settledAt !== null && existing !== undefined) {
          continue;
        }
        const lastMeaningfulAt = Math.max(
          thread.createdAt,
          thread.latestAttentionAt,
          existing?.lastCompletedAt ?? 0,
        );
        if (lastMeaningfulAt < cutoff) {
          stmt.run(thread.id, lastMeaningfulAt, existing?.lastCompletedAt ?? null);
          count += 1;
        }
      }
    });
    tx();
    if (count > 0) {
      publish("settle-older");
    }
    return count;
  };

  const readAllProjectIcons = (): ProjectIconConfig[] =>
    (
      db
        .prepare(`SELECT project_id, kind, value, color, updated_at FROM project_icons`)
        .all() as ProjectIconDbRow[]
    ).map((row) => ({
      projectId: row.project_id,
      kind: iconKindSchema.catch("auto").parse(row.kind),
      value: row.value,
      color: row.color ? colorSchema.catch("blue").parse(row.color) : null,
      updatedAt: row.updated_at,
    }));

  const readAllIssues = (): ThreadIssueRecord[] =>
    (
      db
        .prepare(
          `SELECT id, thread_id, issue_key, title, url, state, tracker, created_at
             FROM thread_issues
            ORDER BY created_at ASC`,
        )
        .all() as ThreadIssueDbRow[]
    ).map((row) => ({
      id: row.id,
      threadId: row.thread_id,
      issueKey: row.issue_key,
      title: row.title,
      url: row.url,
      state: issueStateSchema.catch("open").parse(row.state),
      tracker: issueTrackerSchema.catch("github").parse(row.tracker),
      source: "manual",
      createdAt: row.created_at,
    }));

  let cachedHosts: HostSummary[] = [];
  let hostsFetchedAt = 0;
  let hostsFetchInFlight: Promise<HostSummary[]> | null = null;
  const HOSTS_CACHE_TTL_MS = 30_000;

  const readHosts = async (force = false): Promise<HostSummary[]> => {
    const now = Date.now();
    if (!force && cachedHosts.length > 0 && now - hostsFetchedAt < HOSTS_CACHE_TTL_MS) {
      return cachedHosts;
    }
    if (hostsFetchInFlight) return hostsFetchInFlight;
    const run = (async () => {
      try {
        const hosts = await room.sdk.hosts.list();
        const mapped = hosts.map((host) => {
          const classified = classifyHostMachine({
            id: host.id,
            name: host.name,
            type: host.type,
            machineProviderId: host.machineProviderId,
            platform: host.platform ?? null,
          });
          return {
            id: host.id,
            name: host.name,
            kind: classified.kind,
            isCloud: classified.isCloud,
            isLocal: classified.isLocal,
            status: host.status,
            platform: host.platform ?? null,
          };
        });
        cachedHosts = mapped;
        hostsFetchedAt = Date.now();
        return mapped;
      } catch (err) {
        room.log.warn(`Could not list hosts: ${err instanceof Error ? err.message : String(err)}`);
        return cachedHosts;
      } finally {
        hostsFetchInFlight = null;
      }
    })();
    hostsFetchInFlight = run;
    return run;
  };

  const faviconCache = new Map<string, { dataUrl: string | null; checkedAt: number }>();
  let faviconScanInFlight: Promise<ProjectFaviconInfo[]> | null = null;

  const probeLocalFaviconFast = (rootPath: string): string | null | undefined => {
    const cleanRoot = rootPath.replace(/\/+$/u, "");
    if (!existsSync(cleanRoot)) return undefined;
    for (const rel of FAVICON_CANDIDATE_PATHS) {
      const mime = mimeTypeForPath(rel);
      if (!mime) continue;
      const fullPath = `${cleanRoot}/${rel}`;
      if (!existsSync(fullPath)) continue;
      try {
        const st = statSync(fullPath);
        if (!st.isFile() || st.size <= 0 || st.size > MAX_FAVICON_BYTES) continue;
        const buf = readFileSync(fullPath);
        if (mime === "image/svg+xml" && !isSafeSvg(buf.toString("utf8"))) continue;
        return `data:${mime};base64,${buf.toString("base64")}`;
      } catch {
        // Try next candidate.
      }
    }
    return null;
  };

  const probeProjectFavicon = async (
    hostId: string,
    rootPath: string,
  ): Promise<string | null> => {
    // Fast path: direct local filesystem stat/read (<0.1ms vs 20 sequential RPCs!).
    const localResult = probeLocalFaviconFast(rootPath);
    if (localResult !== undefined) {
      return localResult;
    }
    // Fallback for remote hosts: check top 6 most common paths only.
    for (const rel of FAVICON_CANDIDATE_PATHS.slice(0, 6)) {
      const mime = mimeTypeForPath(rel);
      if (!mime) continue;
      const fullPath = `${rootPath.replace(/\/+$/u, "")}/${rel}`;
      try {
        const file = await room.sdk.files.read({ hostId, path: fullPath });
        if (!file || file.sizeBytes <= 0 || file.sizeBytes > MAX_FAVICON_BYTES) continue;
        if (file.contentEncoding === "base64") {
          if (mime === "image/svg+xml") {
            const decoded = Buffer.from(file.content, "base64").toString("utf8");
            if (!isSafeSvg(decoded)) continue;
          }
          return `data:${mime};base64,${file.content}`;
        }
        if (mime === "image/svg+xml") {
          if (!isSafeSvg(file.content)) continue;
          const b64 = Buffer.from(file.content, "utf8").toString("base64");
          return `data:${mime};base64,${b64}`;
        }
      } catch {
        // Try next candidate.
      }
    }
    return null;
  };

  const getCachedFavicons = (): ProjectFaviconInfo[] =>
    Array.from(faviconCache.entries()).map(([projectId, entry]) => ({
      projectId,
      dataUrl: entry.dataUrl,
    }));

  const scanProjectFavicons = async (force = false): Promise<ProjectFaviconInfo[]> => {
    if (faviconScanInFlight && !force) return faviconScanInFlight;
    const run = (async () => {
      try {
        const projects = await room.sdk.projects.list({ includePersonal: false });
        const now = Date.now();
        const results: ProjectFaviconInfo[] = [];
        let changed = false;

        await Promise.all(
          projects.map(async (project) => {
            const cached = faviconCache.get(project.id);
            if (!force && cached && now - cached.checkedAt < FAVICON_CACHE_TTL_MS) {
              results.push({ projectId: project.id, dataUrl: cached.dataUrl });
              return;
            }
            const defaultSource =
              project.sources.find((s) => s.type === "local_path" && s.isDefault) ??
              project.sources.find((s) => s.type === "local_path");
            if (!defaultSource || defaultSource.type !== "local_path") {
              if (!cached || cached.dataUrl !== null) changed = true;
              faviconCache.set(project.id, { dataUrl: null, checkedAt: now });
              results.push({ projectId: project.id, dataUrl: null });
              return;
            }
            const dataUrl = await probeProjectFavicon(defaultSource.hostId, defaultSource.path);
            if (!cached || cached.dataUrl !== dataUrl) changed = true;
            faviconCache.set(project.id, { dataUrl, checkedAt: now });
            results.push({ projectId: project.id, dataUrl });
          }),
        );
        if (changed) publish("metadata");
        return results;
      } catch (err) {
        room.log.warn(
          `Favicon scan skipped: ${err instanceof Error ? err.message : String(err)}`,
        );
        return getCachedFavicons();
      }
    })();

    faviconScanInFlight = run;
    try {
      return await run;
    } finally {
      if (faviconScanInFlight === run) faviconScanInFlight = null;
    }
  };

  // Warm hosts & favicons in background on plugin startup so first bootstrap is <2ms.
  let metadataRefreshInFlight = false;
  const triggerBackgroundMetadataRefresh = () => {
    if (metadataRefreshInFlight) return;
    metadataRefreshInFlight = true;
    const prevHostSig = JSON.stringify(cachedHosts);
    void Promise.all([readHosts(false), scanProjectFavicons(false)])
      .then(([nextHosts]) => {
        if (JSON.stringify(nextHosts) !== prevHostSig) {
          publish("metadata");
        }
      })
      .finally(() => {
        metadataRefreshInFlight = false;
      });
  };
  triggerBackgroundMetadataRefresh();

  // Cached skills catalog for `$` skills-only popup in composer.
  const skillsCache = new Map<string, { skills: SkillSummary[]; fetchedAt: number }>();
  const SKILLS_CACHE_TTL_MS = 60_000;

  const parseSkillFrontmatter = (
    filePath: string,
    fallbackName: string,
    origin: SkillSummary["origin"],
  ): SkillSummary | null => {
    try {
      const raw = readFileSync(filePath, "utf8").slice(0, 2400);
      const fmMatch = raw.match(/^---\s*\r?\n([\s\S]*?)\r?\n---/);
      let name = fallbackName;
      let description = "";
      if (fmMatch && fmMatch[1]) {
        const body = fmMatch[1];
        const nameMatch = body.match(/^name:\s*(.+)$/m);
        if (nameMatch?.[1]) {
          name = nameMatch[1].trim().replace(/^["']|["']$/g, "");
        }
        const descMatch = body.match(/^description:\s*(.+)$/m);
        if (descMatch?.[1]) {
          description = descMatch[1].trim().replace(/^["']|["']$/g, "");
        }
      }
      if (!name) return null;
      return { name, description, origin };
    } catch {
      return null;
    }
  };

  const scanSkillsDir = (
    dirPath: string,
    origin: SkillSummary["origin"],
    into: Map<string, SkillSummary>,
  ) => {
    if (!existsSync(dirPath)) return;
    try {
      for (const entry of readdirSync(dirPath, { withFileTypes: true })) {
        if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
        if (entry.name.startsWith(".")) continue;
        const skillMd = join(dirPath, entry.name, "SKILL.md");
        if (!existsSync(skillMd)) continue;
        const parsed = parseSkillFrontmatter(skillMd, entry.name, origin);
        if (parsed && !into.has(parsed.name)) {
          into.set(parsed.name, parsed);
        }
      }
    } catch {
      // Ignore unreadable directories.
    }
  };

  const findLatestGlobalSkillsDir = (): string | null => {
    const root = join(homedir(), ".gui-cloudroom", "runtime", "global-skills");
    if (!existsSync(root)) return null;
    try {
      let bestDir: string | null = null;
      let bestMtime = 0;
      for (const entry of readdirSync(root, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const candidate = join(root, entry.name, "skills");
        if (!existsSync(candidate)) continue;
        const mtime = statSync(candidate).mtimeMs;
        if (mtime > bestMtime) {
          bestMtime = mtime;
          bestDir = candidate;
        }
      }
      return bestDir;
    } catch {
      return null;
    }
  };

  const listInstalledSkills = async (projectId: string | null): Promise<SkillSummary[]> => {
    const cacheKey = projectId ?? "__global__";
    const cached = skillsCache.get(cacheKey);
    const now = Date.now();
    if (cached && now - cached.fetchedAt < SKILLS_CACHE_TTL_MS) {
      return cached.skills;
    }

    const found = new Map<string, SkillSummary>();

    // 1. Project-local skills (highest priority)
    if (projectId) {
      try {
        const projects = await room.sdk.projects.list({ includePersonal: false });
        const project = projects.find((p) => p.id === projectId);
        const localSource = project?.sources.find((s) => s.type === "local_path");
        if (localSource && localSource.type === "local_path" && existsSync(localSource.path)) {
          scanSkillsDir(join(localSource.path, ".agents", "skills"), "project", found);
          scanSkillsDir(join(localSource.path, ".claude", "skills"), "project", found);
          scanSkillsDir(join(localSource.path, ".codex", "skills"), "project", found);
        }
      } catch {
        // Ignore project lookup errors.
      }
    }

    // 2. User skills (~/.agents/skills, ~/.claude/skills, ~/.codex/skills)
    const home = homedir();
    scanSkillsDir(join(home, ".agents", "skills"), "user", found);
    scanSkillsDir(join(home, ".claude", "skills"), "user", found);
    scanSkillsDir(join(home, ".codex", "skills"), "user", found);

    // 3. Cloudroom global skills
    const globalDir = findLatestGlobalSkillsDir();
    if (globalDir) {
      scanSkillsDir(globalDir, "cloudroom", found);
    }

    const skills = Array.from(found.values()).sort((a, b) => a.name.localeCompare(b.name));
    skillsCache.set(cacheKey, { skills, fetchedAt: now });
    return skills;
  };

  room.rpc.register(t3InboxRpcContract, {
    async bootstrap() {
      const currentSettings = await settings.get();
      // Return cached hosts & favicons immediately (<2ms) and refresh stale metadata in background.
      if (
        cachedHosts.length === 0 ||
        Date.now() - hostsFetchedAt >= HOSTS_CACHE_TTL_MS ||
        faviconCache.size === 0
      ) {
        triggerBackgroundMetadataRefresh();
      }
      return {
        lifecycle: readAllLifecycle(),
        projectIcons: readAllProjectIcons(),
        threadIssues: readAllIssues(),
        hosts: cachedHosts,
        projectFavicons: getCachedFavicons(),
        defaultProjectsRoot: resolveDefaultProjectsRoot(currentSettings.defaultProjectsRoot),
      };
    },

    async lifecycle() {
      return { lifecycle: readAllLifecycle() };
    },

    async listSkills({ projectId }) {
      const skills = await listInstalledSkills(projectId ?? null);
      return { skills };
    },

    async settle({ threadId }) {
      upsertLifecycle(
        threadId,
        {
          settledAt: Date.now(),
          snoozedUntil: null,
          snoozedAt: null,
          wokeAcknowledgedAt: null,
          autoSettleDisabled: false,
        },
        "settle",
      );
      return { ok: true };
    },

    async settleOnPrMerge({ threadId }) {
      const existing = readLifecycleRow(threadId);
      if (existing?.autoSettleDisabled || existing?.settledAt !== null) {
        return { settled: false };
      }
      upsertLifecycle(
        threadId,
        {
          settledAt: Date.now(),
          snoozedUntil: null,
          snoozedAt: null,
          wokeAcknowledgedAt: null,
          autoSettleDisabled: false,
        },
        "pr-merged-settle",
      );
      return { settled: true };
    },

    async settleOlder({ hours }) {
      const settledCount = await settleOlderThan(hours);
      return { settledCount };
    },

    async unsettle({ threadId }) {
      upsertLifecycle(
        threadId,
        {
          settledAt: null,
          autoSettleDisabled: true,
        },
        "unsettle",
      );
      return { ok: true };
    },

    async setAutoSettleDisabled({ threadId, disabled }) {
      upsertLifecycle(
        threadId,
        {
          autoSettleDisabled: disabled,
          ...(disabled ? { settledAt: null } : {}),
        },
        "auto-settle-pref",
      );
      return { ok: true };
    },

    async snooze({ threadId, snoozedUntil }) {
      upsertLifecycle(
        threadId,
        {
          settledAt: null,
          snoozedUntil,
          snoozedAt: Date.now(),
          wokeAcknowledgedAt: null,
        },
        "snooze",
      );
      return { ok: true };
    },

    async unsnooze({ threadId }) {
      upsertLifecycle(
        threadId,
        {
          snoozedUntil: null,
          snoozedAt: null,
          wokeAcknowledgedAt: null,
        },
        "unsnooze",
      );
      return { ok: true };
    },

    async acknowledgeWoke({ threadId, acknowledgedAt }) {
      upsertLifecycle(
        threadId,
        {
          wokeAcknowledgedAt: acknowledgedAt ?? Date.now(),
        },
        "acknowledge-woke",
      );
      return { ok: true };
    },

    async regenerateTitle({ threadId }) {
      const [thread, timeline] = await Promise.all([
        room.sdk.threads.get({ threadId }),
        room.sdk.threads.timeline({ threadId }).catch(() => null),
      ]);
      const excerpt = extractTimelineExcerpt(timeline);
      const fallbackContext = thread.title ?? thread.titleFallback ?? "Coding task";

      let generatedTitle = "";
      try {
        const result = await room.experimental_aiServices.complete({
          prompt: [
            "Write a short, clear, specific sidebar title (3 to 7 words, sentence case, no trailing period, no quotes) for this coding conversation.",
            `Current title: ${fallbackContext}`,
            excerpt ? `Conversation excerpt:\n${excerpt}` : "",
          ]
            .filter(Boolean)
            .join("\n\n"),
          outputSchema: {
            type: "object",
            properties: {
              title: {
                type: "string",
                description: "Concise 3 to 7 word title in sentence case without quotes.",
              },
            },
            required: ["title"],
            additionalProperties: false,
          },
          timeoutMs: 25_000,
        });
        if (typeof result.title === "string") {
          generatedTitle = result.title
            .trim()
            .replace(/^["'`]+|["'`]+$/gu, "")
            .replace(/\.+$/u, "")
            .slice(0, 90);
        }
      } catch (err) {
        room.log.warn(
          `AI title generation failed for ${threadId}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }

      if (!generatedTitle) {
        // Fallback: derive clean title from first user message or fallback.
        const firstLine = (excerpt.split("\n")[0] ?? fallbackContext)
          .replace(/^(user|assistant|msg):\s*/iu, "")
          .trim()
          .slice(0, 64);
        generatedTitle = firstLine || "Untitled thread";
      }

      await room.sdk.threads.update({ threadId, title: generatedTitle });
      publish("title-regenerated", threadId);
      return { title: generatedTitle };
    },

    async setProjectIcon({ projectId, kind, value, color }) {
      if (kind === "image") {
        if (!/^data:image\/(png|jpeg|jpg|webp|gif|svg\+xml);base64,/i.test(value)) {
          throw new Error("Project image icon must be a valid image data URL.");
        }
      } else if (value.length > 64) {
        throw new Error("Project icon value is too long.");
      }
      const now = Date.now();
      db.prepare(
        `INSERT INTO project_icons (project_id, kind, value, color, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(project_id) DO UPDATE SET
           kind = excluded.kind,
           value = excluded.value,
           color = excluded.color,
           updated_at = excluded.updated_at`,
      ).run(projectId, kind, value, color, now);
      publish("project-icon");
      return { ok: true };
    },

    async clearProjectIcon({ projectId }) {
      db.prepare(`DELETE FROM project_icons WHERE project_id = ?`).run(projectId);
      publish("project-icon");
      return { ok: true };
    },

    async attachIssue({ threadId, issueKey, title, url, state, tracker }) {
      const record: ThreadIssueRecord = {
        id: randomUUID().slice(0, 12),
        threadId,
        issueKey: issueKey.trim(),
        title: title.trim(),
        url: url?.trim() ? url.trim() : null,
        state: state ?? "open",
        tracker: tracker ?? (issueKey.startsWith("#") ? "github" : "linear"),
        source: "manual",
        createdAt: Date.now(),
      };
      db.prepare(
        `INSERT INTO thread_issues (id, thread_id, issue_key, title, url, state, tracker, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        record.id,
        record.threadId,
        record.issueKey,
        record.title,
        record.url,
        record.state,
        record.tracker,
        record.createdAt,
      );
      publish("issue", threadId);
      return record;
    },

    async updateIssueState({ id, state }) {
      db.prepare(`UPDATE thread_issues SET state = ? WHERE id = ?`).run(state, id);
      publish("issue");
      return { ok: true };
    },

    async removeIssue({ id }) {
      db.prepare(`DELETE FROM thread_issues WHERE id = ?`).run(id);
      publish("issue");
      return { ok: true };
    },

    async refreshFavicons() {
      const projectFavicons = await scanProjectFavicons(true);
      publish("favicons");
      return { projectFavicons };
    },

    async listGithubRepos({ query }) {
      try {
        const { stdout } = await execFileAsync(
          "gh",
          [
            "repo",
            "list",
            "--limit",
            "60",
            "--json",
            "nameWithOwner,name,description,url,sshUrl,isPrivate,updatedAt",
          ],
          { timeout: 12_000, maxBuffer: 4 * 1024 * 1024 },
        );
        const parsed = JSON.parse(stdout) as Array<{
          nameWithOwner?: string;
          name?: string;
          description?: string | null;
          url?: string;
          sshUrl?: string | null;
          isPrivate?: boolean;
          updatedAt?: string | null;
        }>;
        const q = (query ?? "").trim().toLowerCase();
        const repos = parsed
          .filter((r) => typeof r.nameWithOwner === "string" && typeof r.url === "string")
          .map((r) => ({
            nameWithOwner: r.nameWithOwner!,
            name: r.name ?? r.nameWithOwner!.split("/").pop() ?? r.nameWithOwner!,
            description: r.description ?? null,
            url: r.url!,
            sshUrl: r.sshUrl ?? null,
            isPrivate: r.isPrivate === true,
            updatedAt: r.updatedAt ?? null,
          }))
          .filter(
            (r) =>
              !q ||
              r.nameWithOwner.toLowerCase().includes(q) ||
              (r.description ?? "").toLowerCase().includes(q),
          );
        return { available: true, repos, error: null };
      } catch (err) {
        return {
          available: false,
          repos: [],
          error: err instanceof Error ? err.message : "GitHub CLI (gh) unavailable",
        };
      }
    },

    async createNewProject({ hostId, name, parentDir, initGit, createGithubRepo, githubVisibility }) {
      const folderName = sanitizeFolderName(name);
      if (!folderName) {
        throw new Error("Project name must contain at least one valid folder character.");
      }
      const expandedParent = parentDir.startsWith("~/")
        ? join(homedir(), parentDir.slice(2))
        : parentDir;
      const targetPath = resolve(expandedParent, folderName);

      if (existsSync(targetPath)) {
        throw new Error(`Folder already exists: ${targetPath}`);
      }

      // Create directory via SDK (works across remote hosts too) with local fallback.
      try {
        await room.sdk.files.mkdir({ hostId, path: targetPath, recursive: true });
      } catch {
        mkdirSync(targetPath, { recursive: true });
      }

      if (initGit) {
        await execFileAsync("git", ["init", "-b", "main"], { cwd: targetPath, timeout: 15_000 });
        if (createGithubRepo) {
          await execFileAsync(
            "gh",
            [
              "repo",
              "create",
              folderName,
              githubVisibility === "public" ? "--public" : "--private",
              "--source=.",
              "--remote=origin",
            ],
            { cwd: targetPath, timeout: 25_000 },
          );
        }
      }

      const created = await room.sdk.projects.create({
        name: name.trim(),
        source: {
          type: "local_path",
          hostId,
          path: targetPath,
        },
      });

      publish("project-created");
      return {
        projectId: created.id,
        name: created.name,
        path: targetPath,
      };
    },

    async cloneProject({ hostId, repoUrl, destinationPath, projectName }) {
      const cloneUrl = normalizeGitCloneUrl(repoUrl);
      const expandedDest = destinationPath.startsWith("~/")
        ? join(homedir(), destinationPath.slice(2))
        : destinationPath;
      const targetPath = resolve(expandedDest);

      if (existsSync(targetPath)) {
        throw new Error(`Destination already exists: ${targetPath}`);
      }

      await execFileAsync("git", ["clone", cloneUrl, targetPath], {
        timeout: 120_000,
        maxBuffer: 8 * 1024 * 1024,
      });

      const finalName = projectName?.trim() || basename(targetPath) || deriveRepoNameFromUrl(cloneUrl);
      const created = await room.sdk.projects.create({
        name: finalName,
        source: {
          type: "local_path",
          hostId,
          path: targetPath,
        },
      });

      publish("project-created");
      return {
        projectId: created.id,
        name: created.name,
        path: targetPath,
      };
    },
  });

  // Track active working timers, completion pop-up timestamps, and early snooze wakes.
  room.events.on("thread.active", ({ thread }) => {
    const existing = readLifecycleRow(thread.id);
    const now = Date.now();
    upsertLifecycle(
      thread.id,
      {
        settledAt: null,
        workingStartedAt: existing?.workingStartedAt ?? now,
      },
      "thread-active",
    );
  });

  room.events.on("thread.idle", ({ thread }) => {
    upsertLifecycle(
      thread.id,
      {
        workingStartedAt: null,
        lastCompletedAt: Date.now(),
      },
      "thread-idle",
    );
  });

  room.events.on("thread.failed", ({ thread }) => {
    const existing = readLifecycleRow(thread.id);
    const now = Date.now();
    const wasSnoozed =
      existing?.snoozedUntil !== null && existing !== null && existing.snoozedUntil > now;
    upsertLifecycle(
      thread.id,
      {
        workingStartedAt: null,
        lastCompletedAt: now,
        ...(wasSnoozed ? { snoozedUntil: now, wokeAcknowledgedAt: null } : {}),
      },
      "thread-failed",
    );
  });

  room.events.on("interaction.pending", ({ thread }) => {
    const existing = readLifecycleRow(thread.id);
    const now = Date.now();
    if (existing?.snoozedUntil !== null && existing !== null && existing.snoozedUntil > now) {
      upsertLifecycle(
        thread.id,
        {
          snoozedUntil: now,
          wokeAcknowledgedAt: null,
        },
        "interaction-wake",
      );
    }
  });

  room.events.on("thread.deleted", ({ thread }) => {
    db.prepare(`DELETE FROM thread_lifecycle WHERE thread_id = ?`).run(thread.id);
    db.prepare(`DELETE FROM thread_issues WHERE thread_id = ?`).run(thread.id);
    publish("thread-deleted", thread.id);
  });

  const help = [
    "Usage:",
    "  room-cli t3-inbox status [--json]",
    "  room-cli t3-inbox settle <thread-id>",
    "  room-cli t3-inbox settle-older <hours> [--json]",
    "  room-cli t3-inbox unsettle <thread-id>",
    "  room-cli t3-inbox snooze <thread-id> <minutes>",
    "  room-cli t3-inbox wake <thread-id>",
    "  room-cli t3-inbox icon <project-id> <emoji>",
  ].join("\n");

  room.cli.register({
    name: "t3-inbox",
    summary: "Manage T3 Inbox sidebar triage state (settle, snooze, project icons)",
    commands: [
      { name: "status", summary: "Show settled/snoozed counts", usage: "room-cli t3-inbox status [--json]" },
      { name: "settle", summary: "Settle a thread", usage: "room-cli t3-inbox settle <thread-id>" },
      { name: "settle-older", summary: "Settle all inactive threads older than N hours", usage: "room-cli t3-inbox settle-older <hours> [--json]" },
      { name: "unsettle", summary: "Return a settled thread to inbox", usage: "room-cli t3-inbox unsettle <thread-id>" },
      { name: "snooze", summary: "Snooze a thread for N minutes", usage: "room-cli t3-inbox snooze <thread-id> <minutes>" },
      { name: "wake", summary: "Wake a snoozed thread", usage: "room-cli t3-inbox wake <thread-id>" },
      { name: "icon", summary: "Set an emoji icon for a project", usage: "room-cli t3-inbox icon <project-id> <emoji>" },
    ],
    async run(argv) {
      const asJson = argv.includes("--json");
      const [sub, ...rest] = argv.filter((arg) => arg !== "--json");
      if (!sub || sub === "help" || sub === "--help") return { exitCode: 0, stdout: help };

      if (sub === "status") {
        const rows = readAllLifecycle();
        const now = Date.now();
        const settled = rows.filter((r) => r.settledAt !== null).length;
        const snoozed = rows.filter((r) => r.snoozedUntil !== null && r.snoozedUntil > now).length;
        const icons = readAllProjectIcons().length;
        const issues = readAllIssues().length;
        const payload = { settled, snoozed, projectIcons: icons, attachedIssues: issues };
        return {
          exitCode: 0,
          stdout: asJson
            ? JSON.stringify(payload)
            : `Settled: ${settled}\nSnoozed: ${snoozed}\nCustom project icons: ${icons}\nAttached issues: ${issues}`,
        };
      }

      if (sub === "settle" && rest[0]) {
        upsertLifecycle(
          rest[0],
          {
            settledAt: Date.now(),
            snoozedUntil: null,
            snoozedAt: null,
            wokeAcknowledgedAt: null,
            autoSettleDisabled: false,
          },
          "cli-settle",
        );
        return { exitCode: 0, stdout: `Settled ${rest[0]}` };
      }

      if (sub === "settle-older" && rest[0]) {
        const hours = Number(rest[0]);
        if (!Number.isFinite(hours) || hours <= 0) {
          return { exitCode: 1, stderr: "Hours must be a positive number." };
        }
        const settledCount = await settleOlderThan(hours);
        return {
          exitCode: 0,
          stdout: asJson
            ? JSON.stringify({ hours, settledCount })
            : `Settled ${settledCount} thread(s) older than ${hours}h.`,
        };
      }

      if (sub === "unsettle" && rest[0]) {
        upsertLifecycle(
          rest[0],
          { settledAt: null, autoSettleDisabled: true },
          "cli-unsettle",
        );
        return { exitCode: 0, stdout: `Un-settled ${rest[0]}` };
      }

      if (sub === "snooze" && rest[0] && rest[1]) {
        const minutes = Number(rest[1]);
        if (!Number.isFinite(minutes) || minutes <= 0) {
          return { exitCode: 1, stderr: "Minutes must be a positive number." };
        }
        const until = Date.now() + Math.round(minutes * 60_000);
        upsertLifecycle(
          rest[0],
          { settledAt: null, snoozedUntil: until, snoozedAt: Date.now(), wokeAcknowledgedAt: null },
          "cli-snooze",
        );
        return { exitCode: 0, stdout: `Snoozed ${rest[0]} for ${minutes}m` };
      }

      if (sub === "wake" && rest[0]) {
        upsertLifecycle(
          rest[0],
          { snoozedUntil: null, snoozedAt: null, wokeAcknowledgedAt: null },
          "cli-wake",
        );
        return { exitCode: 0, stdout: `Woke ${rest[0]}` };
      }

      if (sub === "icon" && rest[0] && rest[1]) {
        db.prepare(
          `INSERT INTO project_icons (project_id, kind, value, color, updated_at)
           VALUES (?, 'emoji', ?, NULL, ?)
           ON CONFLICT(project_id) DO UPDATE SET
             kind = 'emoji', value = excluded.value, color = NULL, updated_at = excluded.updated_at`,
        ).run(rest[0], rest[1], Date.now());
        publish("project-icon");
        return { exitCode: 0, stdout: `Set project ${rest[0]} icon to ${rest[1]}` };
      }

      return { exitCode: 1, stderr: help };
    },
  });

  room.onDispose(() => {
    faviconCache.clear();
  });
}
