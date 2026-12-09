// Shared domain types & pure helpers used by both server.ts and frontend src/*.

export const PROJECT_ICON_COLOR_VALUES = [
  "gray",
  "red",
  "orange",
  "amber",
  "yellow",
  "lime",
  "green",
  "emerald",
  "teal",
  "cyan",
  "sky",
  "blue",
  "indigo",
  "violet",
  "purple",
  "fuchsia",
  "pink",
  "rose",
] as const;

export type ProjectIconColor = (typeof PROJECT_ICON_COLOR_VALUES)[number];

export type ProjectIconKind = "auto" | "emoji" | "icon" | "monogram" | "image";

export interface ProjectIconConfig {
  projectId: string;
  kind: ProjectIconKind;
  value: string;
  color: ProjectIconColor | null;
  updatedAt: number;
}

export interface ThreadLifecycleRecord {
  threadId: string;
  settledAt: number | null;
  snoozedUntil: number | null;
  snoozedAt: number | null;
  wokeAcknowledgedAt: number | null;
  workingStartedAt: number | null;
  lastCompletedAt: number | null;
  autoSettleDisabled: boolean;
}

export type ThreadIssueState = "open" | "in_progress" | "done" | "closed";
export type ThreadIssueTracker = "github" | "linear" | "jira" | "custom";

export interface ThreadIssueRecord {
  id: string;
  threadId: string;
  issueKey: string;
  title: string;
  url: string | null;
  state: ThreadIssueState;
  tracker: ThreadIssueTracker;
  source: "manual" | "detected";
  createdAt: number;
}

export type HostMachineKind = "laptop" | "desktop" | "cloud" | "server" | "linux";

export interface HostSummary {
  id: string;
  name: string;
  kind: HostMachineKind;
  isCloud: boolean;
  isLocal: boolean;
  status: "connected" | "disconnected";
  platform: string | null;
}

export interface ProjectFaviconInfo {
  projectId: string;
  dataUrl: string | null;
}

export interface SkillSummary {
  name: string;
  description: string;
  origin: "project" | "user" | "cloudroom";
}

export interface ProjectScriptRecord {
  id: string;
  projectId: string;
  name: string;
  command: string;
  createdAt: number;
}

export interface GitChangedFile {
  path: string;
  status: string;
  additions: number;
  deletions: number;
}

export interface ThreadGitDetails {
  isGitRepo: boolean;
  repoRoot: string | null;
  workspacePath: string | null;
  hostName: string | null;
  hostKind: HostMachineKind | null;
  isLocal: boolean;
  branch: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
  additions: number;
  deletions: number;
  dirtyCount: number;
  hasStagedChanges: boolean;
  files: readonly GitChangedFile[];
  checkedAt: number;
}

export interface SubagentTranscriptMessage {
  id: string;
  role: "user" | "assistant" | "system";
  text: string;
  createdAt: number;
}

export interface SubagentTranscript {
  id: string;
  title: string;
  status: string;
  runtimeStatus: string;
  providerId: string;
  model: string | null;
  error: string | null;
  messages: readonly SubagentTranscriptMessage[];
}

export type OpenInAppTarget = "vscode" | "cursor" | "finder" | "terminal";

export interface DesktopComputerEntry {
  handle: string;
  name: string;
  self: boolean;
  online: boolean;
}

/**
 * Deduplicate Cloudroom desktop computers the exact same way Cloudroom's built-in Switch Mac does:
 * keep all `self` and `online` entries, and drop offline entries whose name duplicates an online/self
 * or previously seen offline entry.
 */
export function dedupeDesktopComputers(
  list: readonly DesktopComputerEntry[],
): DesktopComputerEntry[] {
  const activeNames = new Set(list.filter((c) => c.self || c.online).map((c) => c.name));
  const seen = new Set(activeNames);
  return list.filter((c) => {
    if (c.self || c.online) return true;
    if (seen.has(c.name)) return false;
    seen.add(c.name);
    return true;
  });
}

export interface GitRefItem {
  name: string;
  isCurrent: boolean;
  isRemote: boolean;
  isWorktree: boolean;
  worktreePath: string | null;
}

export interface ChildAgentSummary {
  id: string;
  title: string;
  status: string;
  runtimeStatus: string;
  hasPendingInteraction: boolean;
  isUnread: boolean;
  isArchived: boolean;
  isHidden: boolean;
  providerId: string;
  createdAt: number;
  updatedAt: number;
}

/**
 * Parse `git worktree list --porcelain` into a map of short branch name -> canonical worktree path.
 */
