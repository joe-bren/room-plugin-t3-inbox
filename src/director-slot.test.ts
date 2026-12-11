import test from "node:test";
import assert from "node:assert/strict";
import {
  SIDEBAR_TOP_SLOT_ATTR,
  syncDirectorSlotElement,
  T3_DIRECTOR_SLOT_ATTR,
  type SlotElementLike,
} from "./director-slot-placement.ts";

class FakeElement implements SlotElementLike<FakeElement> {
  readonly tagName: string;
  readonly attrs = new Map<string, string>();
  readonly childList: FakeElement[] = [];
  parentElement: FakeElement | null = null;
  textContent: string | null = null;
  insertCalls = 0;
  appendCalls = 0;

  constructor(tagName: string, attrs?: Record<string, string>, textContent?: string) {
    this.tagName = tagName.toLowerCase();
    if (attrs) {
      for (const [key, value] of Object.entries(attrs)) {
        this.attrs.set(key, value);
      }
    }
    if (textContent !== undefined) {
      this.textContent = textContent;
    }
  }

  get children(): ArrayLike<FakeElement> {
    return this.childList;
  }

  get previousElementSibling(): FakeElement | null {
    if (!this.parentElement) return null;
    const idx = this.parentElement.childList.indexOf(this);
    return idx > 0 ? this.parentElement.childList[idx - 1] ?? null : null;
  }

  get nextElementSibling(): FakeElement | null {
    if (!this.parentElement) return null;
    const idx = this.parentElement.childList.indexOf(this);
    return idx >= 0 && idx < this.parentElement.childList.length - 1
      ? this.parentElement.childList[idx + 1] ?? null
      : null;
  }

  get nextSibling(): FakeElement | null {
    return this.nextElementSibling;
  }

  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }

  hasAttribute(name: string): boolean {
    return this.attrs.has(name);
  }

  setAttribute(name: string, value: string): void {
    this.attrs.set(name, value);
  }

  appendChild(node: FakeElement): FakeElement {
    const child = node;
    if (child.parentElement) {
      child.remove();
    }
    child.parentElement = this;
    this.childList.push(child);
    this.appendCalls += 1;
    return child;
  }

  insertBefore(node: FakeElement, refNode: FakeElement | null): FakeElement {
    const child = node;
    const ref = refNode;
    if (child === ref) return child;
    if (child.parentElement) {
      child.remove();
    }
    child.parentElement = this;
    if (ref === null) {
      this.childList.push(child);
    } else {
      const idx = this.childList.indexOf(ref);
      if (idx === -1) {
        this.childList.push(child);
      } else {
        this.childList.splice(idx, 0, child);
      }
    }
    this.insertCalls += 1;
    return child;
  }

  remove(): void {
    if (!this.parentElement) return;
    const idx = this.parentElement.childList.indexOf(this);
    if (idx !== -1) {
      this.parentElement.childList.splice(idx, 1);
    }
    this.parentElement = null;
  }

  matchesSingleSelector(selector: string): boolean {
    const trimmed = selector.trim();
    if (!trimmed) return false;

    // Split tag + attribute/pseudo clauses like `[data-testid="x"]:not([data-y])` or `button`
    let rest = trimmed;
    const tagMatch = rest.match(/^[a-zA-Z][a-zA-Z0-9-]*/);
    if (tagMatch) {
      if (this.tagName !== tagMatch[0].toLowerCase()) return false;
      rest = rest.slice(tagMatch[0].length);
    }

    const clauseRe = /:not\(([^)]+)\)|\[([^\]=~^$*]+)(?:(\$?=)"([^"]*)")?\]/g;
    let matchedLen = 0;
    let m: RegExpExecArray | null;
    while ((m = clauseRe.exec(rest)) !== null) {
      matchedLen += m[0].length;
      const notInner = m[1];
      if (notInner !== undefined) {
        if (this.matchesSingleSelector(notInner)) return false;
        continue;
      }
      const attrName = m[2];
      const op = m[3];
      const expected = m[4];
      if (!attrName) continue;
      if (!op) {
        if (!this.hasAttribute(attrName)) return false;
      } else if (op === "=") {
        if (this.getAttribute(attrName) !== expected) return false;
      } else if (op === "$=") {
        const val = this.getAttribute(attrName);
        if (!val || !expected || !val.endsWith(expected)) return false;
      }
    }
    return matchedLen === rest.length;
  }

  matches(selectorList: string): boolean {
    return selectorList.split(",").some((part) => this.matchesSingleSelector(part));
  }

  querySelector(selectorList: string): FakeElement | null {
    for (const child of this.childList) {
      if (child.matches(selectorList)) return child;
      const nested = child.querySelector(selectorList);
      if (nested) return nested;
    }
    return null;
  }
}

