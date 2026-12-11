/**
 * Pure DOM placement helpers for keeping Cloudroom's built-in Director plugin
 * sidebar row visible while T3 Inbox replaces `experimental_threadList`.
 *
 * Cloudroom's Director plugin (`builtin:director`) renders its sidebar button via
 * `experimental_appOverlay` and portals into `document.querySelector("[data-sidebar-top-slot]")`.
 * Cloudroom only mounts `[data-sidebar-top-slot]` inside its built-in thread list,
 * so replacing the thread list removes that anchor unless T3 Inbox provides one.
 *
 * Placing `[data-sidebar-top-slot]` directly beneath the Loops nav button inside
 * `[data-testid="plugin-nav-sidebar-items"]` keeps Director always visible, aligned
 * with the sidebar navigation controls, and discoverable by both Director's portal
 * and Cloudroom's sidebar observer (`[data-director-thread-id]`).
 */

export const SIDEBAR_TOP_SLOT_ATTR = "data-sidebar-top-slot";
export const T3_DIRECTOR_SLOT_ATTR = "data-t3-director-slot";

export const DIRECTOR_SLOT_STYLE_ID = "t3-inbox-director-slot-style";

export const DIRECTOR_SLOT_CSS = [
  `[${T3_DIRECTOR_SLOT_ATTR}]:empty {`,
  "  display: none;",
  "}",
  `[${T3_DIRECTOR_SLOT_ATTR}="nav"] > [data-room-plugin="director"] {`,
  "  margin-bottom: 0;",
  "}",
  `[${T3_DIRECTOR_SLOT_ATTR}="fallback"] {`,
  "  padding: 0.25rem 0.5rem 0;",
  "}",
  `[${T3_DIRECTOR_SLOT_ATTR}="fallback"] > [data-room-plugin="director"] {`,
  "  margin-bottom: 0.25rem;",
  "}",
].join("\n");

export type DirectorSlotPlacementResult =
  | "native-present"
  | "after-loops"
  | "before-more"
  | "nav-end"
  | "fallback"
  | "unattached";

/**
 * Minimal structural DOM subset so placement logic can be unit-tested in Node
 * without a browser or DOM polyfill, while accepting real DOM `Element` nodes
 * directly without casts.
 */
export interface SlotElementLike<E extends SlotElementLike<E, N>, N = E> {
  readonly parentElement: E | null;
  readonly previousElementSibling: E | null;
  readonly nextElementSibling: E | null;
  readonly nextSibling: N | null;
  readonly children: ArrayLike<E>;
  readonly textContent: string | null;
  getAttribute(name: string): string | null;
  hasAttribute(name: string): boolean;
  setAttribute(name: string, value: string): void;
  querySelector(selector: string): E | null;
  insertBefore(node: E, child: E | N | null): unknown;
  appendChild(node: E): unknown;
  remove(): void;
}

const LOOPS_NAV_ITEM_SELECTOR = [
  '[data-sidebar-navigation-item="__room__/automations"]',
  '[data-sidebar-navigation-item="automations/automations"]',
  '[data-sidebar-navigation-item$="/automations"]',
].join(", ");

const NAV_CONTAINER_SELECTOR =
  '[data-testid="plugin-nav-sidebar-items"]:not([data-sidebar-navigation-customize-mode])';

const MORE_ROW_SELECTOR = '[data-testid="sidebar-navigation-more-row"]';

const NATIVE_TOP_SLOT_SELECTOR = `[${SIDEBAR_TOP_SLOT_ATTR}]:not([${T3_DIRECTOR_SLOT_ATTR}])`;

const LOOPS_LABEL_RE = /^loops(?:\s+\d+|\s*$)/i;

function isLoopsNavKey(key: string | null): boolean {
  if (!key) return false;
  return (
    key === "__room__/automations" ||
    key === "automations/automations" ||
    key.endsWith("/automations")
  );
}

/**
 * Walk upward from `node` until we reach a direct child of `container`, or null.
 */
function findDirectChildOf<E extends SlotElementLike<E, N>, N>(
  container: E,
  node: E | null,
): E | null {
  let current = node;
  while (current && current.parentElement && current.parentElement !== container) {
    current = current.parentElement;
  }
  return current && current.parentElement === container ? current : null;
}

function isInsideCustomizeMode<E extends SlotElementLike<E, N>, N>(node: E): boolean {
  let current: E | null = node;
  while (current) {
    if (current.hasAttribute("data-sidebar-navigation-customize-mode")) {
      return true;
    }
    current = current.parentElement;
  }
  return false;
}

