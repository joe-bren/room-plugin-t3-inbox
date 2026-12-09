import { useCallback, useEffect, useLayoutEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import * as PopoverPrimitive from "@radix-ui/react-popover";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { usePortalScopeProps } from "../lib/portal-scope";
import { AppleLogoIcon, CheckIcon, ChevronDownIcon, LaptopIcon, RefreshCwIcon } from "./lucide-icons";
import { dedupeDesktopComputers, type DesktopComputerEntry } from "./shared";

interface DesktopComputersState {
  list: DesktopComputerEntry[];
  viewing?: string | null;
  fallback?: { handle: string; name: string; back?: boolean } | null;
}

interface DesktopInfoSnapshot {
  platform?: string;
  computers?: DesktopComputersState | null;
}

interface CloudroomDesktopApi {
  platform?: string;
  getInfo: () => Promise<DesktopInfoSnapshot>;
  onChange: (listener: (info: DesktopInfoSnapshot) => void) => () => void;
  openComputer?: (handle: string | null) => Promise<void>;
  refreshComputers?: () => Promise<void> | void;
}

function getDesktopApi(): CloudroomDesktopApi | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as {
    roomDesktop?: CloudroomDesktopApi;
    bbDesktop?: CloudroomDesktopApi;
  };
  return w.roomDesktop ?? w.bbDesktop ?? null;
}

function useDesktopComputers(enabled: boolean) {
  const [info, setInfo] = useState<DesktopInfoSnapshot | null>(null);
  const desktopApi = useMemo(() => (enabled ? getDesktopApi() : null), [enabled]);

  useEffect(() => {
    if (!desktopApi) {
      setInfo(null);
      return undefined;
    }
    let alive = true;
    void desktopApi
      .getInfo()
      .then((next) => {
        if (alive) setInfo(next);
      })
      .catch(() => {});

    const unsubscribe =
      typeof desktopApi.onChange === "function"
        ? desktopApi.onChange((next) => {
            if (alive) setInfo(next);
          })
        : () => {};

    return () => {
      alive = false;
      unsubscribe();
    };
  }, [desktopApi]);

  return { desktopApi, info };
}

/**
 * Locate Cloudroom's sidebar nav container right above the built-in "New thread" button
 * and mount a clean host div directly above it so our Switch Mac dropdown aligns 1-to-1
 * with the top-left sidebar navigation.
 */