function makeHost(): FakeElement {
  return new FakeElement("div", {
    [SIDEBAR_TOP_SLOT_ATTR]: "",
    [T3_DIRECTOR_SLOT_ATTR]: "nav",
  });
}

function makeNavItem(key: string, label: string): FakeElement {
  const row = new FakeElement("div", { "data-sidebar-navigation-item": key });
  const btn = new FakeElement("button", {}, label);
  btn.appendChild(new FakeElement("span", {}, label));
  row.appendChild(btn);
  return row;
}

function makeSidebarWithNav(items: FakeElement[], extra?: FakeElement[]): {
  sidebar: FakeElement;
  nav: FakeElement;
  fallback: FakeElement;
} {
  const sidebar = new FakeElement("aside", { "data-sidebar": "sidebar" });
  const nav = new FakeElement("div", { "data-testid": "plugin-nav-sidebar-items" });
  for (const item of items) nav.appendChild(item);
  if (extra) {
    for (const el of extra) nav.appendChild(el);
  }
  const fallback = new FakeElement("div");
  sidebar.appendChild(nav);
  sidebar.appendChild(fallback);
  return { sidebar, nav, fallback };
}

test("places Director slot directly beneath Loops button without moving Loops or siblings", () => {
  const newThread = makeNavItem("__room__/new-thread", "New thread");
  const plugins = makeNavItem("__room__/extensions", "Plugins");
  const skills = makeNavItem("__room__/skills", "Skills");
  const loops = makeNavItem("__room__/automations", "Loops");
  const agentProxy = makeNavItem("agent-proxy/agent-proxy", "Agent Proxy");
  const moreRow = new FakeElement("div", { "data-testid": "sidebar-navigation-more-row" });

  const { sidebar, nav, fallback } = makeSidebarWithNav(
    [newThread, plugins, skills, loops, agentProxy],
    [moreRow],
  );
  const host = makeHost();

  const result = syncDirectorSlotElement(host, sidebar, fallback);

  assert.equal(result, "after-loops");
  assert.equal(host.getAttribute(T3_DIRECTOR_SLOT_ATTR), "nav");
  assert.deepEqual(nav.childList, [
    newThread,
    plugins,
    skills,
    loops,
    host,
    agentProxy,
    moreRow,
  ]);

  // Re-running sync is a no-op (zero extra DOM writes).
  const insertsBefore = nav.insertCalls;
  const appendsBefore = nav.appendCalls;
  const repeat = syncDirectorSlotElement(host, sidebar, fallback);
  assert.equal(repeat, "after-loops");
  assert.equal(nav.insertCalls, insertsBefore);
  assert.equal(nav.appendCalls, appendsBefore);
});

test("re-anchors Director slot beneath Loops if Loops is reordered", () => {
  const newThread = makeNavItem("__room__/new-thread", "New thread");
  const loops = makeNavItem("__room__/automations", "Loops");
  const skills = makeNavItem("__room__/skills", "Skills");

  const { sidebar, nav, fallback } = makeSidebarWithNav([newThread, skills, loops]);
  const host = makeHost();

  assert.equal(syncDirectorSlotElement(host, sidebar, fallback), "after-loops");
  assert.deepEqual(nav.childList, [newThread, skills, loops, host]);

  // Simulate user reordering Loops above Skills.
  nav.insertBefore(loops, skills);
  assert.deepEqual(nav.childList, [newThread, loops, skills, host]);

  assert.equal(syncDirectorSlotElement(host, sidebar, fallback), "after-loops");
  assert.deepEqual(nav.childList, [newThread, loops, host, skills]);
});