export function parseGitWorktreePorcelain(output: string): Map<string, string> {
  const map = new Map<string, string>();
  let currentPath: string | null = null;
  for (const rawLine of output.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) {
      currentPath = null;
      continue;
    }
    if (line.startsWith("worktree ")) {
      currentPath = line.slice("worktree ".length).trim();
    } else if (line.startsWith("branch ") && currentPath) {
      const ref = line.slice("branch ".length).trim();
      const shortName = ref.startsWith("refs/heads/") ? ref.slice("refs/heads/".length) : ref;
      if (shortName) map.set(shortName, currentPath);
    }
  }
  return map;
}

/**
 * Parse `git for-each-ref --format=%(HEAD)%09%(refname)%09%(refname:short)` into sorted T3 branch refs.
 */
export function parseGitForEachRef(params: {
  forEachRefOutput: string;
  worktreeByBranch: ReadonlyMap<string, string>;
  currentRepoRoot: string;
}): GitRefItem[] {
  const refs: GitRefItem[] = [];
  const seen = new Set<string>();
  const cleanRoot = params.currentRepoRoot.replace(/\/+$/u, "");

  for (const rawLine of params.forEachRefOutput.split(/\r?\n/)) {
    if (!rawLine) continue;
    const parts = rawLine.split("\t");
    if (parts.length < 3) continue;
    const headMarker = parts[0]?.trim() ?? "";
    const fullRef = parts[1]?.trim() ?? "";
    const shortName = parts[2]?.trim() ?? "";
    if (!shortName || shortName === "HEAD" || shortName.endsWith("/HEAD")) continue;
    if (seen.has(shortName)) continue;
    seen.add(shortName);

    const isRemote = fullRef.startsWith("refs/remotes/");
    const isCurrent = !isRemote && headMarker === "*";
    const wtPath = !isRemote ? (params.worktreeByBranch.get(shortName) ?? null) : null;
    const cleanWt = wtPath ? wtPath.replace(/\/+$/u, "") : null;
    const isWorktree = Boolean(cleanWt && cleanWt !== cleanRoot);

    refs.push({
      name: shortName,
      isCurrent,
      isRemote,
      isWorktree,
      worktreePath: isWorktree ? wtPath : null,
    });
  }

  // Sort: current first, then secondary worktrees, then local branches, then remotes.
  refs.sort((a, b) => {
    const rank = (r: GitRefItem) => (r.isCurrent ? 0 : r.isWorktree ? 1 : !r.isRemote ? 2 : 3);
    const diff = rank(a) - rank(b);
    if (diff !== 0) return diff;
    return 0; // Preserve git committerdate recency order within each bucket.
  });

  return refs;
}

/**
 * Parse NUL-delimited (`-z`) `git status --porcelain=v1 -b -z` and `git diff --numstat -z`
 * into structured T3 git details. Handles renames, spaces, and non-ASCII filenames accurately.
 */
