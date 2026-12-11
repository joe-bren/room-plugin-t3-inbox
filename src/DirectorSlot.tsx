import { useLayoutEffect, useRef } from "react";
import {
  DIRECTOR_SLOT_CSS,
  DIRECTOR_SLOT_STYLE_ID,
  SIDEBAR_TOP_SLOT_ATTR,
  syncDirectorSlotElement,
  T3_DIRECTOR_SLOT_ATTR,
} from "./director-slot-placement";

const SIDEBAR_ROOT_SELECTOR =
  '[data-testid="app-sidebar-body"], [data-sidebar="sidebar"], aside';

let directorSlotStyleRefCount = 0;

function retainDirectorSlotStyles(): () => void {
  directorSlotStyleRefCount += 1;
  if (!document.getElementById(DIRECTOR_SLOT_STYLE_ID)) {
    const style = document.createElement("style");
    style.id = DIRECTOR_SLOT_STYLE_ID;
    style.textContent = DIRECTOR_SLOT_CSS;
    document.head.appendChild(style);
  }
  return () => {
    directorSlotStyleRefCount = Math.max(0, directorSlotStyleRefCount - 1);
    if (directorSlotStyleRefCount === 0) {
      document.getElementById(DIRECTOR_SLOT_STYLE_ID)?.remove();
    }
  };
}

/**
 * Provides Cloudroom's `[data-sidebar-top-slot]` mount point directly beneath the
 * Loops button in the left sidebar navigation while T3 Inbox replaces the built-in
 * thread list, keeping the Director plugin button always visible.
 */
export function SidebarDirectorSlot() {
  const fallbackRef = useRef<HTMLDivElement | null>(null);

  useLayoutEffect(() => {
    if (typeof document === "undefined") return undefined;

    const releaseStyles = retainDirectorSlotStyles();
    const host = document.createElement("div");
    host.setAttribute(SIDEBAR_TOP_SLOT_ATTR, "");
    host.setAttribute(T3_DIRECTOR_SLOT_ATTR, "nav");

    const findSidebarRoot = (): HTMLElement | null =>
      fallbackRef.current?.closest<HTMLElement>(SIDEBAR_ROOT_SELECTOR) ??
      document.querySelector<HTMLElement>(SIDEBAR_ROOT_SELECTOR);

    const sync = () => {
      syncDirectorSlotElement<Element, ChildNode>(
        host,
        findSidebarRoot(),
        fallbackRef.current,
      );
    };

    sync();

    const observeTarget =
      findSidebarRoot() ?? document.getElementById("root") ?? document.body;

    let rafId: number | null = null;
    const scheduleSync = () => {
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        sync();
      });
    };

    const observer = new MutationObserver((mutations) => {
      // Ignore internal updates inside Director's own portaled UI.
      if (mutations.every((mutation) => host.contains(mutation.target))) {
        return;
      }
      scheduleSync();
    });

    observer.observe(observeTarget, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: [
        "data-sidebar-navigation-customize-mode",
        "data-sidebar-navigation-item",
      ],
    });

    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      observer.disconnect();
      host.remove();
      releaseStyles();
    };
  }, []);

  return <div ref={fallbackRef} className="shrink-0 empty:hidden" />;
}