function useAboveNewThreadSlot(active: boolean): HTMLDivElement | null {
  const [slotEl, setSlotEl] = useState<HTMLDivElement | null>(null);

  useLayoutEffect(() => {
    if (!active || typeof document === "undefined") {
      setSlotEl(null);
      return undefined;
    }

    const host = document.createElement("div");
    host.setAttribute("data-t3-mac-switcher-slot", "");
    host.style.marginBottom = "4px";

    let mounted = false;
    const attach = () => {
      if (host.isConnected) return true;
      const buttons = Array.from(
        document.querySelectorAll<HTMLElement>("aside button, [data-sidebar] button"),
      );
      const newThreadBtn = buttons.find((btn) => {
        if (btn.hasAttribute("data-t3-inbox-control")) return false;
        const aria = (btn.getAttribute("aria-label") ?? "").trim();
        const text = (btn.textContent ?? "").trim();
        return /^new thread(?:\s*\(|$)/i.test(aria) || /^new thread(?:\s*⇧|\s*⌘|\s*ctrl|$)/i.test(text);
      });
      if (!newThreadBtn) return false;

      // Cloudroom wraps "New thread" in a single-child <div> inside the top nav stack (`space-y-0.5 px-2 py-2`).
      const wrapper =
        newThreadBtn.parentElement &&
        newThreadBtn.parentElement.children.length === 1 &&
        newThreadBtn.parentElement.parentElement
          ? newThreadBtn.parentElement
          : newThreadBtn;
      const container = wrapper.parentElement;
      if (!container) return false;

      container.insertBefore(host, wrapper);
      if (!mounted) {
        mounted = true;
        setSlotEl(host);
      }
      return true;
    };

    attach();

    // Retry briefly if sidebar header hydrates asynchronously or re-renders.
    const sidebarRoot =
      document.querySelector<HTMLElement>("[data-sidebar='sidebar']") ??
      document.querySelector<HTMLElement>("aside");
    let rafId: number | null = null;
    const mo = sidebarRoot
      ? new MutationObserver(() => {
          if (host.isConnected || rafId !== null) return;
          rafId = requestAnimationFrame(() => {
            rafId = null;
            attach();
          });
        })
      : null;
    if (mo && sidebarRoot) {
      mo.observe(sidebarRoot, { childList: true, subtree: true });
    }

    return () => {
      if (rafId !== null) cancelAnimationFrame(rafId);
      mo?.disconnect();
      host.remove();
      setSlotEl(null);
    };
  }, [active]);

  return slotEl;
}

/**
 * Effortless top-left "Switch Mac" dropdown mounted directly above Cloudroom's "New thread" button.
 * Uses Cloudroom's native desktop bridge (`window.roomDesktop.openComputer` / `refreshComputers`)
 * so switching between Macs works in 1 click without opening Settings.
 */
export function SidebarMacSwitcher({ enabled }: { enabled: boolean }) {
  const portalScopeProps = usePortalScopeProps();
  const { desktopApi, info } = useDesktopComputers(enabled);
  const [open, setOpen] = useState(false);
  const [openingHandle, setOpeningHandle] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const computers = info?.computers ?? null;
  const dedupedList = useMemo(
    () => (computers?.list ? dedupeDesktopComputers(computers.list) : []),
    [computers?.list],
  );

  const isAvailable =
    enabled &&
    Boolean(desktopApi?.openComputer) &&
    dedupedList.length > 0;

  const slotEl = useAboveNewThreadSlot(isAvailable);

  const viewingHandle = useMemo(() => {
    if (!computers) return null;
    if (computers.viewing) return computers.viewing;
    return dedupedList.find((c) => c.self)?.handle ?? null;
  }, [computers, dedupedList]);

  const currentComputer = useMemo(
    () => dedupedList.find((c) => c.handle === viewingHandle) ?? dedupedList.find((c) => c.self) ?? null,
    [dedupedList, viewingHandle],
  );

  const otherOnlineCount = useMemo(
    () => dedupedList.filter((c) => c.handle !== viewingHandle && (c.self || c.online)).length,
    [dedupedList, viewingHandle],
  );

  const isMacOs = (info?.platform ?? desktopApi?.platform ?? "macos") === "macos";

  const handleRefresh = useCallback(() => {
    if (!desktopApi?.refreshComputers) return;
    setRefreshing(true);
    Promise.resolve(desktopApi.refreshComputers())
      .catch(() => {})
      .finally(() => {
        window.setTimeout(() => setRefreshing(false), 400);
      });
  }, [desktopApi]);

  useEffect(() => {
    if (open) {
      handleRefresh();
    }
  }, [open, handleRefresh]);

  const handleOpenComputer = useCallback(
    async (computer: DesktopComputerEntry) => {
      if (!desktopApi?.openComputer) return;
      const isCurrent = computer.handle === viewingHandle;
      if (isCurrent || (!computer.self && !computer.online)) return;
      setOpeningHandle(computer.handle);
      try {
        await desktopApi.openComputer(computer.self ? null : computer.handle);
        setOpen(false);
      } catch (err) {
        toast.error(
          err instanceof Error ? err.message : `Couldn't open ${computer.name}.`,
        );
      } finally {
        setOpeningHandle(null);
      }
    },
    [desktopApi, viewingHandle],
  );

  if (!isAvailable) return null;

  const content = (
    <div {...portalScopeProps} className="w-full select-none">
      <PopoverPrimitive.Root open={open} onOpenChange={setOpen}>
        <PopoverPrimitive.Trigger asChild>
          <button
            type="button"
            data-t3-inbox-control=""
            aria-label="Switch Mac"
            title={
              currentComputer
                ? `Switch Mac — showing ${currentComputer.name}`
                : "Switch Mac"
            }
            className={cn(
              "flex h-8 w-full cursor-pointer items-center gap-2 rounded-lg border px-2.5 text-left text-xs font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring",
              open
                ? "border-sidebar-border bg-sidebar-accent text-sidebar-foreground"
                : "border-sidebar-border/75 bg-sidebar-accent/35 text-sidebar-foreground/90 hover:bg-sidebar-accent hover:text-sidebar-foreground",
            )}
          >
            {isMacOs ? (
              <AppleLogoIcon className="size-3.5 shrink-0 text-sidebar-foreground/85" />
            ) : (
              <LaptopIcon className="size-3.5 shrink-0 text-sidebar-foreground/85" />
            )}
            <span className="min-w-0 flex-1 truncate">
              {currentComputer?.name ?? "Switch Mac"}
            </span>
            {otherOnlineCount > 0 ? (
              <span
                title={`${otherOnlineCount} other ${otherOnlineCount === 1 ? "Mac" : "Macs"} online`}
                className="inline-flex shrink-0 items-center gap-1 rounded-full bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-medium tabular-nums text-emerald-500 dark:text-emerald-400"
              >
                <span aria-hidden className="size-1.5 rounded-full bg-emerald-400" />
                <span>{otherOnlineCount}</span>
              </span>
            ) : null}
            <ChevronDownIcon
              className={cn(
                "size-3.5 shrink-0 text-muted-foreground transition-transform",
                open && "rotate-180",
              )}
            />
          </button>
        </PopoverPrimitive.Trigger>

        <PopoverPrimitive.Portal>
          <PopoverPrimitive.Content
            {...portalScopeProps}
            side="bottom"
            align="start"
            sideOffset={6}
            collisionPadding={12}
            className="z-50 w-72 overflow-hidden rounded-2xl border border-border/80 bg-popover/98 p-1.5 text-popover-foreground shadow-2xl backdrop-blur-md outline-none"
          >
            <div className="flex items-center justify-between px-2 pb-1 pt-0.5">
              <span className="text-[11px] font-medium text-muted-foreground">
                {isMacOs ? "Switch Mac" : "Switch computer"}
              </span>
              <button
                type="button"
                aria-label="Refresh machines"
                title="Refresh machines"
                onClick={handleRefresh}
                className="inline-flex size-5 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
              >
                <RefreshCwIcon className={cn("size-3", refreshing && "animate-spin")} />
              </button>
            </div>

            <div className="flex flex-col gap-0.5">
              {dedupedList.map((computer) => {
                const isViewing = computer.handle === viewingHandle;
                const canOpen = !isViewing && (computer.self || computer.online);
                const isOpening = openingHandle === computer.handle;

                return (
                  <button
                    key={computer.handle}
                    type="button"
                    disabled={!isViewing && !canOpen}
                    onClick={() => {
                      if (canOpen) void handleOpenComputer(computer);
                      else if (isViewing) setOpen(false);
                    }}
                    className={cn(
                      "flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                      isViewing || canOpen
                        ? "cursor-pointer hover:bg-accent/70"
                        : "cursor-not-allowed opacity-55",
                    )}
                  >
                    <span
                      aria-hidden
                      className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-white text-black shadow-2xs"
                    >
                      {isMacOs ? (
                        <AppleLogoIcon className="size-5" />
                      ) : (
                        <LaptopIcon className="size-5" />
                      )}
                    </span>

                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium text-foreground">
                        {computer.name}
                      </span>
                      <span className="mt-0.5 flex items-center gap-1.5 text-xs text-muted-foreground">
                        {!isViewing && !computer.self ? (
                          <span
                            aria-hidden
                            className={cn(
                              "size-2 shrink-0 rounded-full",
                              computer.online ? "bg-emerald-400" : "bg-muted-foreground/40",
                            )}
                          />
                        ) : null}
                        <span>
                          {isViewing
                            ? "Showing now"
                            : computer.self
                              ? isMacOs
                                ? "This Mac"
                                : "This computer"
                              : computer.online
                                ? "Online"
                                : "Offline"}
                        </span>
                      </span>
                    </span>

                    {isViewing ? (
                      <CheckIcon className="size-4 shrink-0 text-primary" />
                    ) : canOpen ? (
                      <span className="shrink-0 rounded-md bg-primary px-2.5 py-1 text-xs font-medium text-primary-foreground">
                        {isOpening ? "Opening…" : "Open"}
                      </span>
                    ) : null}
                  </button>
                );
              })}
            </div>
          </PopoverPrimitive.Content>
        </PopoverPrimitive.Portal>
      </PopoverPrimitive.Root>
    </div>
  );

  // Portal cleanly right above Cloudroom's "New thread" button when found; otherwise render inline.
  return slotEl ? createPortal(content, slotEl) : <div className="px-2 pb-1 pt-0.5">{content}</div>;
}
