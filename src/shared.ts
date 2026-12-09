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
