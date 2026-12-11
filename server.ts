// room-plugin-t3-inbox backend entry — SQLite-backed T3 Code inbox state,
// snooze/settle/working lifecycle, PR-merge auto-settle, AI title regeneration,
// custom project icons + auto-detected favicons, attached issues, host metadata,
// and T3-style project creation (new repo, local folder, Git URL / GitHub clone).
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, isAbsolute, join, relative, resolve } from "node:path";
import { promisify } from "node:util";
import { defineRpcContract, type RoomPluginApi } from "@cloudroom-dev/plugin-sdk";
import { z } from "zod";
import {
  classifyHostMachine,
  parseGitDetailsOutput,
  parseGitForEachRef,
  parseGitWorktreePorcelain,
  PROJECT_ICON_COLOR_VALUES,
  T3_INBOX_CHANNEL,
  type ChildAgentSummary,
  type GitRefItem,
  type HostSummary,
  type ProjectFaviconInfo,
  type ProjectIconConfig,
  type ProjectScriptRecord,
  type SkillSummary,
  type SubagentTranscriptMessage,
  type ThreadGitDetails,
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
  `CREATE TABLE IF NOT EXISTS project_scripts (
     id         TEXT PRIMARY KEY,
     project_id TEXT NOT NULL,
     name       TEXT NOT NULL,
     command    TEXT NOT NULL,
     created_at INTEGER NOT NULL
   )`,
  `CREATE INDEX IF NOT EXISTS idx_project_scripts_project_id ON project_scripts (project_id)`,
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

const projectScriptSchema = z.object({
  id: z.string(),
  projectId: z.string(),
  name: z.string(),
  command: z.string(),
  createdAt: z.number(),
});

const gitChangedFileSchema = z.object({
  path: z.string(),
  status: z.string(),
  additions: z.number().int().nonnegative(),
  deletions: z.number().int().nonnegative(),
});

const threadGitDetailsSchema = z.object({
  isGitRepo: z.boolean(),
  repoRoot: z.string().nullable(),
  workspacePath: z.string().nullable(),
  hostName: z.string().nullable(),
  hostKind: z.enum(["laptop", "desktop", "cloud", "server", "linux"]).nullable(),
  isLocal: z.boolean(),
  branch: z.string().nullable(),
  upstream: z.string().nullable(),
  ahead: z.number().int().nonnegative(),
  behind: z.number().int().nonnegative(),
  additions: z.number().int().nonnegative(),
  deletions: z.number().int().nonnegative(),
  dirtyCount: z.number().int().nonnegative(),
  hasStagedChanges: z.boolean(),
  files: z.array(gitChangedFileSchema),
  checkedAt: z.number(),
});

const subagentTranscriptMessageSchema = z.object({
  id: z.string(),
  role: z.enum(["user", "assistant", "system"]),
  text: z.string(),
  createdAt: z.number(),
});

const subagentTranscriptSchema = z.object({
  id: z.string(),
  title: z.string(),
  status: z.string(),
  runtimeStatus: z.string(),
  providerId: z.string(),
  model: z.string().nullable(),
  error: z.string().nullable(),
  messages: z.array(subagentTranscriptMessageSchema),
});

const openInAppTargetSchema = z.enum(["vscode", "cursor", "finder", "terminal"]);

const gitRefItemSchema = z.object({
  name: z.string(),
  isCurrent: z.boolean(),
  isRemote: z.boolean(),
  isWorktree: z.boolean(),
  worktreePath: z.string().nullable(),
});

const childAgentSummarySchema = z.object({
  id: z.string(),
  title: z.string(),
  status: z.string(),
  runtimeStatus: z.string(),
  hasPendingInteraction: z.boolean(),
  isUnread: z.boolean(),
  isArchived: z.boolean(),
  isHidden: z.boolean(),
  providerId: z.string(),
  createdAt: z.number(),
  updatedAt: z.number(),
});

const threadIdInput = z.object({ threadId: z.string().trim().min(1) }).strict();

export const t3InboxRpcContract = defineRpcContract({
  bootstrap: {
    input: z.null(),
    output: z.object({
      lifecycle: z.array(lifecycleRowSchema),
      projectIcons: z.array(projectIconSchema),
      threadIssues: z.array(threadIssueSchema),
      projectScripts: z.array(projectScriptSchema),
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
        threadId: z.string().nullable().optional(),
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
  getThreadGitDetails: {
    input: z
      .object({
        threadId: z.string().trim().min(1).optional(),
        projectId: z.string().trim().min(1).optional(),
        force: z.boolean().optional(),
      })
      .strict(),
    output: threadGitDetailsSchema,
  },
  openInApp: {
    input: z
      .object({
        threadId: z.string().trim().min(1).optional(),
        projectId: z.string().trim().min(1).optional(),
        app: openInAppTargetSchema,
      })
      .strict(),
    output: z.object({ ok: z.boolean() }),
  },
  gitCommit: {
    input: z
      .object({
        threadId: z.string().trim().min(1).optional(),
        projectId: z.string().trim().min(1).optional(),
        message: z.string().trim().min(1).max(500),
        push: z.boolean().optional(),
        paths: z.array(z.string().min(1).max(600)).max(200).optional(),
      })
      .strict(),
    output: z.object({
      ok: z.boolean(),
      committed: z.boolean(),
      pushed: z.boolean(),
      summary: z.string(),
    }),
  },
  addProjectScript: {
    input: z
      .object({
        projectId: z.string().trim().min(1),
        name: z.string().trim().min(1).max(80),
        command: z.string().trim().min(1).max(500),
      })
      .strict(),
    output: projectScriptSchema,
  },
  deleteProjectScript: {
    input: z
      .object({
        id: z.string().trim().min(1),
        projectId: z.string().trim().min(1),
      })
      .strict(),
    output: z.object({ ok: z.boolean() }),
  },
  listThreadChildren: {
    input: threadIdInput,
    output: z.object({
      children: z.array(childAgentSummarySchema),
    }),
  },
  getThreadTranscript: {
    input: threadIdInput,
    output: subagentTranscriptSchema,
  },
  listGitRefs: {
    input: z
      .object({
        threadId: z.string().trim().min(1).optional(),
        projectId: z.string().trim().min(1).optional(),
      })
      .strict(),
    output: z.object({
      refs: z.array(gitRefItemSchema),
    }),
  },
  checkoutGitRef: {
    input: z
      .object({
        threadId: z.string().trim().min(1).optional(),
        projectId: z.string().trim().min(1).optional(),
        name: z.string().trim().min(1).max(300),
        isRemote: z.boolean().optional(),
      })
      .strict(),
    output: z.object({
      ok: z.boolean(),
      branch: z.string(),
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

interface ProjectScriptDbRow {
  id: string;
  project_id: string;
  name: string;
  command: string;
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
    showThreadDetailsCard: {
      type: "boolean",
      label: "Show floating T3 Thread Details card in wide chat panes",
      default: true,
    },
    showMacSwitcher: {
      type: "boolean",
      label: "Show Switch Mac dropdown above New thread in sidebar",
      default: true,
    },
    t3MarkdownComposer: {
      type: "boolean",
      label: "Full T3 Markdown editor in chat box (headings, lists, --- dividers, code & strike)",
      default: true,
    },
    t3StrictTriggers: {
      type: "boolean",
      label: "T3 prompt triggers & placeholder (@ files, $ skills only, / commands only)",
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

  const readAllProjectScripts = (): ProjectScriptRecord[] =>
    (
      db
        .prepare(
          `SELECT id, project_id, name, command, created_at
             FROM project_scripts
            ORDER BY created_at ASC`,
        )
        .all() as ProjectScriptDbRow[]
    ).map((row) => ({
      id: row.id,
      projectId: row.project_id,
      name: row.name,
      command: row.command,
      createdAt: row.created_at,
    }));

  // 5-second TTL git details cache with in-flight deduplication and generation tracking.
  const GIT_DETAILS_CACHE_TTL_MS = 5_000;
  const GIT_DETAILS_CACHE_MAX = 64;
  const gitDetailsCache = new Map<string, ThreadGitDetails>();
  const gitDetailsInFlight = new Map<string, Promise<ThreadGitDetails>>();
  const gitGenerationByPath = new Map<string, number>();

  const bumpGitGeneration = (canonicalPath: string): number => {
    const next = (gitGenerationByPath.get(canonicalPath) ?? 0) + 1;
    gitGenerationByPath.set(canonicalPath, next);
    gitDetailsCache.delete(canonicalPath);
    return next;
  };

  const setBoundedGitCache = (canonicalPath: string, details: ThreadGitDetails) => {
    if (!gitDetailsCache.has(canonicalPath) && gitDetailsCache.size >= GIT_DETAILS_CACHE_MAX) {
      const firstKey = gitDetailsCache.keys().next().value;
      if (firstKey !== undefined) gitDetailsCache.delete(firstKey);
    }
    gitDetailsCache.set(canonicalPath, details);
  };

  const validateLocalDirectory = (rawPath: string): string | null => {
    const trimmed = rawPath.trim();
    if (!trimmed || trimmed.includes("\0") || trimmed.startsWith("-")) return null;
    const expanded = trimmed.startsWith("~/") ? join(homedir(), trimmed.slice(2)) : trimmed;
    if (!isAbsolute(expanded)) return null;
    try {
      const canonical = realpathSync(resolve(expanded));
      const st = statSync(canonical);
      if (!st.isDirectory()) return null;
      return canonical;
    } catch {
      return null;
    }
  };

  interface AuthorizedWorkspace {
    canonicalDir: string;
    hostId: string;
    hostName: string | null;
    hostKind: HostSummary["kind"] | null;
    projectId: string;
  }

  /**
   * Server-authoritative workspace lookup: resolves a thread's verified local directory
   * from Cloudroom SDK metadata (never trusts arbitrary caller-supplied filesystem paths).
   */
  const resolveAuthorizedThreadWorkspace = async (
    threadId: string,
  ): Promise<AuthorizedWorkspace | null> => {
    try {
      const thread = await room.sdk.threads.get({ threadId });
      if (!thread || thread.executionTarget === "cloud" || !thread.environmentId) return null;
      const env = await room.sdk.environments.get({ environmentId: thread.environmentId });
      if (!env || !env.path) return null;
      const hosts = await readHosts(false);
      const host = hosts.find((h) => h.id === env.hostId) ?? null;
      if (host && (!host.isLocal || host.isCloud)) return null;
      const canonicalDir = validateLocalDirectory(env.path);
      if (!canonicalDir) return null;
      return {
        canonicalDir,
        hostId: env.hostId,
        hostName: host?.name ?? null,
        hostKind: host?.kind ?? null,
        projectId: thread.projectId,
      };
    } catch {
      return null;
    }
  };

  /**
   * Server-authoritative project workspace lookup for New Thread compose cards (no threadId yet).
   */
  const resolveAuthorizedProjectWorkspace = async (
    projectId: string,
  ): Promise<AuthorizedWorkspace | null> => {
    try {
      const projects = await room.sdk.projects.list({ includePersonal: false });
      const project = projects.find((p) => p.id === projectId);
      if (!project) return null;
      const source =
        project.sources.find((s) => s.type === "local_path" && s.isDefault) ??
        project.sources.find((s) => s.type === "local_path");
      if (!source || source.type !== "local_path") return null;
      const hosts = await readHosts(false);
      const host = hosts.find((h) => h.id === source.hostId) ?? null;
      if (host && (!host.isLocal || host.isCloud)) return null;
      const canonicalDir = validateLocalDirectory(source.path);
      if (!canonicalDir) return null;
      return {
        canonicalDir,
        hostId: source.hostId,
        hostName: host?.name ?? null,
        hostKind: host?.kind ?? null,
        projectId: project.id,
      };
    } catch {
      return null;
    }
  };

  const resolveAuthorizedWorkspace = async (target: {
    threadId?: string;
    projectId?: string;
  }): Promise<AuthorizedWorkspace | null> => {
    if (target.threadId) return resolveAuthorizedThreadWorkspace(target.threadId);
    if (target.projectId) return resolveAuthorizedProjectWorkspace(target.projectId);
    return null;
  };

  const isSafeRelativePathInsideRoot = (repoRoot: string, relPath: string): string | null => {
    if (!relPath || relPath.includes("\0") || isAbsolute(relPath)) return null;
    const fullPath = resolve(repoRoot, relPath);
    const rel = relative(repoRoot, fullPath);
    if (!rel || rel.startsWith("..") || isAbsolute(rel)) return null;
    return fullPath;
  };

  const countUntrackedLines = (repoRoot: string, porcelainZOutput: string): Map<string, number> => {
    const counts = new Map<string, number>();
    let checked = 0;
    const tokens = porcelainZOutput.split("\0");
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i];
      if (!token) continue;
      if (token.startsWith("R") || token.startsWith("C")) {
        i += 1;
        continue;
      }
      if (!token.startsWith("?? ")) continue;
      if (checked >= 30) break;
      const rel = token.slice(3);
      if (!rel || rel.endsWith("/")) continue;
      const fullPath = isSafeRelativePathInsideRoot(repoRoot, rel);
      if (!fullPath) continue;
      checked += 1;
      try {
        // Use lstatSync so symlinks pointing outside the repository are never followed.
        const st = lstatSync(fullPath);
        if (!st.isFile() || st.isSymbolicLink() || st.size === 0 || st.size > 256 * 1024) continue;
        const buf = readFileSync(fullPath);
        if (buf.includes(0)) continue; // Skip binary files.
        const text = buf.toString("utf8");
        const lines = text.endsWith("\n") ? text.split("\n").length - 1 : text.split("\n").length;
        counts.set(rel, Math.max(0, lines));
      } catch {
        // Ignore unreadable files.
      }
    }
    return counts;
  };

  const emptyGitDetails = (meta?: {
    workspacePath?: string | null;
    hostName?: string | null;
    hostKind?: HostSummary["kind"] | null;
    isLocal?: boolean;
  }): ThreadGitDetails => ({
    isGitRepo: false,
    repoRoot: null,
    workspacePath: meta?.workspacePath ?? null,
    hostName: meta?.hostName ?? null,
    hostKind: meta?.hostKind ?? null,
    isLocal: meta?.isLocal ?? true,
    branch: null,
    upstream: null,
    ahead: 0,
    behind: 0,
    additions: 0,
    deletions: 0,
    dirtyCount: 0,
    hasStagedChanges: false,
    files: [],
    checkedAt: Date.now(),
  });

  const readThreadGitDetails = async (
    canonicalDir: string,
    force = false,
  ): Promise<ThreadGitDetails> => {
    const cached = gitDetailsCache.get(canonicalDir);
    if (!force && cached && Date.now() - cached.checkedAt < GIT_DETAILS_CACHE_TTL_MS) {
      return cached;
    }
    const existingFlight = gitDetailsInFlight.get(canonicalDir);
    if (!force && existingFlight) return existingFlight;

    const startGen = force ? bumpGitGeneration(canonicalDir) : (gitGenerationByPath.get(canonicalDir) ?? 0);

    let task: Promise<ThreadGitDetails> | null = null;
    task = (async (): Promise<ThreadGitDetails> => {
      let repoRoot: string;
      try {
        const { stdout: topLevel } = await execFileAsync(
          "git",
          ["rev-parse", "--show-toplevel"],
          { cwd: canonicalDir, timeout: 5_000 },
        );
        const trimmedRoot = topLevel.trim();
        if (!trimmedRoot) {
          const empty = emptyGitDetails();
          if ((gitGenerationByPath.get(canonicalDir) ?? 0) === startGen) {
            setBoundedGitCache(canonicalDir, empty);
          }
          return empty;
        }
        repoRoot = realpathSync(resolve(trimmedRoot));
      } catch {
        const empty = emptyGitDetails();
        if ((gitGenerationByPath.get(canonicalDir) ?? 0) === startGen) {
          setBoundedGitCache(canonicalDir, empty);
        }
        return empty;
      }

      try {
        // Use `-unormal` + `-z` + `core.quotepath=false` so large untracked dirs never overflow maxBuffer
        // and spaces/non-ASCII/renames parse cleanly.
        const { stdout: porcelainZ } = await execFileAsync(
          "git",
          ["-c", "core.quotepath=false", "status", "--porcelain=v1", "-b", "-unormal", "-z"],
          { cwd: repoRoot, timeout: 8_000, maxBuffer: 8 * 1024 * 1024 },
        );

        let numstatZ = "";
        try {
          const res = await execFileAsync(
            "git",
            ["-c", "core.quotepath=false", "diff", "--numstat", "-z", "HEAD"],
            { cwd: repoRoot, timeout: 8_000, maxBuffer: 8 * 1024 * 1024 },
          );
          numstatZ = res.stdout;
        } catch {
          // Unborn repo (no HEAD yet): diff working tree against the empty tree object
          // so staged + unstaged edits are counted cleanly without double-counting.
          const emptyTree = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
          const res = await execFileAsync(
            "git",
            ["-c", "core.quotepath=false", "diff", "--numstat", "-z", emptyTree],
            { cwd: repoRoot, timeout: 5_000, maxBuffer: 4 * 1024 * 1024 },
          ).catch(() => ({ stdout: "" }));
          numstatZ = res.stdout;
        }

        const untrackedCounts = countUntrackedLines(repoRoot, porcelainZ);
        const parsed = parseGitDetailsOutput({
          porcelainBranchZOutput: porcelainZ,
          numstatZOutput: numstatZ,
          repoRoot,
          untrackedLineCounts: untrackedCounts,
          checkedAt: Date.now(),
        });

        if ((gitGenerationByPath.get(canonicalDir) ?? 0) === startGen) {
          setBoundedGitCache(canonicalDir, parsed);
        }
        return parsed;
      } catch {
        // Do NOT cache transient git errors (e.g. lock contention / timeout) as "not a git repo".
        return cached ?? { ...emptyGitDetails(), isGitRepo: true, repoRoot };
      } finally {
        if (gitDetailsInFlight.get(canonicalDir) === task) {
          gitDetailsInFlight.delete(canonicalDir);
        }
      }
    })();

    gitDetailsInFlight.set(canonicalDir, task);
    return task;
  };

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
        const descMatch = body.match(/^description:\s*(.*)$/m);
        if (descMatch && descMatch[1] !== undefined) {
          const inlineDesc = descMatch[1].trim();
          if (inlineDesc === ">" || inlineDesc === "|-" || inlineDesc === ">-" || inlineDesc === "|") {
            const after = body.slice((descMatch.index ?? 0) + descMatch[0].length);
            const blockLines: string[] = [];
            for (const line of after.split(/\r?\n/)) {
              if (!line) continue;
              if (/^[ \t]+/.test(line)) {
                blockLines.push(line.trim());
              } else {
                break;
              }
            }
            description = blockLines.join(" ").trim();
          } else {
            description = inlineDesc.replace(/^["']|["']$/g, "");
          }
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

  const listInstalledSkills = async (
    projectId: string | null,
    threadId: string | null = null,
  ): Promise<SkillSummary[]> => {
    const cacheKey = `${projectId ?? "__global__"}:${threadId ?? ""}`;
    const cached = skillsCache.get(cacheKey);
    const now = Date.now();
    if (cached && now - cached.fetchedAt < SKILLS_CACHE_TTL_MS) {
      return cached.skills;
    }

    const found = new Map<string, SkillSummary>();
    const projectDirs = new Set<string>();

    // 1. Resolve workspace directory from threadId (including worktrees) and/or projectId.
    let resolvedProjectId = projectId;
    if (threadId) {
      try {
        const ws = await resolveAuthorizedThreadWorkspace(threadId);
        if (ws?.canonicalDir) projectDirs.add(ws.canonicalDir);
        if (!resolvedProjectId && ws?.projectId) resolvedProjectId = ws.projectId;
      } catch {
        // Ignore thread workspace lookup errors.
      }
    }
    if (resolvedProjectId) {
      try {
        const projects = await room.sdk.projects.list({ includePersonal: false });
        const project = projects.find((p) => p.id === resolvedProjectId);
        const localSource = project?.sources.find((s) => s.type === "local_path");
        if (localSource && localSource.type === "local_path" && existsSync(localSource.path)) {
          projectDirs.add(localSource.path);
        }
      } catch {
        // Ignore project lookup errors.
      }
    }

    // Project-local skills (highest priority)
    for (const dir of projectDirs) {
      scanSkillsDir(join(dir, ".agents", "skills"), "project", found);
      scanSkillsDir(join(dir, ".claude", "skills"), "project", found);
      scanSkillsDir(join(dir, ".codex", "skills"), "project", found);
      scanSkillsDir(join(dir, ".cloudroom", "skills"), "project", found);
    }

    // 2. User skills (~/.agents/skills, ~/.claude/skills, ~/.codex/skills, ~/.cloudroom/skills)
    const home = homedir();
    scanSkillsDir(join(home, ".agents", "skills"), "user", found);
    scanSkillsDir(join(home, ".claude", "skills"), "user", found);
    scanSkillsDir(join(home, ".codex", "skills"), "user", found);
    scanSkillsDir(join(home, ".cloudroom", "skills"), "user", found);

    // 3. Cloudroom global & built-in agent skills
    const globalDir = findLatestGlobalSkillsDir();
    if (globalDir) {
      scanSkillsDir(globalDir, "cloudroom", found);
    }
    scanSkillsDir(join(home, ".gemini", "antigravity-cli", "builtin", "skills"), "cloudroom", found);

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
        projectScripts: readAllProjectScripts(),
        hosts: cachedHosts,
        projectFavicons: getCachedFavicons(),
        defaultProjectsRoot: resolveDefaultProjectsRoot(currentSettings.defaultProjectsRoot),
      };
    },

    async lifecycle() {
      return { lifecycle: readAllLifecycle() };
    },

    async listSkills({ projectId, threadId }) {
      const skills = await listInstalledSkills(projectId ?? null, threadId ?? null);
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

    async getThreadGitDetails({ threadId, projectId, force }) {
      const workspace = await resolveAuthorizedWorkspace({ threadId, projectId });
      if (!workspace) {
        const hosts = await readHosts(false);
        const localHost = hosts.find((h) => h.isLocal && !h.isCloud) ?? null;
        const empty = emptyGitDetails({
          workspacePath: null,
          hostName: localHost?.name ?? null,
          hostKind: localHost?.kind ?? null,
          isLocal: true,
        });
        return { ...empty, files: [] };
      }
      const details = await readThreadGitDetails(workspace.canonicalDir, force === true);
      return {
        ...details,
        workspacePath: workspace.canonicalDir,
        hostName: workspace.hostName,
        hostKind: workspace.hostKind,
        isLocal: true,
        files: [...details.files],
      };
    },

    async openInApp({ threadId, projectId, app }) {
      const workspace = await resolveAuthorizedWorkspace({ threadId, projectId });
      if (!workspace) {
        throw new Error("No accessible local workspace directory for this selection.");
      }
      const dir = workspace.canonicalDir;
      if (process.platform === "darwin") {
        if (app === "vscode") {
          try {
            await execFileAsync("open", ["-a", "Visual Studio Code", dir], { timeout: 8_000 });
          } catch {
            await execFileAsync("code", [dir], { timeout: 8_000 });
          }
        } else if (app === "cursor") {
          try {
            await execFileAsync("open", ["-a", "Cursor", dir], { timeout: 8_000 });
          } catch {
            await execFileAsync("cursor", [dir], { timeout: 8_000 });
          }
        } else if (app === "terminal") {
          await execFileAsync("open", ["-a", "Terminal", dir], { timeout: 8_000 });
        } else {
          await execFileAsync("open", [dir], { timeout: 8_000 });
        }
        return { ok: true };
      }

      if (app === "vscode") {
        await execFileAsync("code", [dir], { timeout: 8_000 });
      } else if (app === "cursor") {
        await execFileAsync("cursor", [dir], { timeout: 8_000 });
      } else if (app === "terminal") {
        try {
          await execFileAsync("x-terminal-emulator", ["--working-directory", dir], {
            timeout: 8_000,
          });
        } catch {
          await execFileAsync("xdg-open", [dir], { timeout: 8_000 });
        }
      } else {
        await execFileAsync("xdg-open", [dir], { timeout: 8_000 });
      }
      return { ok: true };
    },

    async gitCommit({ threadId, projectId, message, push, paths }) {
      const workspace = await resolveAuthorizedWorkspace({ threadId, projectId });
      if (!workspace) {
        throw new Error("No accessible local git workspace.");
      }
      const cleanMessage = message.trim();
      if (!cleanMessage) {
        throw new Error("Commit message cannot be empty.");
      }

      const { stdout: topLevel } = await execFileAsync(
        "git",
        ["rev-parse", "--show-toplevel"],
        { cwd: workspace.canonicalDir, timeout: 5_000 },
      );
      const repoRoot = realpathSync(resolve(topLevel.trim()));

      // Determine whether the user already staged changes; if not, stage ONLY the reviewed paths
      // shown in the card (validating each is relative & inside repoRoot).
      let hasPreStaged = false;
      try {
        await execFileAsync("git", ["diff", "--cached", "--quiet"], {
          cwd: repoRoot,
          timeout: 5_000,
        });
        hasPreStaged = false;
      } catch {
        hasPreStaged = true;
      }

      const stagedByUs: string[] = [];
      if (!hasPreStaged) {
        const candidatePaths = paths && paths.length > 0 ? paths : [];
        if (candidatePaths.length === 0) {
          throw new Error("No files to commit.");
        }
        for (const rel of candidatePaths) {
          if (!isSafeRelativePathInsideRoot(repoRoot, rel)) {
            throw new Error(`Refusing to stage unsafe path: ${rel}`);
          }
          stagedByUs.push(rel);
        }
        await execFileAsync("git", ["add", "-A", "--", ...stagedByUs], {
          cwd: repoRoot,
          timeout: 15_000,
        });
      }

      let commitOut = "";
      try {
        const res = await execFileAsync("git", ["commit", "-m", cleanMessage], {
          cwd: repoRoot,
          timeout: 20_000,
        });
        commitOut = res.stdout;
      } catch (err) {
        // Restore index if we staged files and commit failed (e.g. pre-commit hook).
        if (stagedByUs.length > 0) {
          await execFileAsync("git", ["reset", "-q", "--", ...stagedByUs], {
            cwd: repoRoot,
            timeout: 10_000,
          }).catch(() => {});
        }
        const detail =
          err && typeof err === "object" && "stderr" in err && typeof err.stderr === "string" && err.stderr.trim()
            ? err.stderr.trim().split(/\r?\n/)[0]
            : err instanceof Error
              ? err.message
              : "Git commit failed";
        throw new Error(detail);
      }

      // Commit succeeded — invalidate cache immediately before attempting any push!
      bumpGitGeneration(workspace.canonicalDir);
      const firstLine =
        commitOut.split(/\r?\n/).find((l) => l.trim().length > 0)?.trim() ?? "Committed";

      if (!push) {
        return { ok: true, committed: true, pushed: false, summary: firstLine };
      }

      // Isolate upstream check so a real push failure never falls back to `origin`.
      let hasUpstream = false;
      try {
        await execFileAsync(
          "git",
          ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"],
          { cwd: repoRoot, timeout: 5_000 },
        );
        hasUpstream = true;
      } catch {
        hasUpstream = false;
      }

      try {
        if (hasUpstream) {
          await execFileAsync("git", ["push"], { cwd: repoRoot, timeout: 30_000 });
        } else {
          const { stdout: branchOut } = await execFileAsync(
            "git",
            ["rev-parse", "--abbrev-ref", "HEAD"],
            { cwd: repoRoot, timeout: 5_000 },
          );
          const branch = branchOut.trim();
          if (!branch || branch === "HEAD") {
            throw new Error("Cannot push detached HEAD without an upstream.");
          }
          await execFileAsync("git", ["push", "-u", "--", "origin", branch], {
            cwd: repoRoot,
            timeout: 30_000,
          });
        }
        bumpGitGeneration(workspace.canonicalDir);
        return { ok: true, committed: true, pushed: true, summary: `${firstLine} & pushed` };
      } catch (err) {
        const pushDetail =
          err && typeof err === "object" && "stderr" in err && typeof err.stderr === "string" && err.stderr.trim()
            ? err.stderr.trim().split(/\r?\n/)[0]
            : err instanceof Error
              ? err.message
              : "Push failed";
        return {
          ok: true,
          committed: true,
          pushed: false,
          summary: `${firstLine} (push failed: ${pushDetail})`,
        };
      }
    },

    async addProjectScript({ projectId, name, command }) {
      const projects = await room.sdk.projects.list({ includePersonal: true });
      if (!projects.some((p) => p.id === projectId)) {
        throw new Error("Unknown project.");
      }
      const record: ProjectScriptRecord = {
        id: randomUUID().slice(0, 12),
        projectId,
        name: name.trim(),
        command: command.trim(),
        createdAt: Date.now(),
      };
      db.prepare(
        `INSERT INTO project_scripts (id, project_id, name, command, created_at)
         VALUES (?, ?, ?, ?, ?)`,
      ).run(record.id, record.projectId, record.name, record.command, record.createdAt);
      publish("project-script");
      return record;
    },

    async deleteProjectScript({ id, projectId }) {
      db.prepare(`DELETE FROM project_scripts WHERE id = ? AND project_id = ?`).run(id, projectId);
      publish("project-script");
      return { ok: true };
    },

    async listThreadChildren({ threadId }) {
      try {
        const [openKids, archivedKids] = await Promise.all([
          room.sdk.threads
            .list({
              parentThreadId: threadId,
              includeHidden: true,
              archived: false,
              limit: 100,
            })
            .catch(() => []),
          room.sdk.threads
            .list({
              parentThreadId: threadId,
              includeHidden: true,
              archived: true,
              limit: 100,
            })
            .catch(() => []),
        ]);

        const byId = new Map<string, ChildAgentSummary>();
        for (const t of [...openKids, ...archivedKids]) {
          if (!t || t.deletedAt !== null) continue;
          const runtimeStatus =
            t.runtime && typeof t.runtime === "object" && "displayStatus" in t.runtime
              ? String((t.runtime as { displayStatus?: unknown }).displayStatus ?? t.status)
              : t.status;
          const title = (t.title ?? t.titleFallback ?? t.id).trim() || t.id;
          const isUnread =
            t.lastReadAt === null ? t.latestAttentionAt > t.createdAt : t.latestAttentionAt > t.lastReadAt;
          byId.set(t.id, {
            id: t.id,
            title,
            status: t.status,
            runtimeStatus,
            hasPendingInteraction: Boolean(t.hasPendingInteraction),
            isUnread,
            isArchived: t.archivedAt !== null,
            isHidden: t.visibility === "hidden",
            providerId: t.providerId,
            createdAt: t.createdAt,
            updatedAt: t.updatedAt,
          });
        }
        const children = Array.from(byId.values()).sort((a, b) => b.createdAt - a.createdAt);
        return { children };
      } catch {
        return { children: [] };
      }
    },

    async getThreadTranscript({ threadId }) {
      const [thread, timeline, output] = await Promise.all([
        room.sdk.threads.get({ threadId }),
        room.sdk.threads.timeline({ threadId }).catch(() => null),
        room.sdk.threads.output({ threadId }).catch(() => null),
      ]);

      const messages: SubagentTranscriptMessage[] = [];
      const seenIds = new Set<string>();

      const walkRows = (rows: unknown) => {
        if (!Array.isArray(rows)) return;
        for (const raw of rows) {
          if (!raw || typeof raw !== "object") continue;
          const row = raw as Record<string, unknown>;
          if (row.kind === "conversation") {
            const role = row.role === "user" ? "user" : row.role === "assistant" ? "assistant" : null;
            const text = typeof row.text === "string" ? row.text.trim() : "";
            const id = typeof row.id === "string" ? row.id : `msg_${messages.length}`;
            const createdAt = typeof row.createdAt === "number" ? row.createdAt : thread.createdAt;
            if (role && text && !seenIds.has(id)) {
              seenIds.add(id);
              messages.push({ id, role, text: text.slice(0, 16_000), createdAt });
            }
          } else if (row.kind === "turn" && Array.isArray(row.children)) {
            walkRows(row.children);
          }
        }
      };

      if (timeline && typeof timeline === "object" && "rows" in timeline) {
        walkRows((timeline as { rows?: unknown }).rows);
      }

      // Append live partial output or final output if timeline hasn't materialized it yet.
      const liveText =
        output && typeof output.partialOutput === "string" && output.partialOutput.trim()
          ? output.partialOutput.trim()
          : output && typeof output.output === "string" && output.output.trim()
            ? output.output.trim()
            : null;
      if (liveText) {
        const lastAssistant = [...messages].reverse().find((m) => m.role === "assistant");
        if (!lastAssistant || lastAssistant.text.trim() !== liveText) {
          messages.push({
            id: `live_${threadId}`,
            role: "assistant",
            text: liveText.slice(0, 16_000),
            createdAt: thread.updatedAt,
          });
        }
      }

      const runtimeStatus =
        thread.runtime && typeof thread.runtime === "object" && "displayStatus" in thread.runtime
          ? String((thread.runtime as { displayStatus?: unknown }).displayStatus ?? thread.status)
          : thread.status;
      const execRecord =
        "execution" in thread && thread.execution && typeof thread.execution === "object"
          ? (thread.execution as { model?: unknown })
          : null;
      const model =
        execRecord && typeof execRecord.model === "string"
          ? execRecord.model
          : "model" in thread && typeof (thread as { model?: unknown }).model === "string"
            ? (thread as { model: string }).model
            : null;

      return {
        id: thread.id,
        title: (thread.title ?? thread.titleFallback ?? thread.id).trim() || thread.id,
        status: thread.status,
        runtimeStatus,
        providerId: thread.providerId,
        model,
        error: output?.error ?? null,
        messages: messages.slice(-60),
      };
    },

    async listGitRefs({ threadId, projectId }) {
      const workspace = await resolveAuthorizedWorkspace({ threadId, projectId });
      if (!workspace) return { refs: [] };
      try {
        const { stdout: topLevel } = await execFileAsync(
          "git",
          ["rev-parse", "--show-toplevel"],
          { cwd: workspace.canonicalDir, timeout: 5_000 },
        );
        const repoRoot = realpathSync(resolve(topLevel.trim()));

        const [worktreeRes, refsRes] = await Promise.all([
          execFileAsync("git", ["worktree", "list", "--porcelain"], {
            cwd: repoRoot,
            timeout: 5_000,
            maxBuffer: 2 * 1024 * 1024,
          }).catch(() => ({ stdout: "" })),
          execFileAsync(
            "git",
            [
              "for-each-ref",
              "--sort=-committerdate",
              "--format=%(HEAD)\t%(refname)\t%(refname:short)",
              "refs/heads",
              "refs/remotes",
            ],
            { cwd: repoRoot, timeout: 6_000, maxBuffer: 4 * 1024 * 1024 },
          ),
        ]);

        const rawWt = parseGitWorktreePorcelain(worktreeRes.stdout);
        const canonicalWt = new Map<string, string>();
        for (const [branch, wtPath] of rawWt.entries()) {
          try {
            canonicalWt.set(branch, realpathSync(resolve(wtPath)));
          } catch {
            canonicalWt.set(branch, resolve(wtPath));
          }
        }

        const refs: GitRefItem[] = parseGitForEachRef({
          forEachRefOutput: refsRes.stdout,
          worktreeByBranch: canonicalWt,
          currentRepoRoot: repoRoot,
        });
        return { refs };
      } catch {
        return { refs: [] };
      }
    },

    async checkoutGitRef({ threadId, projectId, name, isRemote }) {
      const workspace = await resolveAuthorizedWorkspace({ threadId, projectId });
      if (!workspace) {
        throw new Error("No accessible local git workspace.");
      }
      const cleanName = name.trim();
      if (
        !cleanName ||
        cleanName.startsWith("-") ||
        /[\s\0~^:?*[\\]/.test(cleanName) ||
        cleanName.includes("..")
      ) {
        throw new Error(`Invalid git ref name: ${cleanName}`);
      }

      const { stdout: topLevel } = await execFileAsync(
        "git",
        ["rev-parse", "--show-toplevel"],
        { cwd: workspace.canonicalDir, timeout: 5_000 },
      );
      const repoRoot = realpathSync(resolve(topLevel.trim()));

      try {
        if (isRemote) {
          // Strip remote prefix (e.g. origin/feat -> feat) and checkout tracking branch if needed.
          const slashIdx = cleanName.indexOf("/");
          const localCandidate = slashIdx > 0 ? cleanName.slice(slashIdx + 1) : cleanName;
          try {
            await execFileAsync("git", ["checkout", localCandidate], {
              cwd: repoRoot,
              timeout: 15_000,
            });
          } catch {
            await execFileAsync("git", ["checkout", "--track", cleanName], {
              cwd: repoRoot,
              timeout: 15_000,
            });
          }
        } else {
          await execFileAsync("git", ["checkout", cleanName], {
            cwd: repoRoot,
            timeout: 15_000,
          });
        }
      } catch (err) {
        const detail =
          err && typeof err === "object" && "stderr" in err && typeof err.stderr === "string" && err.stderr.trim()
            ? err.stderr.trim().split(/\r?\n/)[0]
            : err instanceof Error
              ? err.message
              : "Could not switch branch";
        throw new Error(detail);
      }

      bumpGitGeneration(workspace.canonicalDir);
      const { stdout: branchOut } = await execFileAsync(
        "git",
        ["rev-parse", "--abbrev-ref", "HEAD"],
        { cwd: repoRoot, timeout: 5_000 },
      );
      return { ok: true, branch: branchOut.trim() || cleanName };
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
    gitDetailsCache.clear();
    gitDetailsInFlight.clear();
    gitGenerationByPath.clear();
  });
}
