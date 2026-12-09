import { useId, useState, type FormEvent } from "react";
import * as PopoverPrimitive from "@radix-ui/react-popover";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { usePortalScopeProps } from "../lib/portal-scope";
import { ClockIcon } from "./lucide-icons";
import {
  localSnoozeDate,
  localSnoozeTime,
  resolveCustomSnooze,
  resolveSnoozePresets,
  type CustomSnoozeInput,
} from "./snooze";

/**
 * Exact T3 Code hover Snooze popover button on a thread card.
 * Clicking opens a crisp menu with live-resolved preset wake times + Indefinitely + Custom…
 */
export function SnoozePopoverButton({
  open,
  onOpenChange,
  onSnooze,
  onRequestCustom,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSnooze: (snoozedUntil: number) => void;
  onRequestCustom: () => void;
}) {
  const presets = open ? resolveSnoozePresets(new Date()) : [];
  const portalScopeProps = usePortalScopeProps();

  return (
    <PopoverPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <PopoverPrimitive.Trigger asChild>
        <button
          type="button"
          aria-label="Snooze thread"
          title="Snooze thread"
          onClick={(event) => event.stopPropagation()}
          onDoubleClick={(event) => event.stopPropagation()}
          onPointerDown={(event) => event.stopPropagation()}
          className="inline-flex h-5 cursor-pointer items-center justify-center rounded-md px-1 text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-foreground"
        >
          <ClockIcon className="size-3.5" />
        </button>
      </PopoverPrimitive.Trigger>
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content
          {...portalScopeProps}
          side="bottom"
          align="end"
          sideOffset={4}
          onClick={(event) => event.stopPropagation()}
          onDoubleClick={(event) => event.stopPropagation()}
          onContextMenu={(event) => event.stopPropagation()}
          onPointerDown={(event) => event.stopPropagation()}
          className="z-50 w-56 rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-lg outline-none"
        >
          <div className="px-2 py-1 text-[11px] font-medium text-muted-foreground">
            Snooze until…
          </div>
          {presets.map((preset) => (
            <button
              key={preset.id}
              type="button"
              onClick={(event) => {
                event.stopPropagation();
                const fresh = resolveSnoozePresets(new Date());
                const picked = fresh.find((p) => p.id === preset.id) ?? preset;
                onOpenChange(false);
                onSnooze(picked.snoozedUntil);
              }}
              className="flex w-full cursor-pointer items-center justify-between gap-3 rounded-md px-2 py-1.5 text-left text-xs outline-none transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:bg-accent focus-visible:text-accent-foreground"
            >
              <span className="truncate font-medium">{preset.label}</span>
              {preset.whenLabel ? (
                <span className="shrink-0 tabular-nums text-[11px] text-muted-foreground">
                  {preset.whenLabel}
                </span>
              ) : null}
            </button>
          ))}
          <div className="my-1 h-px bg-border" />
          <button
            type="button"
            onClick={(event) => {
              event.stopPropagation();
              onOpenChange(false);
              onRequestCustom();
            }}
            className="flex w-full cursor-pointer items-center justify-between rounded-md px-2 py-1.5 text-left text-xs font-medium outline-none transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:bg-accent focus-visible:text-accent-foreground"
          >
            <span>Custom…</span>
          </button>
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  );
}

/**
 * Exact T3 Code Custom Snooze Dialog: switch between Date & Time or Duration (minutes / hours / days).
 */
export function CustomSnoozeDialog({
  open,
  threadTitle,
  onClose,
  onConfirm,
}: {
  open: boolean;
  threadTitle: string;
  onClose: () => void;
  onConfirm: (snoozedUntil: number) => void;
}) {
  const id = useId();
  const [initial] = useState(() => new Date(Date.now() + 3_600_000));
  const [mode, setMode] = useState<CustomSnoozeInput["mode"]>("duration");
  const [date, setDate] = useState(() => localSnoozeDate(initial));
  const [time, setTime] = useState(() => localSnoozeTime(initial));
  const [amount, setAmount] = useState("2");
  const [unit, setUnit] = useState<"minutes" | "hours" | "days">("hours");
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    const input: CustomSnoozeInput =
      mode === "date" ? { mode: "date", date, time } : { mode: "duration", amount, unit };
    const wakeAt = resolveCustomSnooze(input, new Date());
    if (wakeAt === null) {
      setError(
        mode === "date"
          ? "Choose a valid date and time in the future."
          : "Enter a positive duration.",
      );
      return;
    }
    onConfirm(wakeAt);
    onClose();
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="sm:max-w-sm">
        <form onSubmit={handleSubmit} className="flex flex-col gap-4">
          <DialogHeader>
            <DialogTitle>Custom snooze</DialogTitle>
            <DialogDescription className="truncate">
              Choose when “{threadTitle}” returns to your inbox.
            </DialogDescription>
          </DialogHeader>

          <div className="grid grid-cols-2 gap-1 rounded-lg bg-muted p-1 text-xs">
            <button
              type="button"
              onClick={() => {
                setMode("duration");
                setError(null);
              }}
              className={cn(
                "rounded-md px-2.5 py-1.5 font-medium transition-colors",
                mode === "duration"
                  ? "bg-background text-foreground shadow-xs"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              Duration
            </button>
            <button
              type="button"
              onClick={() => {
                setMode("date");
                setError(null);
              }}
              className={cn(
                "rounded-md px-2.5 py-1.5 font-medium transition-colors",
                mode === "date"
                  ? "bg-background text-foreground shadow-xs"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              Date and time
            </button>
          </div>

          {mode === "duration" ? (
            <div className="grid grid-cols-2 gap-3">
              <label className="flex flex-col gap-1.5 text-xs font-medium" htmlFor={`${id}-amount`}>
                <span>Snooze for</span>
                <Input
                  id={`${id}-amount`}
                  type="number"
                  min={1}
                  step="any"
                  required
                  value={amount}
                  onChange={(e) => {
                    setAmount(e.target.value);
                    setError(null);
                  }}
                />
              </label>
              <label className="flex flex-col gap-1.5 text-xs font-medium" htmlFor={`${id}-unit`}>
                <span>Unit</span>
                <select
                  id={`${id}-unit`}
                  value={unit}
                  onChange={(e) => {
                    setUnit(e.target.value as "minutes" | "hours" | "days");
                    setError(null);
                  }}
                  className="flex h-9 w-full rounded-md border border-input bg-background px-3 text-sm text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <option value="minutes">Minutes</option>
                  <option value="hours">Hours</option>
                  <option value="days">Days</option>
                </select>
              </label>
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-3">
              <label className="flex flex-col gap-1.5 text-xs font-medium" htmlFor={`${id}-date`}>
                <span>Date</span>
                <Input
                  id={`${id}-date`}
                  type="date"
                  required
                  min={localSnoozeDate(new Date())}
                  value={date}
                  onChange={(e) => {
                    setDate(e.target.value);
                    setError(null);
                  }}
                />
              </label>
              <label className="flex flex-col gap-1.5 text-xs font-medium" htmlFor={`${id}-time`}>
                <span>Time</span>
                <Input
                  id={`${id}-time`}
                  type="time"
                  required
                  value={time}
                  onChange={(e) => {
                    setTime(e.target.value);
                    setError(null);
                  }}
                />
              </label>
            </div>
          )}

          {error ? (
            <p role="alert" className="text-xs text-destructive">
              {error}
            </p>
          ) : null}

          <DialogFooter>
            <Button type="button" variant="outline" size="sm" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" size="sm">
              Snooze
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
