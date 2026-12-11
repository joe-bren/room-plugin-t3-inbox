---
name: t3-inbox
description: "Triage Cloudroom threads with the T3 Inbox sidebar plugin: settle, unsettle, snooze, wake, and set project icons via room-cli t3-inbox."
---

# T3 Inbox Sidebar (`t3-inbox`)

Use `room-cli t3-inbox` to manage thread triage state and project icons for the T3 Inbox sidebar.

## Commands

- `room-cli t3-inbox status [--json]` — show counts of settled, snoozed, custom project icons, and attached issues.
- `room-cli t3-inbox settle <thread-id>` — move a thread to the bottom Settled shelf.
- `room-cli t3-inbox settle-older <hours> [--json]` — bulk-settle all inactive, unpinned threads older than `N` hours.
- `room-cli t3-inbox unsettle <thread-id>` — return a settled thread to the Inbox (and opt it out of auto-settle).
- `room-cli t3-inbox snooze <thread-id> <minutes>` — snooze a thread for `N` minutes.
- `room-cli t3-inbox wake <thread-id>` — wake a snoozed thread immediately.
- `room-cli t3-inbox icon <project-id> <emoji>` — assign an emoji icon to a project.

## Settings

Configure in Settings → Plugins → T3 Inbox or via `room-cli plugin config t3-inbox`:

- `workingShelfEnabled` (default `true`): group active/running threads into the collapsible Working section.
- `showHostName` (default `true`): show machine name beside Local / Cloud on cards.
- `showBranchInSubtitle` (default `false`): show git branch on the bottom line of cards.
- `autoAdvanceOnPark` (default `true`): automatically open the next inbox thread after settling or snoozing.
- `autoSettleHours` (default `72`): automatically settle inactive read threads after N hours (`0` to disable).
- `autoSettleOnPrMerge` (default `true`): automatically settle a thread when its linked PR merges.
- `defaultProjectsRoot` (default `""`): default parent directory for T3 Add Project (`New project` and `Git / GitHub` clone).
- `replaceDefaultNewThread` (default `true`): intercept `Cmd+N`, Cloudroom's sidebar New thread button, and `/` to open the T3 New Thread page with isolated multi-drafts.
- `t3MarkdownComposer` (default `true`): auto-enable rich Markdown visuals in every chat composer (headings, `- ` bullet lists, `1. ` numbered lists, `---` horizontal divider lines, `~~strikethrough~~`, fenced code blocks, task checkboxes, and blockquotes).
- `t3StrictTriggers` (default `true`): show the T3 prompt placeholder (`Ask anything. @ files, $ skills, / commands`), keep `/` strictly for commands, and route all skills exclusively to `$`.