export function parseGitDetailsOutput(params: {
  porcelainBranchZOutput: string;
  numstatZOutput: string;
  repoRoot?: string | null;
  untrackedLineCounts?: ReadonlyMap<string, number>;
  checkedAt?: number;
}): ThreadGitDetails {
  const statusTokens = params.porcelainBranchZOutput.split("\0");
  let branch: string | null = null;
  let upstream: string | null = null;
  let ahead = 0;
  let behind = 0;
  let hasStagedChanges = false;

  const statusByPath = new Map<string, string>();

  for (let i = 0; i < statusTokens.length; i++) {
    const token = statusTokens[i];
    if (!token) continue;

    if (token.startsWith("## ")) {
      const header = token.slice(3).trim();
      if (header.startsWith("No commits yet on ")) {
        branch = header.slice("No commits yet on ".length).trim() || null;
      } else if (header.startsWith("Initial commit on ")) {
        branch = header.slice("Initial commit on ".length).trim() || null;
      } else if (header.startsWith("HEAD (no branch)")) {
        branch = "HEAD";
      } else {
        const bracketMatch = header.match(/\[([^\]]+)\]\s*$/);
        const branchPart = bracketMatch
          ? header.slice(0, bracketMatch.index).trim()
          : header;
        const [localBranch, remoteBranch] = branchPart.split("...");
        branch = localBranch?.trim() || null;
        upstream = remoteBranch?.trim() || null;
        if (bracketMatch?.[1]) {
          const aheadMatch = bracketMatch[1].match(/ahead\s+(\d+)/);
          const behindMatch = bracketMatch[1].match(/behind\s+(\d+)/);
          if (aheadMatch?.[1]) ahead = Number.parseInt(aheadMatch[1], 10) || 0;
          if (behindMatch?.[1]) behind = Number.parseInt(behindMatch[1], 10) || 0;
        }
      }
      continue;
    }

    if (token.length < 4) continue;
    const x = token[0] ?? " ";
    const y = token[1] ?? " ";
    const xy = `${x}${y}`;
    const filePath = token.slice(3);

    // In `git status --porcelain=v1 -z`, renames/copies emit `XY newPath\0oldPath\0`.
    if (x === "R" || x === "C" || y === "R" || y === "C") {
      i += 1; // Consume the following original path token.
    }

    if (!filePath) continue;
    if (x !== " " && x !== "?") {
      hasStagedChanges = true;
    }
    const status = xy === "??" ? "?" : xy.trim() || "M";
    statusByPath.set(filePath, status);
  }

  // In `git diff --numstat -z`:
  // - Normal file: `<add>\t<del>\t<path>\0`
  // - Rename/copy: `<add>\t<del>\t\0<oldPath>\0<newPath>\0`
  const statsByPath = new Map<string, { additions: number; deletions: number }>();
  const numstatTokens = params.numstatZOutput.split("\0");
  for (let i = 0; i < numstatTokens.length; i++) {
    const token = numstatTokens[i];
    if (!token) continue;
    const firstTab = token.indexOf("\t");
    if (firstTab < 0) continue;
    const secondTab = token.indexOf("\t", firstTab + 1);
    if (secondTab < 0) continue;

    const addStr = token.slice(0, firstTab);
    const delStr = token.slice(firstTab + 1, secondTab);
    const add = addStr === "-" ? 0 : Number.parseInt(addStr, 10) || 0;
    const del = delStr === "-" ? 0 : Number.parseInt(delStr, 10) || 0;
    let filePath = token.slice(secondTab + 1);

    if (filePath === "") {
      // Rename/copy entry: next two NUL-separated tokens are oldPath, then newPath.
      const newPath = numstatTokens[i + 2] ?? "";
      i += 2;
      filePath = newPath;
    }
    if (!filePath) continue;

    const prev = statsByPath.get(filePath);
    if (prev) {
      prev.additions += add;
      prev.deletions += del;
    } else {
      statsByPath.set(filePath, { additions: add, deletions: del });
    }
  }

  const allPaths = new Set<string>([...statusByPath.keys(), ...statsByPath.keys()]);
  const files: GitChangedFile[] = [];
  let totalAdditions = 0;
  let totalDeletions = 0;

  for (const filePath of allPaths) {
    const status = statusByPath.get(filePath) ?? "M";
    const diffStat = statsByPath.get(filePath);
    const untrackedAdds = status === "?" ? (params.untrackedLineCounts?.get(filePath) ?? 0) : 0;
    const additions = (diffStat?.additions ?? 0) + untrackedAdds;
    const deletions = diffStat?.deletions ?? 0;
    totalAdditions += additions;
    totalDeletions += deletions;
    files.push({ path: filePath, status, additions, deletions });
  }

  files.sort((a, b) => a.path.localeCompare(b.path));

  return {
    isGitRepo: true,
    repoRoot: params.repoRoot ?? null,
    workspacePath: params.repoRoot ?? null,
    hostName: null,
    hostKind: null,
    isLocal: true,
    branch,
    upstream,
    ahead,
    behind,
    additions: totalAdditions,
    deletions: totalDeletions,
    dirtyCount: files.length,
    hasStagedChanges,
    files: files.slice(0, 150),
    checkedAt: params.checkedAt ?? Date.now(),
  };
}

export interface DollarTriggerMatch {
  start: number;
  end: number;
  query: string;
}

/**
 * Detect an active trailing `$<query>` skill trigger in composer text.
 * - Matches `$` or `$addy` at start of string or after whitespace.
 * - Ignores pure numbers like `$50` so currency values don't open the skill menu.
 */
export function matchDollarSkillTrigger(text: string): DollarTriggerMatch | null {
  if (!text) return null;
  const match = text.match(/(?:^|[\s\n])\$([a-zA-Z0-9_:-]*)$/);
  if (!match) return null;
  const query = match[1] ?? "";
  if (query.length > 0 && /^\d+$/.test(query)) return null;
  const dollarIndex = text.lastIndexOf("$");
  if (dollarIndex < 0) return null;
  return {
    start: dollarIndex,
    end: text.length,
    query,
  };
}

export function rankAndFilterSkills(
  skills: readonly SkillSummary[],
  query: string,
): SkillSummary[] {
  const q = query.trim().toLowerCase();
  if (!q) return skills.slice(0, 40);

  const prefix: SkillSummary[] = [];
  const nameContains: SkillSummary[] = [];
  const descContains: SkillSummary[] = [];

  for (const skill of skills) {
    const nameLower = skill.name.toLowerCase();
    if (nameLower.startsWith(q)) {
      prefix.push(skill);
    } else if (nameLower.includes(q)) {
      nameContains.push(skill);
    } else if (skill.description.toLowerCase().includes(q)) {
      descContains.push(skill);
    }
  }
  return [...prefix, ...nameContains, ...descContains].slice(0, 40);
}

