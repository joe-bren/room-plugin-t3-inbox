import { useMemo, useState, type ReactNode } from "react";
import * as ContextMenu from "@radix-ui/react-context-menu";
import { toast } from "sonner";
import {
  experimental_copyToClipboard as copyToClipboard,
  experimental_useThreadActions as useThreadActions,
  useRoomNavigate,
  useSdk,
  useSettings,
  type PluginSidebarThread,
  type PluginThreadActionTarget,
} from "@cloudroom-dev/plugin-sdk/app";
import { cn } from "@/lib/utils";
import { usePortalScopeProps } from "../lib/portal-scope";
import {
  AlarmClockOffIcon,
  ArchiveIcon,
  CheckIcon,
  ChevronRightIcon,
  CircleCheckIcon,
  ClockIcon,
  Columns2Icon,
  CopyIcon,
  FolderIcon,
  MailOpenIcon,
  PinIcon,
  PinOffIcon,
  RefreshCwIcon,
  SparklesIcon,
  SquarePenIcon,
  TagIcon,
  Trash2Icon,
  Undo2Icon,
} from "./lucide-icons";
import {
  canParkThread,
  isEffectiveSettled,
  isEffectiveSnoozed,
  isThreadWorking,
} from "./inbox-model";
import { resolveSnoozePresets } from "./snooze";
import type { ThreadLifecycleRecord } from "./shared";

function toActionTarget(thread: PluginSidebarThread): PluginThreadActionTarget {
  return {
    id: thread.id,
    projectId: thread.projectId,
    parentThreadId: thread.parentThreadId,
    archivedAt: thread.archivedAt,
    pinnedAt: thread.pinnedAt,
    sectionId: thread.sectionId,
    isUnread: thread.isUnread,
    status: thread.status,
    environment: thread.environment?.id
      ? { id: thread.environment.id, path: thread.environment.path }
      : null,
  };
}

const ITEM_CLASS =
  "group/item relative flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-xs text-popover-foreground outline-none select-none transition-colors hover:bg-accent hover:text-accent-foreground focus:bg-accent focus:text-accent-foreground data-[highlighted]:bg-accent data-[highlighted]:text-accent-foreground data-[disabled]:pointer-events-none data-[disabled]:opacity-45";

const ICON_CLASS =
  "size-3.5 shrink-0 text-muted-foreground transition-colors group-hover/item:text-accent-foreground group-data-[highlighted]/item:text-accent-foreground";

const SUB_TRIGGER_CLASS =
  "group/item relative flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-xs text-popover-foreground outline-none select-none transition-colors hover:bg-accent hover:text-accent-foreground focus:bg-accent focus:text-accent-foreground data-[highlighted]:bg-accent data-[highlighted]:text-accent-foreground data-[state=open]:bg-accent data-[state=open]:text-accent-foreground data-[disabled]:pointer-events-none data-[disabled]:opacity-45";

const CONTENT_CLASS =
  "z-50 max-h-[min(85vh,32rem)] min-w-52 overflow-y-auto rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-lg outline-none";

interface T3ThreadContextMenuProps {
  thread: PluginSidebarThread;
  projectName: string | null;
  record: ThreadLifecycleRecord | undefined;
  nowMs: number;
  disabled?: boolean;
  isScopedToProject: boolean;
  isRegeneratingTitle: boolean;
  onOpenChange?: (open: boolean) => void;
  onStartRename: () => void;
  onRegenerateTitle: () => void;
  onSettle: () => void;
  onUnsettle: () => void;
  onSetAutoSettleDisabled: (disabled: boolean) => void;
  onSnooze: (snoozedUntil: number) => void;
  onUnsnooze: () => void;
  onRequestCustomSnooze: () => void;
  onRequestEditIssues: () => void;
  onRequestEditProjectIcon: () => void;
  onToggleProjectScope: () => void;
  children: ReactNode;
}

export function T3ThreadContextMenu(props: T3ThreadContextMenuProps) {
  const { disabled, onOpenChange, children } = props;
  const [open, setOpen] = useState(false);

  if (disabled) {
    return <>{children}</>;
  }

  return (
    <ContextMenu.Root
      onOpenChange={(next) => {
        setOpen(next);
        onOpenChange?.(next);
      }}
    >
      <ContextMenu.Trigger asChild>{children}</ContextMenu.Trigger>
      {open ? <T3ThreadContextMenuContent {...props} /> : null}
    </ContextMenu.Root>
  );
}

