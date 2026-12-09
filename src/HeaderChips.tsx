import { useState } from "react";
import * as PopoverPrimitive from "@radix-ui/react-popover";
import {
  experimental_useSidebarThreads as useSidebarThreads,
  useRoomNavigate,
  type PluginSidebarThread,
  type PluginThreadHeaderActionProps,
} from "@cloudroom-dev/plugin-sdk/app";
import { cn } from "@/lib/utils";
import { usePortalScopeProps } from "../lib/portal-scope";
import { BotIcon, ChevronLeftIcon, CircleAlertIcon, CircleCheckIcon, CircleDashedIcon, MessageCircleQuestionIcon } from "./lucide-icons";
import { childrenOf, isThreadWorking, parentOf, threadDisplayTitle } from "./inbox-model";

export function ParentThreadChip({ threadId, isCompactViewport }: PluginThreadHeaderActionProps) {
  const { threads } = useSidebarThreads();
  const navigate = useRoomNavigate();
  const parent = parentOf(threads, threadId);
  if (!parent) return null;

  const title = threadDisplayTitle(parent);

  return (
    <button
      type="button"
      aria-label={`Back to parent thread: ${title}`}
      title={`Back to parent: ${title}`}
      onClick={() => navigate.toThread(parent.id)}
      className={cn(
        "flex h-7 max-w-48 cursor-pointer items-center gap-1 rounded-full border border-border px-2 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground",
        isCompactViewport && "px-1.5",
      )}
    >
      <ChevronLeftIcon className="size-3.5 shrink-0" />
      {isCompactViewport ? null : <span className="truncate">{title}</span>}
    </button>
  );
}

export function ChildThreadsChip({ threadId, isCompactViewport }: PluginThreadHeaderActionProps) {
  const { threads } = useSidebarThreads();
  const navigate = useRoomNavigate();
  const [open, setOpen] = useState(false);
  const portalScopeProps = usePortalScopeProps();

  const children = childrenOf(threads, threadId);
  if (children.length === 0) return null;

  const needsAttention = children.some(
    (child) => child.hasPendingInteraction || child.indicator === "waiting-for-input",
  );
  const runningCount = children.filter((child) => isThreadWorking(child)).length;

  const label = needsAttention
    ? "Subagent needs you"
    : runningCount > 0
      ? `${runningCount}/${children.length} working`
      : children.length === 1
        ? "1 subagent"
        : `${children.length} subagents`;

  return (
    <PopoverPrimitive.Root open={open} onOpenChange={setOpen}>
      <PopoverPrimitive.Trigger asChild>
        <button
          type="button"
          aria-label={`${children.length} linked child threads`}
          className={cn(
            "flex h-7 cursor-pointer items-center gap-1.5 rounded-full border px-2 text-xs transition-colors",
            needsAttention
              ? "border-amber-500/40 bg-amber-500/10 text-amber-600 dark:text-amber-300"
              : runningCount > 0
                ? "border-sky-500/40 bg-sky-500/10 text-sky-600 dark:text-sky-300"
                : "border-border text-muted-foreground hover:bg-accent hover:text-foreground",
            isCompactViewport && "px-1.5",
          )}
        >
          <BotIcon className={cn("size-3.5 shrink-0", runningCount > 0 && "animate-pulse")} />
          {isCompactViewport ? (
            <span className="tabular-nums">{children.length}</span>
          ) : (
            <span className="truncate font-medium">{label}</span>
          )}
        </button>
      </PopoverPrimitive.Trigger>
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content
          {...portalScopeProps}
          side="bottom"
          align="end"
          sideOffset={6}
          onContextMenu={(e) => e.stopPropagation()}
          className="z-50 w-72 rounded-xl border border-border bg-popover p-1.5 text-popover-foreground shadow-lg outline-none"
        >
          <div className="flex items-center justify-between px-2 py-1 text-xs font-medium text-muted-foreground">
            <span>Subagents &amp; child threads</span>
            <span className="tabular-nums">{children.length}</span>
          </div>
          <ul className="flex max-h-64 flex-col gap-0.5 overflow-y-auto">
            {children.map((child) => (
              <ChildThreadRow
                key={child.id}
                child={child}
                onSelect={(split) => {
                  setOpen(false);
                  navigate.toThread(child.id, { split });
                }}
              />
            ))}
          </ul>
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  );
}

export function ChildThreadRow({
  child,
  onSelect,
}: {
  child: PluginSidebarThread;
  onSelect: (split: boolean) => void;
}) {
  const working = isThreadWorking(child);
  const needsInput = child.hasPendingInteraction || child.indicator === "waiting-for-input";
  const failed = child.runtimeStatus === "error" || child.indicator === "unread-error";
  const done = child.isUnread || child.indicator === "unread-success";

  return (
    <li className="list-none">
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onSelect(e.metaKey || e.ctrlKey);
        }}
        className="flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors hover:bg-accent hover:text-accent-foreground"
      >
        <span className="shrink-0">
          {needsInput ? (
            <MessageCircleQuestionIcon className="size-3.5 text-indigo-600 dark:text-indigo-300" />
          ) : failed ? (
            <CircleAlertIcon className="size-3.5 text-destructive" />
          ) : working ? (
            <CircleDashedIcon className="size-3.5 animate-spin text-sky-600 dark:text-sky-400" />
          ) : done ? (
            <CircleCheckIcon className="size-3.5 text-emerald-600 dark:text-emerald-400" />
          ) : (
            <BotIcon className="size-3.5 text-muted-foreground" />
          )}
        </span>
        <span className="min-w-0 flex-1 truncate font-medium text-foreground">
          {threadDisplayTitle(child)}
        </span>
        <span className="shrink-0 text-[11px] text-muted-foreground">
          {needsInput
            ? "Input"
            : failed
              ? "Failed"
              : working
                ? "Working"
                : done
                  ? "Done"
                  : child.originKind ?? "child"}
        </span>
      </button>
    </li>
  );
}