function isLoopsRowByText<E extends SlotElementLike<E, N>, N>(row: E): boolean {
  if (
    row.hasAttribute(T3_DIRECTOR_SLOT_ATTR) ||
    row.hasAttribute("data-t3-mac-switcher-slot") ||
    row.getAttribute("data-testid") === "sidebar-navigation-more-row"
  ) {
    return false;
  }

  const trigger = row.querySelector("button, a") ?? row;
  if (trigger.hasAttribute("data-t3-inbox-control")) return false;

  const aria = (trigger.getAttribute("aria-label") ?? "").trim();
  if (aria && /^loops(?:\s|$)/i.test(aria)) return true;

  const labelSpan = trigger.querySelector("span");
  const spanText = (labelSpan?.textContent ?? "").trim();
  if (spanText.toLowerCase() === "loops") return true;

  const text = (trigger.textContent ?? "").trim();
  return LOOPS_LABEL_RE.test(text);
}

export function findLoopsNavRow<E extends SlotElementLike<E, N>, N>(
  navContainer: E,
  host: E,
): E | null {
  for (let i = 0; i < navContainer.children.length; i += 1) {
    const child = navContainer.children[i];
    if (!child || child === host) continue;
    if (isLoopsNavKey(child.getAttribute("data-sidebar-navigation-item"))) {
      return child;
    }
  }

  const bySelector = navContainer.querySelector(LOOPS_NAV_ITEM_SELECTOR);
  const directBySelector = findDirectChildOf(navContainer, bySelector);
  if (directBySelector && directBySelector !== host) {
    return directBySelector;
  }

  for (let i = 0; i < navContainer.children.length; i += 1) {
    const child = navContainer.children[i];
    if (!child || child === host) continue;
    if (isLoopsRowByText(child)) {
      return child;
    }
  }

  return null;
}

function findNavContainer<E extends SlotElementLike<E, N>, N>(
  sidebarRoot: E,
): { navContainer: E; loopsRowHint: E | null } | null {
  const standard = sidebarRoot.querySelector(NAV_CONTAINER_SELECTOR);
  if (standard) {
    return { navContainer: standard, loopsRowHint: null };
  }

  // Fallback if Cloudroom renames `data-testid="plugin-nav-sidebar-items"`:
  // locate the Loops nav item directly (skipping customize mode) and use its parent.
  const loopsItem = sidebarRoot.querySelector(LOOPS_NAV_ITEM_SELECTOR);
  if (loopsItem && loopsItem.parentElement && !isInsideCustomizeMode(loopsItem)) {
    return { navContainer: loopsItem.parentElement, loopsRowHint: loopsItem };
  }

  return null;
}

/**
 * Idempotently ensure `host` (`[data-sidebar-top-slot][data-t3-director-slot]`) is
 * attached directly beneath the Loops button in Cloudroom's left sidebar navigation.
 *
 * - Never duplicates Cloudroom's native `[data-sidebar-top-slot]` if one exists.
 * - Keeps the exact same `host` node instance when repositioning so Director's
 *   React portal remains mounted without losing state or flickering.
 * - Falls back cleanly when Loops is hidden (before "More" / end of nav) or when
 *   the nav container is unavailable / in customize mode (inside `fallbackContainer`).
 */
export function syncDirectorSlotElement<E extends SlotElementLike<E, N>, N>(
  host: E,
  sidebarRoot: E | null,
  fallbackContainer: E | null,
): DirectorSlotPlacementResult {
  if (sidebarRoot?.querySelector(NATIVE_TOP_SLOT_SELECTOR)) {
    if (host.parentElement) {
      host.remove();
    }
    return "native-present";
  }

  const navMatch = sidebarRoot ? findNavContainer(sidebarRoot) : null;
  if (navMatch) {
    const { navContainer, loopsRowHint } = navMatch;
    const loopsRow = loopsRowHint ?? findLoopsNavRow(navContainer, host);
    host.setAttribute(T3_DIRECTOR_SLOT_ATTR, "nav");

    if (loopsRow) {
      if (host.parentElement !== navContainer || host.previousElementSibling !== loopsRow) {
        navContainer.insertBefore(host, loopsRow.nextSibling);
      }
      return "after-loops";
    }

    const moreRow = findDirectChildOf(
      navContainer,
      navContainer.querySelector(MORE_ROW_SELECTOR),
    );
    if (moreRow && moreRow !== host) {
      if (host.parentElement !== navContainer || host.nextElementSibling !== moreRow) {
        navContainer.insertBefore(host, moreRow);
      }
      return "before-more";
    }

    if (host.parentElement !== navContainer || host.nextElementSibling !== null) {
      navContainer.appendChild(host);
    }
    return "nav-end";
  }

  if (fallbackContainer) {
    host.setAttribute(T3_DIRECTOR_SLOT_ATTR, "fallback");
    if (host.parentElement !== fallbackContainer) {
      fallbackContainer.appendChild(host);
    }
    return "fallback";
  }

  if (host.parentElement) {
    host.remove();
  }
  return "unattached";
}