/**
 * Mounted lazily only while the context menu is open, avoiding per-row hook overhead
 * (`useThreadActions` + snooze preset calculations) across hundreds of sidebar rows.
 */
function T3ThreadContextMenuContent({
  thread,
  projectName,
  record,
  nowMs,
  isScopedToProject,
  isRegeneratingTitle,
  onStartRename,
  onRegenerateTitle,
  onSettle,
  onUnsettle,
  onSetAutoSettleDisabled,
  onSnooze,
  onUnsnooze,
  onRequestCustomSnooze,
  onRequestEditIssues,
  onRequestEditProjectIcon,
  onToggleProjectScope,
}: T3ThreadContextMenuProps) {
  const sdk = useSdk();
  const navigate = useRoomNavigate();
  const { values: settingsValues } = useSettings();
  const portalScopeProps = usePortalScopeProps();
  const autoSettleHours =
    typeof settingsValues?.autoSettleHours === "number" ? settingsValues.autoSettleHours : 72;

  const actionTarget = useMemo(() => toActionTarget(thread), [thread]);
  const nativeActions = useThreadActions(actionTarget);
  const nativeDeleteAction = useMemo(
    () =>
      nativeActions.find(
        (entry) =>
          entry.key === "delete" ||
          entry.key.endsWith(":delete") ||
          entry.key.toLowerCase().includes("delete") ||
          entry.action.label.toLowerCase().startsWith("delete"),
      ),
    [nativeActions],
  );

  const settled = isEffectiveSettled(thread, record, { nowMs, autoSettleHours });
  const snoozed = isEffectiveSnoozed(thread, record, nowMs);
  const parkable = canParkThread(thread);
  const working = isThreadWorking(thread);
  const autoSettleDisabled = record?.autoSettleDisabled === true;
  const presets = useMemo(() => resolveSnoozePresets(new Date()), []);

  const copyValue = async (label: string, text: string) => {
    const ok = await copyToClipboard({ text });
    if (ok) toast.success(`Copied ${label}`);
    else toast.error(`Could not copy ${label}`);
  };

  return (
    <ContextMenu.Portal>
      <ContextMenu.Content
        {...portalScopeProps}
        className={CONTENT_CLASS}
        onContextMenu={(e) => e.stopPropagation()}
      >
        {/* 1. Pin / Unpin */}
        <ContextMenu.Item
          className={ITEM_CLASS}
          onSelect={() => {
            if (thread.isPinned) {
              void sdk.threads.unpin({ threadId: thread.id });
            } else {
              void sdk.threads.pin({ threadId: thread.id });
            }
          }}
        >
          {thread.isPinned ? (
            <>
              <PinOffIcon className={ICON_CLASS} />
              <span>Unpin thread</span>
            </>
          ) : (
            <>
              <PinIcon className={ICON_CLASS} />
              <span>Pin thread</span>
            </>
          )}
        </ContextMenu.Item>

        {/* 2. Settle / Un-settle */}
        {settled ? (
          <ContextMenu.Item className={ITEM_CLASS} onSelect={onUnsettle}>
            <Undo2Icon className={ICON_CLASS} />
            <span>Un-settle thread</span>
          </ContextMenu.Item>
        ) : (
          <ContextMenu.Item
            className={ITEM_CLASS}
            disabled={!parkable}
            onSelect={onSettle}
          >
            <CircleCheckIcon className={ICON_CLASS} />
            <span>Settle thread</span>
          </ContextMenu.Item>
        )}

        {/* 3. Snooze submenu / Wake */}
        {snoozed ? (
          <ContextMenu.Item className={ITEM_CLASS} onSelect={onUnsnooze}>
            <AlarmClockOffIcon className={ICON_CLASS} />
            <span>Wake thread</span>
          </ContextMenu.Item>
        ) : (
          <ContextMenu.Sub>
            <ContextMenu.SubTrigger className={SUB_TRIGGER_CLASS} disabled={!parkable}>
              <ClockIcon className={ICON_CLASS} />
              <span className="flex-1">Snooze</span>
              <ChevronRightIcon className="size-3 shrink-0 text-muted-foreground group-hover/item:text-accent-foreground group-data-[highlighted]/item:text-accent-foreground" />
            </ContextMenu.SubTrigger>
            <ContextMenu.Portal>
              <ContextMenu.SubContent
                {...portalScopeProps}
                className={cn(CONTENT_CLASS, "min-w-52")}
                sideOffset={4}
              >
                {presets.map((preset) => (
                  <ContextMenu.Item
                    key={preset.id}
                    className={cn(ITEM_CLASS, "justify-between gap-4")}
                    onSelect={() => {
                      const fresh = resolveSnoozePresets(new Date());
                      const picked = fresh.find((p) => p.id === preset.id) ?? preset;
                      onSnooze(picked.snoozedUntil);
                    }}
                  >
                    <span>{preset.label}</span>
                    {preset.whenLabel ? (
                      <span className="tabular-nums text-[11px] text-muted-foreground group-hover/item:text-accent-foreground/80 group-data-[highlighted]/item:text-accent-foreground/80">
                        {preset.whenLabel}
                      </span>
                    ) : null}
                  </ContextMenu.Item>
                ))}
                <ContextMenu.Separator className="my-1 h-px bg-border" />
                <ContextMenu.Item className={ITEM_CLASS} onSelect={onRequestCustomSnooze}>
                  <span>Custom…</span>
                </ContextMenu.Item>
              </ContextMenu.SubContent>
            </ContextMenu.Portal>
          </ContextMenu.Sub>
        )}

        <ContextMenu.Separator className="my-1 h-px bg-border" />

        {/* 4. Rename thread */}
        <ContextMenu.Item className={ITEM_CLASS} onSelect={onStartRename}>
          <SquarePenIcon className={ICON_CLASS} />
          <span>Rename thread</span>
        </ContextMenu.Item>

        {/* 5. Regenerate title */}
        <ContextMenu.Item
          className={ITEM_CLASS}
          disabled={isRegeneratingTitle}
          onSelect={onRegenerateTitle}
        >
          <RefreshCwIcon className={cn(ICON_CLASS, isRegeneratingTitle && "animate-spin")} />
          <span>{isRegeneratingTitle ? "Regenerating…" : "Regenerate title"}</span>
        </ContextMenu.Item>

        {/* 6. Mark unread / read */}
        <ContextMenu.Item
          className={ITEM_CLASS}
          onSelect={() => {
            if (thread.isUnread) {
              void sdk.threads.markRead({ threadId: thread.id });
            } else {
              void sdk.threads.markUnread({ threadId: thread.id });
            }
          }}
        >
          <MailOpenIcon className={ICON_CLASS} />
          <span>{thread.isUnread ? "Mark read" : "Mark unread"}</span>
        </ContextMenu.Item>

        {/* 7. Open in split */}
        <ContextMenu.Item
          className={ITEM_CLASS}
          onSelect={() => navigate.toThread(thread.id, { split: true })}
        >
          <Columns2Icon className={ICON_CLASS} />
          <span>Open in split</span>
        </ContextMenu.Item>

        <ContextMenu.Separator className="my-1 h-px bg-border" />

        {/* 8. Auto-settle behavior */}
        <ContextMenu.Sub>
          <ContextMenu.SubTrigger className={SUB_TRIGGER_CLASS}>
            <ClockIcon className={ICON_CLASS} />
            <span className="flex-1">Auto-settle</span>
            <ChevronRightIcon className="size-3 shrink-0 text-muted-foreground group-hover/item:text-accent-foreground group-data-[highlighted]/item:text-accent-foreground" />
          </ContextMenu.SubTrigger>
          <ContextMenu.Portal>
            <ContextMenu.SubContent
              {...portalScopeProps}
              className={cn(CONTENT_CLASS, "min-w-44")}
              sideOffset={4}
            >
              <ContextMenu.Item
                className={cn(ITEM_CLASS, "justify-between")}
                onSelect={() => onSetAutoSettleDisabled(false)}
              >
                <span>Follow settings</span>
                {!autoSettleDisabled ? <CheckIcon className="size-3.5 text-primary" /> : null}
              </ContextMenu.Item>
              <ContextMenu.Item
                className={cn(ITEM_CLASS, "justify-between")}
                onSelect={() => onSetAutoSettleDisabled(true)}
              >
                <span>Never</span>
                {autoSettleDisabled ? <CheckIcon className="size-3.5 text-primary" /> : null}
              </ContextMenu.Item>
            </ContextMenu.SubContent>
          </ContextMenu.Portal>
        </ContextMenu.Sub>

        {/* 9. Link issue */}
        <ContextMenu.Item className={ITEM_CLASS} onSelect={onRequestEditIssues}>
          <TagIcon className={ICON_CLASS} />
          <span>Link issue…</span>
        </ContextMenu.Item>

        {/* 10. Filter by project & Project icon */}
        {projectName ? (
          <>
            <ContextMenu.Item className={ITEM_CLASS} onSelect={onToggleProjectScope}>
              <FolderIcon className={ICON_CLASS} />
              <span className="truncate">
                {isScopedToProject ? "Show all projects" : `Filter by ${projectName}`}
              </span>
            </ContextMenu.Item>
            <ContextMenu.Item className={ITEM_CLASS} onSelect={onRequestEditProjectIcon}>
              <SparklesIcon className={ICON_CLASS} />
              <span>Project icon…</span>
            </ContextMenu.Item>
          </>
        ) : null}

        {/* 11. Copy submenu */}
        <ContextMenu.Sub>
          <ContextMenu.SubTrigger className={SUB_TRIGGER_CLASS}>
            <CopyIcon className={ICON_CLASS} />
            <span className="flex-1">Copy</span>
            <ChevronRightIcon className="size-3 shrink-0 text-muted-foreground group-hover/item:text-accent-foreground group-data-[highlighted]/item:text-accent-foreground" />
          </ContextMenu.SubTrigger>
          <ContextMenu.Portal>
            <ContextMenu.SubContent
              {...portalScopeProps}
              className={cn(CONTENT_CLASS, "min-w-40")}
              sideOffset={4}
            >
              {thread.environment?.branchName ? (
                <ContextMenu.Item
                  className={ITEM_CLASS}
                  onSelect={() => void copyValue("branch", thread.environment!.branchName!)}
                >
                  <span>Branch</span>
                </ContextMenu.Item>
              ) : null}
              {thread.environment?.path ? (
                <ContextMenu.Item
                  className={ITEM_CLASS}
                  onSelect={() => void copyValue("path", thread.environment!.path!)}
                >
                  <span>Path</span>
                </ContextMenu.Item>
              ) : null}
              <ContextMenu.Item
                className={ITEM_CLASS}
                onSelect={() => void copyValue("thread ID", thread.id)}
              >
                <span>Thread ID</span>
              </ContextMenu.Item>
            </ContextMenu.SubContent>
          </ContextMenu.Portal>
        </ContextMenu.Sub>

        <ContextMenu.Separator className="my-1 h-px bg-border" />

        {/* 12. Archive */}
        <ContextMenu.Item
          className={ITEM_CLASS}
          disabled={working}
          onSelect={() => {
            void sdk.threads
              .archive({ threadId: thread.id })
              .then(() => toast.success("Thread archived"))
              .catch((err) =>
                toast.error(err instanceof Error ? err.message : "Could not archive thread"),
              );
          }}
        >
          <ArchiveIcon className={ICON_CLASS} />
          <span>Archive thread</span>
        </ContextMenu.Item>

        {/* 13. Delete (uses native confirmation when available) */}
        {nativeDeleteAction ? (
          <ContextMenu.Item
            className={cn(
              ITEM_CLASS,
              "text-destructive hover:bg-destructive/12 hover:text-destructive focus:bg-destructive/12 focus:text-destructive data-[highlighted]:bg-destructive/12 data-[highlighted]:text-destructive",
            )}
            onSelect={() => {
              void nativeDeleteAction.action.run();
            }}
          >
            <Trash2Icon className="size-3.5 shrink-0" />
            <span>Delete</span>
          </ContextMenu.Item>
        ) : null}
      </ContextMenu.Content>
    </ContextMenu.Portal>
  );
}
