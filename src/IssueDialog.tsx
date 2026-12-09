import { useState, type FormEvent } from "react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { CircleCheckIcon, CircleDotIcon, CircleSlashIcon, ExternalLinkIcon, XIcon } from "./lucide-icons";
import type { ThreadIssueRecord, ThreadIssueState, ThreadIssueTracker } from "./shared";

export function IssueDialog({
  open,
  threadTitle,
  issues,
  onClose,
  onAttach,
  onUpdateState,
  onRemove,
  onOpenUrl,
}: {
  open: boolean;
  threadTitle: string;
  issues: readonly ThreadIssueRecord[];
  onClose: () => void;
  onAttach: (input: {
    issueKey: string;
    title: string;
    url: string | null;
    state: ThreadIssueState;
    tracker: ThreadIssueTracker;
  }) => Promise<void>;
  onUpdateState: (id: string, state: ThreadIssueState) => void;
  onRemove: (id: string) => void;
  onOpenUrl: (url: string) => void;
}) {
  const [issueKey, setIssueKey] = useState("");
  const [title, setTitle] = useState("");
  const [url, setUrl] = useState("");
  const [tracker, setTracker] = useState<ThreadIssueTracker>("linear");
  const [busy, setBusy] = useState(false);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    const cleanKey = issueKey.trim();
    const cleanTitle = title.trim() || cleanKey;
    if (!cleanKey || busy) return;
    setBusy(true);
    try {
      await onAttach({
        issueKey: cleanKey,
        title: cleanTitle,
        url: url.trim() || null,
        state: "open",
        tracker,
      });
      setIssueKey("");
      setTitle("");
      setUrl("");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Linked issues</DialogTitle>
          <DialogDescription className="truncate">
            Issues attached to “{threadTitle}”.
          </DialogDescription>
        </DialogHeader>

        {issues.length > 0 ? (
          <ul className="flex max-h-48 flex-col gap-1.5 overflow-y-auto">
            {issues.map((issue) => (
              <li
                key={issue.id}
                className="flex items-center gap-2 rounded-md border border-border bg-muted/30 px-2.5 py-1.5 text-xs"
              >
                <button
                  type="button"
                  title="Cycle issue state"
                  onClick={() => {
                    const order: ThreadIssueState[] = ["open", "in_progress", "done", "closed"];
                    const next = order[(order.indexOf(issue.state) + 1) % order.length]!;
                    onUpdateState(issue.id, next);
                  }}
                  className="shrink-0 cursor-pointer"
                >
                  <IssueStateIcon state={issue.state} className="size-3.5" />
                </button>
                <span className="shrink-0 font-mono font-medium text-foreground">
                  {issue.issueKey}
                </span>
                <span className="min-w-0 flex-1 truncate text-muted-foreground">
                  {issue.title}
                </span>
                {issue.url ? (
                  <button
                    type="button"
                    aria-label={`Open ${issue.issueKey}`}
                    onClick={() => onOpenUrl(issue.url!)}
                    className="shrink-0 rounded p-0.5 text-muted-foreground hover:text-foreground"
                  >
                    <ExternalLinkIcon className="size-3.5" />
                  </button>
                ) : null}
                {issue.source === "manual" ? (
                  <button
                    type="button"
                    aria-label={`Unlink ${issue.issueKey}`}
                    onClick={() => onRemove(issue.id)}
                    className="shrink-0 rounded p-0.5 text-muted-foreground hover:text-destructive"
                  >
                    <XIcon className="size-3.5" />
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        ) : null}

        <form onSubmit={handleSubmit} className="flex flex-col gap-2.5 pt-1">
          <div className="grid grid-cols-2 gap-2">
            <Input
              value={issueKey}
              onChange={(e) => setIssueKey(e.target.value)}
              placeholder="Key (e.g. ENG-42 or #18)"
              className="h-8 text-xs"
              required
            />
            <select
              value={tracker}
              onChange={(e) => setTracker(e.target.value as ThreadIssueTracker)}
              className="h-8 rounded-md border border-input bg-background px-2 text-xs text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <option value="linear">Linear</option>
              <option value="github">GitHub</option>
              <option value="jira">Jira</option>
              <option value="custom">Custom</option>
            </select>
          </div>
          <Input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Issue title (optional)"
            className="h-8 text-xs"
          />
          <Input
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="Issue URL (optional, https://…)"
            type="url"
            className="h-8 text-xs"
          />
          <DialogFooter>
            <Button type="button" variant="outline" size="sm" onClick={onClose}>
              Done
            </Button>
            <Button type="submit" size="sm" disabled={busy || !issueKey.trim()}>
              Link issue
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function IssueStateIcon({
  state,
  className,
}: {
  state: ThreadIssueState;
  className?: string;
}) {
  if (state === "done") {
    return (
      <CircleCheckIcon
        className={cn("text-violet-600 dark:text-violet-300/90", className)}
      />
    );
  }
  if (state === "closed") {
    return (
      <CircleSlashIcon
        className={cn("text-zinc-500 dark:text-zinc-400/80", className)}
      />
    );
  }
  if (state === "in_progress") {
    return (
      <CircleDotIcon
        className={cn("text-amber-600 dark:text-amber-300/90", className)}
      />
    );
  }
  return (
    <CircleDotIcon
      className={cn("text-emerald-600 dark:text-emerald-300/90", className)}
    />
  );
}
