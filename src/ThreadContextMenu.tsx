import { useMemo, type ReactNode } from "react";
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
  "relative flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-xs outline-none select-none data-[highlighted]:bg-accent data-[highlighted]:text-accent-foreground data-[disabled]:pointer-events-none data-[disabled]:opacity-45";

const SUB_TRIGGER_CLASS =
  "relative flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-xs outline-none select-none data-[highlighted]:bg-accent data-[highlighted]:text-accent-foreground data-[state=open]:bg-accent data-[disabled]:pointer-events-none data-[disabled]:opacity-45";

const CONTENT_CLASS =
  "z-50 min-w-52 rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-lg outline-none";

export function T3ThreadContextMenu({
  thread,
  projectName,
  record,
  nowMs,
  disabled,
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
  children,
}: {
  thread: PluginSidebarThread;
  projectName: string | null;
  record: ThreadLifecycleRecord | undefined;
  nowMs: number;
  disabled?: boolean;
  isScopedToProject: boolean;
  isRegeneratingTitle: boolean;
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
}) {
  const sdk = useSdk();
  const navigate = useRoomNavigate();
  const { values: settingsValues } = useSettings();
  const autoSettleHours =
    typeof settingsValues?.autoSettleHours === "number" ? settingsValues.autoSettleHours : 72;

  // Bind Cloudroom's native actions so Delete uses the host's recursive child-count confirmation!
  const actionTarget = useMemo(() => toActionTarget(thread), [thread]);
  const nativeActions = useThreadActions(actionTarget);
  const nativeDeleteAction = useMemo(
    () =>
      nativeActions.find(
        (entry) =>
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
  const presets = useMemo(() => resolveSnoozePresets(new Date(nowMs)), [nowMs]);

  const copyValue = async (label: string, text: string) => {
    const ok = await copyToClipboard({ text });
    if (ok) toast.success(`Copied ${label}`);
    else toast.error(`Could not copy ${label}`);
  };

  if (disabled) {
    return <>{children}</>;
  }

  return (
    <ContextMenu.Root>
      <ContextMenu.Trigger asChild>{children}</ContextMenu.Trigger>
      <ContextMenu.Portal>
        <ContextMenu.Content className={CONTENT_CLASS}>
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
                <PinOffIcon className="size-3.5 text-muted-foreground" />
                <span>Unpin thread</span>
              </>
            ) : (
              <>
                <PinIcon className="size-3.5 text-muted-foreground" />
                <span>Pin thread</span>
              </>
            )}
          </ContextMenu.Item>

          {/* 2. Settle / Un-settle */}
          {settled ? (
            <ContextMenu.Item className={ITEM_CLASS} onSelect={onUnsettle}>
              <Undo2Icon className="size-3.5 text-muted-foreground" />
              <span>Un-settle thread</span>
            </ContextMenu.Item>
          ) : (
            <ContextMenu.Item
              className={ITEM_CLASS}
              disabled={!parkable}
              onSelect={onSettle}
            >
              <CircleCheckIcon className="size-3.5 text-muted-foreground" />
              <span>Settle thread</span>
            </ContextMenu.Item>
          )}

          {/* 3. Snooze submenu / Wake */}
          {snoozed ? (
            <ContextMenu.Item className={ITEM_CLASS} onSelect={onUnsnooze}>
              <AlarmClockOffIcon className="size-3.5 text-muted-foreground" />
              <span>Wake thread</span>
            </ContextMenu.Item>
          ) : (
            <ContextMenu.Sub>
              <ContextMenu.SubTrigger className={SUB_TRIGGER_CLASS} disabled={!parkable}>
                <ClockIcon className="size-3.5 text-muted-foreground" />
                <span className="flex-1">Snooze</span>
                <ChevronRightIcon className="size-3 text-muted-foreground" />
              </ContextMenu.SubTrigger>
              <ContextMenu.Portal>
                <ContextMenu.SubContent className={cn(CONTENT_CLASS, "min-w-52")} sideOffset={4}>
                  {presets.map((preset) => (
                    <ContextMenu.Item
                      key={preset.id}
                      className={cn(ITEM_CLASS, "justify-between gap-4")}
                      onSelect={() => {
                        const fresh = resolveSnoozePresets(new Date());
                        const picked =
                          fresh.find((p) => p.id === preset.id) ?? preset;
                        onSnooze(picked.snoozedUntil);
                      }}
                    >
                      <span>{preset.label}</span>
                      {preset.whenLabel ? (
                        <span className="tabular-nums text-[11px] text-muted-foreground">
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
            <SquarePenIcon className="size-3.5 text-muted-foreground" />
            <span>Rename thread</span>
          </ContextMenu.Item>

          {/* 5. Regenerate title */}
          <ContextMenu.Item
            className={ITEM_CLASS}
            disabled={isRegeneratingTitle}
            onSelect={onRegenerateTitle}
          >
            <RefreshCwIcon
              className={cn(
                "size-3.5 text-muted-foreground",
                isRegeneratingTitle && "animate-spin",
              )}
            />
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
            <MailOpenIcon className="size-3.5 text-muted-foreground" />
            <span>{thread.isUnread ? "Mark read" : "Mark unread"}</span>
          </ContextMenu.Item>

          {/* 7. Open in split */}
          <ContextMenu.Item
            className={ITEM_CLASS}
            onSelect={() => navigate.toThread(thread.id, { split: true })}
          >
            <Columns2Icon className="size-3.5 text-muted-foreground" />
            <span>Open in split</span>
          </ContextMenu.Item>

          <ContextMenu.Separator className="my-1 h-px bg-border" />

          {/* 8. Auto-settle behavior */}
          <ContextMenu.Sub>
            <ContextMenu.SubTrigger className={SUB_TRIGGER_CLASS}>
              <ClockIcon className="size-3.5 text-muted-foreground" />
              <span className="flex-1">Auto-settle</span>
              <ChevronRightIcon className="size-3 text-muted-foreground" />
            </ContextMenu.SubTrigger>
            <ContextMenu.Portal>
              <ContextMenu.SubContent className={cn(CONTENT_CLASS, "min-w-44")} sideOffset={4}>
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
            <TagIcon className="size-3.5 text-muted-foreground" />
            <span>Link issue…</span>
          </ContextMenu.Item>

          {/* 10. Filter by project & Project icon */}
          {projectName ? (
            <>
              <ContextMenu.Item className={ITEM_CLASS} onSelect={onToggleProjectScope}>
                <FolderIcon className="size-3.5 text-muted-foreground" />
                <span className="truncate">
                  {isScopedToProject ? "Show all projects" : `Filter by ${projectName}`}
                </span>
              </ContextMenu.Item>
              <ContextMenu.Item className={ITEM_CLASS} onSelect={onRequestEditProjectIcon}>
                <SparklesIcon className="size-3.5 text-muted-foreground" />
                <span>Project icon…</span>
              </ContextMenu.Item>
            </>
          ) : null}

          {/* 11. Copy submenu */}
          <ContextMenu.Sub>
            <ContextMenu.SubTrigger className={SUB_TRIGGER_CLASS}>
              <CopyIcon className="size-3.5 text-muted-foreground" />
              <span className="flex-1">Copy</span>
              <ChevronRightIcon className="size-3 text-muted-foreground" />
            </ContextMenu.SubTrigger>
            <ContextMenu.Portal>
              <ContextMenu.SubContent className={cn(CONTENT_CLASS, "min-w-40")} sideOffset={4}>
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
            <ArchiveIcon className="size-3.5 text-muted-foreground" />
            <span>Archive thread</span>
          </ContextMenu.Item>

          {/* 13. Delete (uses native confirmation when available) */}
          {nativeDeleteAction ? (
            <ContextMenu.Item
              className={cn(
                ITEM_CLASS,
                "text-destructive data-[highlighted]:bg-destructive/10 data-[highlighted]:text-destructive",
              )}
              onSelect={() => {
                void nativeDeleteAction.action.run();
              }}
            >
              <Trash2Icon className="size-3.5" />
              <span>Delete</span>
            </ContextMenu.Item>
          ) : null}
        </ContextMenu.Content>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  );
}
