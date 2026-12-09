# room-plugin-t3-inbox

A faithful 1-to-1 **T3 Code Inbox Sidebar** plugin for [Cloudroom](https://cloudroom.dev).

## Features

- **Inbox-first triage**: Unread completions (`Done`), pending approvals/questions (`Input`), failures (`Failed`), and woken snoozes (`Woke`) pop straight to the top of your Inbox while already-read threads gently recede.
- **Full T3 right-click menu**: Right-click any thread to **Pin / Unpin**, **Settle / Un-settle**, **Snooze** (presets + Custom…), **Rename**, **Regenerate title**, **Mark unread / read**, **Open in split**, configure **Auto-settle** (`Follow settings` / `Never`), **Link issue…**, **Filter by project**, change **Project icon…**, **Copy** (branch, path, ID), **Archive**, or **Delete**.
- **Auto-settle on PR merge & inactivity**: Automatically settles threads when their linked PR merges (`autoSettleOnPrMerge`, default on) or after 72h of read inactivity (`autoSettleHours`). Per-thread opt-out available in the right-click menu.
- **T3 New Thread compose page**: Dedicated T3 compose view (`T3 New thread`) with **"What should we work on in [Project]?"**, clickable inline project selector (searchable, supports **"No project"** / typing `"no project"`, plus **"or start without a project"**), and Cloudroom's full composer underneath (keeping all provider/model/reasoning, Local, Local Worktree, Cloud, and multi-machine pickers).
- **Multi-draft yellow cards & existing-thread Notepad badges**: Each T3 New Thread draft gets its own isolated Cloudroom `draftKey` so clicking New Thread always opens blank and multiple drafts never collide. Typing inside an existing thread and switching away tints the row subtle yellow with T3's Notepad icon and a working hover `×` discard button.
- **Sticky T3 layout**: `All Projects` (plus New Thread and `+` Add Project) stays anchored at the top, Inbox scrolls in the middle, and collapsible **Working**, **Snoozed**, and **Settled** shelves stay anchored at the very bottom above Archived.
- **T3 Add Project modal**: Click `+` next to `All Projects` (or run **Add project (T3)** from the command palette) to create a new project folder (`git init` + optional GitHub repo + emoji icon), pick or browse a local folder, or clone a GitHub repo / Git URL.
- **Project icons — uploaded images, emojis, icons, monograms & favicons**: Upload any PNG/JPG/WebP/SVG/GIF logo (auto-cropped to a crisp square icon), pick an emoji, icon + color, monogram + color, or auto-detected repo favicon.
- **Attached PRs, Issues, Subagents & Local/Cloud badges**: Live PR status chips, auto-detected + manual issue links, interactive subagent popovers + header chips, and Local vs Cloud machine badges underneath every thread title.

## Install

```bash
room-cli plugin install https://github.com/joe-bren/room-plugin-t3-inbox.git
```

Then select **T3 Inbox** under **Settings → Appearance → Sidebar**.