export const T3_INBOX_CHANNEL = "t3-inbox-state";

/**
 * Classify a Cloudroom host into T3's machine categories (Local vs Cloud vs Server/Linux).
 */
export function classifyHostMachine(host: {
  id: string;
  name: string;
  type?: string | null;
  machineProviderId?: string | null;
  platform?: string | null;
}): { kind: HostMachineKind; isCloud: boolean; isLocal: boolean } {
  const nameLower = host.name.toLowerCase();
  const providerLower = (host.machineProviderId ?? "").toLowerCase();

  const isCloud =
    host.type === "ephemeral" ||
    providerLower.includes("cloud") ||
    providerLower.includes("modal") ||
    providerLower.includes("sandbox") ||
    providerLower.includes("fly") ||
    providerLower.includes("e2b") ||
    nameLower.includes("cloud") ||
    nameLower.includes("sandbox");

  if (isCloud) {
    return { kind: "cloud", isCloud: true, isLocal: false };
  }

  const isRemoteSsh =
    providerLower.includes("ssh") ||
    providerLower.includes("remote") ||
    (host.machineProviderId !== null && host.machineProviderId !== undefined);

  if (isRemoteSsh) {
    return { kind: "server", isCloud: false, isLocal: false };
  }

  if (host.platform === "darwin") {
    const isDesktopMac =
      nameLower.includes("imac") ||
      nameLower.includes("studio") ||
      nameLower.includes("mini") ||
      nameLower.includes("mac pro");
    return {
      kind: isDesktopMac ? "desktop" : "laptop",
      isCloud: false,
      isLocal: true,
    };
  }

  if (host.platform === "linux" || host.platform === "wsl") {
    return { kind: "linux", isCloud: false, isLocal: true };
  }

  if (host.platform === "win32") {
    return { kind: "desktop", isCloud: false, isLocal: true };
  }

  return { kind: "laptop", isCloud: false, isLocal: true };
}

/**
 * Extract issue keys (e.g. ENG-123, LUM-42) from thread titles or branch names.
 * Avoids false positives like UTF-8, HTTP-2, SHA-256, ES-2022, V1-2, etc.
 */
const IGNORED_ISSUE_PREFIXES = new Set([
  "UTF",
  "HTTP",
  "HTTPS",
  "SHA",
  "MD",
  "ES",
  "CSS",
  "HTML",
  "JSON",
  "XML",
  "SQL",
  "API",
  "SDK",
  "CLI",
  "URL",
  "URI",
  "CPU",
  "GPU",
  "RAM",
  "SSD",
  "ISO",
  "RFC",
  "CVE",
  "AWS",
  "GCP",
  "EC",
  "S3",
  "PR",
  "MR",
  "T3",
  "V1",
  "V2",
  "V3",
  "H1",
  "H2",
  "H3",
  "O2",
  "CO",
]);

const ISSUE_KEY_REGEX = /\b([A-Z]{2,8})-(\d{1,6})\b/g;
const EMPTY_ISSUE_KEYS: readonly string[] = [];
const issueKeyCache = new Map<string, readonly string[]>();
const ISSUE_KEY_CACHE_MAX = 2048;

export function detectIssueKeysFromText(text: string | null | undefined): readonly string[] {
  if (!text) return EMPTY_ISSUE_KEYS;
  const cached = issueKeyCache.get(text);
  if (cached !== undefined) return cached;

  let keys: string[] | null = null;
  let seen: Set<string> | null = null;
  for (const match of text.matchAll(ISSUE_KEY_REGEX)) {
    const prefix = match[1];
    const num = match[2];
    if (!prefix || !num) continue;
    if (IGNORED_ISSUE_PREFIXES.has(prefix)) continue;
    const key = `${prefix}-${num}`;
    if (!seen) {
      seen = new Set([key]);
      keys = [key];
    } else if (!seen.has(key)) {
      seen.add(key);
      keys!.push(key);
    }
  }

  const result = keys ?? EMPTY_ISSUE_KEYS;
  if (issueKeyCache.size >= ISSUE_KEY_CACHE_MAX) {
    const firstKey = issueKeyCache.keys().next().value;
    if (firstKey !== undefined) issueKeyCache.delete(firstKey);
  }
  issueKeyCache.set(text, result);
  return result;
}
