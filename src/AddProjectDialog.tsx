import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { toast } from "sonner";
import { useRoomNavigate, useRpc, useSdk } from "@cloudroom-dev/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import type { t3InboxRpcContract } from "../server";
import {
  ArrowUpIcon,
  CloudIcon,
  FolderGit2Icon,
  FolderIcon,
  FolderPlusIcon,
  GlobeIcon,
  LaptopIcon,
  LinuxIcon,
  LockIcon,
  MonitorIcon,
  RefreshCwIcon,
  SearchIcon,
  ServerIcon,
} from "./lucide-icons";
import { PROJECT_EMOJIS, ProjectMark } from "./project-icon";
import type { HostSummary, ProjectIconColor, ProjectIconKind } from "./shared";

type AddProjectMode = "new" | "local" | "clone";

interface DirectoryEntry {
  name: string;
  path: string;
  kind: "directory" | "file";
  git?: "repo" | "worktree";
  projectId?: string;
}

interface GithubRepoItem {
  nameWithOwner: string;
  name: string;
  description: string | null;
  url: string;
  sshUrl: string | null;
  isPrivate: boolean;
  updatedAt: string | null;
}

function HostIcon({ kind, className }: { kind: HostSummary["kind"]; className?: string }) {
  switch (kind) {
    case "cloud":
      return <CloudIcon className={className} />;
    case "server":
      return <ServerIcon className={className} />;
    case "linux":
      return <LinuxIcon className={className} />;
    case "desktop":
      return <MonitorIcon className={className} />;
    case "laptop":
    default:
      return <LaptopIcon className={className} />;
  }
}

function deriveRepoFolderName(raw: string): string {
  const cleaned = raw.trim().replace(/\/+$/u, "").replace(/\.git$/iu, "");
  return cleaned.split(/[/:]/u).filter(Boolean).pop() ?? "";
}

function joinPath(parent: string, child: string): string {
  const cleanParent = parent.replace(/\/+$/u, "");
  const cleanChild = child.replace(/^\/+/u, "");
  if (!cleanParent) return cleanChild;
  if (!cleanChild) return cleanParent;
  return `${cleanParent}/${cleanChild}`;
}

/**
 * 1-to-1 T3 Code Add Project experience:
 * - New project (create folder + git init + optional GitHub repo + optional emoji icon)
 * - Local folder (live searchable directory browser + Git badges + native OS Finder picker)
 * - Git URL / GitHub repository (search your GitHub repos or paste URL → clone & add)
 */
