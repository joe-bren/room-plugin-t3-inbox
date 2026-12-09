# room-plugin-t3-inbox

A faithful 1-to-1 **T3 Code Inbox Sidebar** plugin for [Cloudroom](https://cloudroom.dev).

## Features

- **Inbox-first triage**: Unread completions (`Done`), pending approvals/questions (`Input`), failures (`Failed`), and woken snoozes (`Woke`) pop straight to the top of your Inbox while already-read threads gently recede.
- **Full T3 right-click menu**: Right-click any thread to **Pin / Unpin**, **Settle / Un-settle**, **Snooze** (presets + Custom…), **Rename**, **Regenerate title**, **Mark unread / read**, **Open in split**, configure **Auto-settle** (`Follow settings` / `Never`), **Link issue…**, **Filter by project**, change **Project icon…**, **Copy** (branch, path, ID), **Archive**, or **Delete**.
- **Auto-settle on PR merge & inactivity**: Automatically settles threads when their linked PR merges (`autoSettleOnPrMerge`, default on) or after 72h of read inactivity (`autoSettleHours`). Per-thread opt-out available in the right-click menu.
- **T3 New Thread compose page (replaces `Cmd+N` & New thread button)**: Pressing `Cmd+N` or clicking Cloudroom's **New thread** button opens our T3 compose view with **"What should we work on in [Project]?"**, clickable inline project selector (searchable, supports **"No project"** / typing `"no project"`, plus **"or start without a project"**), and Cloudroom's full composer underneath (keeping all provider/model/reasoning, Local, Local Worktree, Cloud, and multi-machine pickers).
- **`$` Skills-only popup in chat**: Type `$` (e.g. `$addy`, `$perf`) in any thread or new-thread composer to open a T3-style skills-only autocomplete menu (`↑/↓`, `Enter`/`Tab`, `Esc`) and attach skills directly without wading through `/` commands.
- **Top-left Switch Mac dropdown**: Adds a 1-click **Switch Mac** switcher directly above Cloudroom's **New thread** button in the sidebar (wired directly to Cloudroom's desktop bridge `window.roomDesktop.openComputer` / `refreshComputers`), showing your current Mac (`Showing now` ✓) and paired Macs (`● Online` + `Open`).
- **T3 Floating Thread Details Card**: Floats top-right inside wide chat threads (`>= 996px`) and automatically hides whenever the window narrows or Cloudroom's right side panel opens (falling back to a header popover toggle). Shows machine + reveal-in-Finder, **Open in VS Code** split button (with VS Code / Cursor / Finder / Terminal / Copy path menu), saved **Project scripts** that launch in Cloudroom's terminal, **Git branch** + ahead/behind, attached **PRs & Issues** (`Show N more`), inline **Commit / Commit & Push**, live **Changes** (`Uncommitted +N −M` with expandable file list opening Cloudroom's native file preview), and **Previous agents** (child/subagent threads with failed/working/input counts and 1-click jump).
- **Multi-draft yellow cards & existing-thread Notepad badges**: Brand-new drafts stay hidden until you leave with content, then park as one single yellow card sorted by creation time with a frozen arrival preview while editing. Each draft owns an isolated Cloudroom `draftKey` (zero `-3` ghost duplicates, zero cross-thread leaks). Existing threads with unsent text show T3's Notepad icon + subtle yellow tint + working hover `×` discard.
- **High-performance rendering & non-blocking RPCs**: Singleton client store, per-row primitive draft selectors (0 unrelated row re-renders while typing), stable `React.memo` callbacks, shared 60s leaf time clock, CSS `content-visibility: auto`, non-blocking `<2ms` bootstrap, and lightweight `lifecycle`-only realtime sync.
- **Sticky T3 layout**: `All Projects` (plus New Thread and `+` Add Project) stays anchored at the top, Inbox scrolls in the middle, and collapsible **Working**, **Snoozed**, and **Settled** shelves stay anchored at the very bottom above Archived.
- **T3 Add Project modal**: Click `+` next to `All Projects` (or run **Add project (T3)** from the command palette) to create a new project folder (`git init` + optional GitHub repo + emoji icon), pick or browse a local folder, or clone a GitHub repo / Git URL.
- **Project icons — uploaded images, emojis, icons, monograms & favicons**: Upload any PNG/JPG/WebP/SVG/GIF logo (auto-cropped to a crisp square icon), pick an emoji, icon + color, monogram + color, or auto-detected repo favicon.
- **Attached PRs, Issues, Subagents & Local/Cloud badges**: Live PR status chips, auto-detected + manual issue links, interactive subagent popovers + header chips, and Local vs Cloud machine badges underneath every thread title.

## Install

```bash
room-cli plugin install https://github.com/joe-bren/room-plugin-t3-inbox.git
```

Then select **T3 Inbox** under **Settings → Appearance → Sidebar**.