test("finds Loops by label fallback even when navigation-item attribute is absent", () => {
  const newThread = new FakeElement("div");
  newThread.appendChild(new FakeElement("button", {}, "New thread"));

  const loops = new FakeElement("div");
  const loopsBtn = new FakeElement("button", {}, "Loops 2");
  loopsBtn.appendChild(new FakeElement("span", {}, "Loops"));
  loops.appendChild(loopsBtn);

  const other = new FakeElement("div");
  other.appendChild(new FakeElement("button", {}, "Something about loops"));

  const { sidebar, nav, fallback } = makeSidebarWithNav([newThread, loops, other]);
  const host = makeHost();

  const result = syncDirectorSlotElement(host, sidebar, fallback);

  assert.equal(result, "after-loops");
  assert.deepEqual(nav.childList, [newThread, loops, host, other]);
});

test("falls back before More row when Loops is hidden from sidebar", () => {
  const newThread = makeNavItem("__room__/new-thread", "New thread");
  const plugins = makeNavItem("__room__/extensions", "Plugins");
  const moreRow = new FakeElement("div", { "data-testid": "sidebar-navigation-more-row" });

  const { sidebar, nav, fallback } = makeSidebarWithNav([newThread, plugins], [moreRow]);
  const host = makeHost();

  assert.equal(syncDirectorSlotElement(host, sidebar, fallback), "before-more");
  assert.deepEqual(nav.childList, [newThread, plugins, host, moreRow]);
});

test("appends to end of nav stack when both Loops and More row are absent", () => {
  const newThread = makeNavItem("__room__/new-thread", "New thread");
  const plugins = makeNavItem("__room__/extensions", "Plugins");

  const { sidebar, nav, fallback } = makeSidebarWithNav([newThread, plugins]);
  const host = makeHost();

  assert.equal(syncDirectorSlotElement(host, sidebar, fallback), "nav-end");
  assert.deepEqual(nav.childList, [newThread, plugins, host]);
});

test("moves to fallback during customize mode and returns beneath Loops afterward", () => {
  const newThread = makeNavItem("__room__/new-thread", "New thread");
  const loops = makeNavItem("__room__/automations", "Loops");
  const { sidebar, nav, fallback } = makeSidebarWithNav([newThread, loops]);
  const host = makeHost();

  assert.equal(syncDirectorSlotElement(host, sidebar, fallback), "after-loops");
  assert.equal(host.parentElement, nav);

  // Enter customize mode.
  nav.setAttribute("data-sidebar-navigation-customize-mode", "true");
  assert.equal(syncDirectorSlotElement(host, sidebar, fallback), "fallback");
  assert.equal(host.parentElement, fallback);
  assert.equal(host.getAttribute(T3_DIRECTOR_SLOT_ATTR), "fallback");

  // Exit customize mode.
  nav.attrs.delete("data-sidebar-navigation-customize-mode");
  assert.equal(syncDirectorSlotElement(host, sidebar, fallback), "after-loops");
  assert.deepEqual(nav.childList, [newThread, loops, host]);
  assert.equal(host.getAttribute(T3_DIRECTOR_SLOT_ATTR), "nav");
});

test("does not duplicate Cloudroom native [data-sidebar-top-slot]", () => {
  const newThread = makeNavItem("__room__/new-thread", "New thread");
  const loops = makeNavItem("__room__/automations", "Loops");
  const { sidebar, nav, fallback } = makeSidebarWithNav([newThread, loops]);
  const nativeSlot = new FakeElement("div", { [SIDEBAR_TOP_SLOT_ATTR]: "" });
  sidebar.appendChild(nativeSlot);

  const host = makeHost();
  nav.appendChild(host);

  assert.equal(syncDirectorSlotElement(host, sidebar, fallback), "native-present");
  assert.equal(host.parentElement, null);
});

test("falls back to Loops item parent if plugin-nav-sidebar-items testid changes", () => {
  const sidebar = new FakeElement("aside");
  const customNav = new FakeElement("div");
  const newThread = makeNavItem("__room__/new-thread", "New thread");
  const loops = makeNavItem("__room__/automations", "Loops");
  const skills = makeNavItem("__room__/skills", "Skills");
  customNav.appendChild(newThread);
  customNav.appendChild(loops);
  customNav.appendChild(skills);
  sidebar.appendChild(customNav);
  const fallback = new FakeElement("div");
  sidebar.appendChild(fallback);

  const host = makeHost();
  assert.equal(syncDirectorSlotElement(host, sidebar, fallback), "after-loops");
  assert.deepEqual(customNav.childList, [newThread, loops, host, skills]);
});