export function AddProjectDialog({
  open,
  hosts,
  defaultProjectsRoot,
  onClose,
  onCreated,
  onSetProjectIcon,
  skipDefaultNavigate,
}: {
  open: boolean;
  hosts: readonly HostSummary[];
  defaultProjectsRoot: string;
  onClose: () => void;
  onCreated: (project: { projectId: string; name: string }) => void;
  onSetProjectIcon?: (
    projectId: string,
    next: { kind: ProjectIconKind; value: string; color: ProjectIconColor | null },
  ) => void;
  skipDefaultNavigate?: boolean;
}) {
  const rpc = useRpc<typeof t3InboxRpcContract>();
  const sdk = useSdk();
  const navigate = useRoomNavigate();

  const connectedHosts = useMemo(
    () => hosts.filter((h) => h.status === "connected"),
    [hosts],
  );
  const selectableHosts = connectedHosts.length > 0 ? connectedHosts : hosts;
  const defaultHost =
    selectableHosts.find((h) => h.isLocal) ?? selectableHosts[0] ?? null;

  const [mode, setMode] = useState<AddProjectMode>("new");
  const [hostId, setHostId] = useState<string>(defaultHost?.id ?? "");
  const effectiveHostId = hostId || defaultHost?.id || "";
  const activeHost = selectableHosts.find((h) => h.id === effectiveHostId) ?? defaultHost;

  // --- Mode 1: New Project ---
  const [newName, setNewName] = useState("");
  const [newParentDir, setNewParentDir] = useState(defaultProjectsRoot);
  const [initGit, setInitGit] = useState(true);
  const [createGithubRepo, setCreateGithubRepo] = useState(false);
  const [githubVisibility, setGithubVisibility] = useState<"private" | "public">("private");
  const [pickedEmoji, setPickedEmoji] = useState<string | null>(null);

  // --- Mode 2: Local Folder Browser ---
  const [browsePath, setBrowsePath] = useState(defaultProjectsRoot);
  const [pathInput, setPathInput] = useState(defaultProjectsRoot);
  const [browseSearch, setBrowseSearch] = useState("");
  const [debouncedBrowseSearch, setDebouncedBrowseSearch] = useState("");
  const [browseParent, setBrowseParent] = useState<string | null>(null);
  const [browseEntries, setBrowseEntries] = useState<DirectoryEntry[]>([]);
  const [browseLoading, setBrowseLoading] = useState(false);
  const [browseError, setBrowseError] = useState<string | null>(null);
  const [browseCurrentProjectId, setBrowseCurrentProjectId] = useState<string | undefined>(undefined);
  const didSeedDefaultRootRef = useRef(false);

  // --- Mode 3: Clone Git URL / GitHub ---
  const [repoUrl, setRepoUrl] = useState("");
  const [cloneDestOverride, setCloneDestOverride] = useState<string | null>(null);
  const [ghSearch, setGhSearch] = useState("");
  const [ghRepos, setGhRepos] = useState<GithubRepoItem[]>([]);
  const [ghLoading, setGhLoading] = useState(false);
  const [ghAvailable, setGhAvailable] = useState<boolean | null>(null);

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (defaultProjectsRoot && !didSeedDefaultRootRef.current) {
      didSeedDefaultRootRef.current = true;
      setNewParentDir((prev) => prev || defaultProjectsRoot);
      setBrowsePath((prev) => prev || defaultProjectsRoot);
      setPathInput((prev) => prev || defaultProjectsRoot);
    }
  }, [defaultProjectsRoot]);

  useEffect(() => {
    const id = setTimeout(() => setDebouncedBrowseSearch(browseSearch), 200);
    return () => clearTimeout(id);
  }, [browseSearch]);

  // Fetch directory entries when Local Folder mode is active.
  useEffect(() => {
    if (!open || mode !== "local" || !effectiveHostId) return;
    let cancelled = false;
    setBrowseLoading(true);
    setBrowseError(null);
    void sdk.hosts
      .directory({
        hostId: effectiveHostId,
        ...(browsePath ? { path: browsePath } : {}),
        ...(debouncedBrowseSearch.trim() ? { search: debouncedBrowseSearch.trim() } : {}),
      })
      .then((res) => {
        if (cancelled) return;
        setBrowsePath(res.directory);
        setPathInput(res.directory);
        setBrowseParent(res.parent);
        setBrowseCurrentProjectId(res.projectId);
        const dirs = res.entries
          .filter((e) => e.kind === "directory")
          .sort((a, b) => {
            const aGit = a.git ? 0 : 1;
            const bGit = b.git ? 0 : 1;
            return aGit - bGit || a.name.localeCompare(b.name);
          });
        setBrowseEntries(dirs);
      })
      .catch((err) => {
        if (cancelled) return;
        setBrowseError(err instanceof Error ? err.message : "Could not browse directory");
      })
      .finally(() => {
        if (!cancelled) setBrowseLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, mode, effectiveHostId, browsePath, debouncedBrowseSearch, sdk]);

  // Fetch user's GitHub repos when Clone mode is opened.
  useEffect(() => {
    if (!open || mode !== "clone" || ghAvailable !== null) return;
    let cancelled = false;
    setGhLoading(true);
    void rpc
      .call("listGithubRepos", {})
      .then((res) => {
        if (cancelled) return;
        setGhAvailable(res.available);
        setGhRepos(res.repos);
      })
      .catch(() => {
        if (!cancelled) setGhAvailable(false);
      })
      .finally(() => {
        if (!cancelled) setGhLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, mode, ghAvailable, rpc]);

  const filteredGhRepos = useMemo(() => {
    const q = ghSearch.trim().toLowerCase();
    if (!q) return ghRepos.slice(0, 30);
    return ghRepos
      .filter(
        (r) =>
          r.nameWithOwner.toLowerCase().includes(q) ||
          (r.description ?? "").toLowerCase().includes(q),
      )
      .slice(0, 30);
  }, [ghRepos, ghSearch]);

  const newPathPreview = useMemo(() => {
    const clean = newName.trim().replace(/[\\/]+/gu, "-");
    return clean ? joinPath(newParentDir || defaultProjectsRoot, clean) : newParentDir || defaultProjectsRoot;
  }, [newName, newParentDir, defaultProjectsRoot]);

  const cloneDestination = useMemo(() => {
    if (cloneDestOverride !== null) return cloneDestOverride;
    const repoName = deriveRepoFolderName(repoUrl);
    if (!repoName) return defaultProjectsRoot;
    return joinPath(defaultProjectsRoot, repoName);
  }, [cloneDestOverride, repoUrl, defaultProjectsRoot]);

  const finishSuccess = (projectId: string, name: string) => {
    if (pickedEmoji && onSetProjectIcon) {
      onSetProjectIcon(projectId, { kind: "emoji", value: pickedEmoji, color: null });
    }
    toast.success(`Added project “${name}”`);
    onCreated({ projectId, name });
    onClose();
    if (!skipDefaultNavigate) {
      navigate.toCompose({ projectId, focusPrompt: true });
    }
  };

  const handleCreateNew = async (e: FormEvent) => {
    e.preventDefault();
    if (!effectiveHostId || !newName.trim() || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      const created = await rpc.call("createNewProject", {
        hostId: effectiveHostId,
        name: newName.trim(),
        parentDir: (newParentDir || defaultProjectsRoot).trim(),
        initGit,
        createGithubRepo: initGit && createGithubRepo,
        githubVisibility,
      });
      finishSuccess(created.projectId, created.name);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create project");
    } finally {
      setSubmitting(false);
    }
  };

  const handleAddLocalFolder = async (folderPath: string, folderName?: string) => {
    if (!effectiveHostId || !folderPath.trim() || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      const cleanPath = folderPath.trim().replace(/\/+$/u, "");
      const derivedName = folderName?.trim() || cleanPath.split("/").filter(Boolean).pop() || "Project";
      const created = await sdk.projects.create({
        name: derivedName,
        source: {
          type: "local_path",
          hostId: effectiveHostId,
          path: cleanPath,
        },
      });
      finishSuccess(created.id, created.name);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not add folder");
    } finally {
      setSubmitting(false);
    }
  };

  const handlePickNativeFolder = async () => {
    if (!effectiveHostId || submitting) return;
    setError(null);
    try {
      const res = await sdk.hosts.pickFolder({
        hostId: effectiveHostId,
        clientHostId: effectiveHostId,
      });
      if (res.path) {
        await handleAddLocalFolder(res.path);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Native folder picker unavailable");
    }
  };

  const handleCloneRepo = async (e: FormEvent) => {
    e.preventDefault();
    if (!effectiveHostId || !repoUrl.trim() || !cloneDestination.trim() || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      const created = await rpc.call("cloneProject", {
        hostId: effectiveHostId,
        repoUrl: repoUrl.trim(),
        destinationPath: cloneDestination.trim(),
      });
      finishSuccess(created.projectId, created.name);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not clone repository");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base">
            <FolderPlusIcon className="size-4 text-muted-foreground" />
            <span>Add project</span>
          </DialogTitle>
          <DialogDescription>
            Create a new repository, open a local folder, or clone from GitHub / Git URL.
          </DialogDescription>
        </DialogHeader>

        {/* Machine picker when multiple hosts exist */}
        {selectableHosts.length > 1 ? (
          <div className="flex items-center gap-2 text-xs">
            <span className="shrink-0 font-medium text-muted-foreground">Machine</span>
            <select
              value={effectiveHostId}
              onChange={(e) => {
                setHostId(e.target.value);
                setBrowsePath("");
                setPathInput("");
                setBrowseSearch("");
                setDebouncedBrowseSearch("");
                setBrowseEntries([]);
                setBrowseError(null);
              }}
              className="h-8 flex-1 rounded-md border border-input bg-background px-2 text-xs text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {selectableHosts.map((h) => (
                <option key={h.id} value={h.id}>
                  {h.isCloud ? "Cloud" : "Local"} · {h.name}
                </option>
              ))}
            </select>
          </div>
        ) : activeHost ? (
          <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <HostIcon kind={activeHost.kind} className="size-3.5" />
            <span>
              {activeHost.isCloud ? "Cloud" : "Local"} · {activeHost.name}
            </span>
          </div>
        ) : null}

        {/* T3 3-way source selector */}
        <div className="grid grid-cols-3 gap-1 rounded-lg bg-muted p-1 text-xs">
          {(
            [
              { id: "new", label: "New project", Icon: FolderGit2Icon },
              { id: "local", label: "Local folder", Icon: FolderIcon },
              { id: "clone", label: "Git / GitHub", Icon: GlobeIcon },
            ] as const
          ).map(({ id, label, Icon }) => (
            <button
              key={id}
              type="button"
              onClick={() => {
                setMode(id);
                setError(null);
              }}
              className={cn(
                "flex cursor-pointer items-center justify-center gap-1.5 rounded-md px-2 py-1.5 font-medium transition-colors",
                mode === id
                  ? "bg-background text-foreground shadow-xs"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              <Icon className="size-3.5" />
              <span>{label}</span>
            </button>
          ))}
        </div>

        {/* MODE 1: New Project */}
        {mode === "new" ? (
          <form onSubmit={handleCreateNew} className="flex flex-col gap-3">
            <div className="flex items-center gap-2.5 rounded-lg border border-border bg-muted/25 px-3 py-2">
              <ProjectMark
                projectName={newName.trim() || "New project"}
                iconConfig={
                  pickedEmoji
                    ? { projectId: "new", kind: "emoji", value: pickedEmoji, color: null, updatedAt: 0 }
                    : null
                }
                className="size-6"
              />
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm font-medium text-foreground">
                  {newName.trim() || "New project"}
                </div>
                <div className="truncate font-mono text-[11px] text-muted-foreground">
                  Creates {newPathPreview}
                </div>
              </div>
            </div>

            <label className="flex flex-col gap-1 text-xs font-medium">
              <span>Project name</span>
              <Input
                autoFocus
                required
                value={newName}
                onChange={(e) => {
                  setNewName(e.target.value);
                  setError(null);
                }}
                placeholder="my-awesome-app"
                className="h-9 text-sm"
              />
            </label>

            <label className="flex flex-col gap-1 text-xs font-medium">
              <span>Parent folder</span>
              <Input
                value={newParentDir}
                onChange={(e) => setNewParentDir(e.target.value)}
                placeholder="~/Repositories"
                className="h-8 font-mono text-xs"
              />
            </label>

            <div className="flex flex-col gap-2 rounded-lg border border-border/70 p-2.5 text-xs">
              <label className="flex cursor-pointer items-center gap-2">
                <Checkbox
                  checked={initGit}
                  onCheckedChange={(v) => setInitGit(v === true)}
                />
                <span>Initialize Git repository (git init -b main)</span>
              </label>

              {initGit ? (
                <div className="flex items-center justify-between gap-2 pl-5">
                  <label className="flex cursor-pointer items-center gap-2">
                    <Checkbox
                      checked={createGithubRepo}
                      onCheckedChange={(v) => setCreateGithubRepo(v === true)}
                    />
                    <span>Also create GitHub repo</span>
                  </label>
                  {createGithubRepo ? (
                    <select
                      value={githubVisibility}
                      onChange={(e) => setGithubVisibility(e.target.value as "private" | "public")}
                      className="h-7 rounded border border-input bg-background px-2 text-xs"
                    >
                      <option value="private">Private</option>
                      <option value="public">Public</option>
                    </select>
                  ) : null}
                </div>
              ) : null}
            </div>

            <div className="flex flex-col gap-1">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-muted-foreground">Optional icon / emoji</span>
                {pickedEmoji ? (
                  <button
                    type="button"
                    onClick={() => setPickedEmoji(null)}
                    className="cursor-pointer text-[11px] text-muted-foreground hover:text-foreground"
                  >
                    Use auto monogram
                  </button>
                ) : null}
              </div>
              <div className="flex flex-wrap gap-1">
                {PROJECT_EMOJIS.slice(0, 14).map((emoji) => (
                  <button
                    key={emoji}
                    type="button"
                    onClick={() => setPickedEmoji((prev) => (prev === emoji ? null : emoji))}
                    className={cn(
                      "flex size-7 cursor-pointer items-center justify-center rounded-md text-sm transition-colors hover:bg-accent",
                      pickedEmoji === emoji && "bg-accent ring-1 ring-primary",
                    )}
                  >
                    {emoji}
                  </button>
                ))}
              </div>
            </div>

            {error ? (
              <p role="alert" className="text-xs text-destructive">
                {error}
              </p>
            ) : null}

            <DialogFooter>
              <Button type="button" variant="outline" size="sm" onClick={onClose}>
                Cancel
              </Button>
              <Button type="submit" size="sm" disabled={submitting || !newName.trim() || !effectiveHostId}>
                {submitting ? "Creating…" : "Create project"}
              </Button>
            </DialogFooter>
          </form>
        ) : null}

        {/* MODE 2: Local Folder Browser */}
        {mode === "local" ? (
          <div className="flex flex-col gap-2.5">
            <div className="flex items-center gap-1.5">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={!browseParent || browseLoading}
                onClick={() => browseParent && setBrowsePath(browseParent)}
                aria-label="Parent folder"
                className="h-8 px-2"
              >
                <ArrowUpIcon className="size-3.5" />
              </Button>
              <Input
                value={pathInput}
                onChange={(e) => setPathInput(e.target.value)}
                onBlur={() => {
                  const trimmed = pathInput.trim();
                  if (trimmed && trimmed !== browsePath) setBrowsePath(trimmed);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    const trimmed = pathInput.trim();
                    if (trimmed) setBrowsePath(trimmed);
                  }
                }}
                placeholder="/Users/..."
                className="h-8 flex-1 font-mono text-xs"
              />
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => void handlePickNativeFolder()}
                className="h-8 shrink-0 text-xs"
              >
                Finder…
              </Button>
            </div>

            <div className="relative">
              <SearchIcon className="pointer-events-none absolute top-2 left-2.5 size-3.5 text-muted-foreground" />
              <Input
                value={browseSearch}
                onChange={(e) => setBrowseSearch(e.target.value)}
                placeholder="Filter folders…"
                className="h-8 pl-8 text-xs"
              />
            </div>

            <div className="max-h-56 overflow-y-auto rounded-lg border border-border">
              {browseLoading ? (
                <div className="flex items-center justify-center gap-2 py-8 text-xs text-muted-foreground">
                  <RefreshCwIcon className="size-3.5 animate-spin" />
                  <span>Loading folders…</span>
                </div>
              ) : browseError ? (
                <div className="p-4 text-center text-xs text-destructive">{browseError}</div>
              ) : browseEntries.length === 0 ? (
                <div className="p-6 text-center text-xs text-muted-foreground">
                  No subfolders here.
                </div>
              ) : (
                <ul className="divide-y divide-border/50">
                  {browseEntries.map((entry) => (
                    <li
                      key={entry.path}
                      className="flex items-center gap-2 px-2.5 py-1.5 text-xs hover:bg-accent/60"
                    >
                      <button
                        type="button"
                        onClick={() => {
                          setBrowsePath(entry.path);
                          setBrowseSearch("");
                        }}
                        className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left"
                      >
                        {entry.git ? (
                          <FolderGit2Icon className="size-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                        ) : (
                          <FolderIcon className="size-3.5 shrink-0 text-muted-foreground" />
                        )}
                        <span className="truncate font-medium text-foreground">{entry.name}</span>
                        {entry.git ? (
                          <span className="shrink-0 rounded bg-emerald-500/10 px-1 py-0.5 font-mono text-[10px] text-emerald-600 dark:text-emerald-400">
                            {entry.git}
                          </span>
                        ) : null}
                      </button>
                      {entry.projectId ? (
                        <span className="shrink-0 text-[11px] text-muted-foreground">Added</span>
                      ) : (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          disabled={submitting}
                          onClick={() => void handleAddLocalFolder(entry.path, entry.name)}
                          className="h-6 px-2 text-[11px]"
                        >
                          Add
                        </Button>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </div>

            {error ? (
              <p role="alert" className="text-xs text-destructive">
                {error}
              </p>
            ) : null}

            <DialogFooter className="flex items-center justify-between sm:justify-between">
              <span className="max-w-56 truncate font-mono text-[11px] text-muted-foreground">
                {browsePath}
              </span>
              <div className="flex items-center gap-2">
                <Button type="button" variant="outline" size="sm" onClick={onClose}>
                  Cancel
                </Button>
                <Button
                  type="button"
                  size="sm"
                  disabled={submitting || !browsePath || Boolean(browseCurrentProjectId)}
                  onClick={() => void handleAddLocalFolder(browsePath)}
                >
                  {browseCurrentProjectId ? "Already added" : submitting ? "Adding…" : "Add current folder"}
                </Button>
              </div>
            </DialogFooter>
          </div>
        ) : null}

        {/* MODE 3: Clone Git URL / GitHub Repo */}
        {mode === "clone" ? (
          <form onSubmit={handleCloneRepo} className="flex flex-col gap-3">
            <label className="flex flex-col gap-1 text-xs font-medium">
              <span>Repository URL or owner/repo</span>
              <Input
                autoFocus
                required
                value={repoUrl}
                onChange={(e) => {
                  setRepoUrl(e.target.value);
                  setCloneDestOverride(null);
                  setError(null);
                }}
                placeholder="https://github.com/owner/repo.git or owner/repo"
                className="h-9 font-mono text-xs"
              />
            </label>

            <label className="flex flex-col gap-1 text-xs font-medium">
              <span>Clone into</span>
              <Input
                value={cloneDestination}
                onChange={(e) => setCloneDestOverride(e.target.value)}
                placeholder="~/Repositories/repo"
                className="h-8 font-mono text-xs"
              />
            </label>

            {ghAvailable !== false ? (
              <div className="flex flex-col gap-1.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium text-muted-foreground">Your GitHub repositories</span>
                  {ghLoading ? <RefreshCwIcon className="size-3 animate-spin text-muted-foreground" /> : null}
                </div>
                <Input
                  value={ghSearch}
                  onChange={(e) => setGhSearch(e.target.value)}
                  placeholder="Search your GitHub repos…"
                  className="h-7 text-xs"
                />
                <div className="max-h-40 overflow-y-auto rounded-lg border border-border">
                  {ghLoading ? (
                    <div className="p-4 text-center text-xs text-muted-foreground">
                      Loading GitHub repos…
                    </div>
                  ) : filteredGhRepos.length === 0 ? (
                    <div className="p-4 text-center text-xs text-muted-foreground">
                      No matching repositories.
                    </div>
                  ) : (
                    <ul className="divide-y divide-border/50">
                      {filteredGhRepos.map((repo) => (
                        <li key={repo.nameWithOwner}>
                          <button
                            type="button"
                            onClick={() => {
                              setRepoUrl(repo.url);
                              setCloneDestOverride(null);
                            }}
                            className={cn(
                              "flex w-full cursor-pointer items-center gap-2 px-2.5 py-1.5 text-left text-xs transition-colors hover:bg-accent",
                              repoUrl === repo.url && "bg-accent",
                            )}
                          >
                            {repo.isPrivate ? (
                              <LockIcon className="size-3 shrink-0 text-muted-foreground" />
                            ) : (
                              <GlobeIcon className="size-3 shrink-0 text-muted-foreground" />
                            )}
                            <span className="min-w-0 flex-1 truncate font-medium">
                              {repo.nameWithOwner}
                            </span>
                            {repo.description ? (
                              <span className="max-w-36 truncate text-[11px] text-muted-foreground">
                                {repo.description}
                              </span>
                            ) : null}
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>
            ) : null}

            {error ? (
              <p role="alert" className="text-xs text-destructive">
                {error}
              </p>
            ) : null}

            <DialogFooter>
              <Button type="button" variant="outline" size="sm" onClick={onClose}>
                Cancel
              </Button>
              <Button
                type="submit"
                size="sm"
                disabled={submitting || !repoUrl.trim() || !cloneDestination.trim() || !effectiveHostId}
              >
                {submitting ? "Cloning…" : "Clone & add project"}
              </Button>
            </DialogFooter>
          </form>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
