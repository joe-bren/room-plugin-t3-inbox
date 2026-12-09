# room-plugin-t3-inbox

A faithful 1-to-1 **T3 Code Inbox Sidebar** plugin for [Cloudroom](https://cloudroom.dev).

## Features

- **Inbox-first triage**: Unread completions (`Done`), pending approvals/questions (`Input`), failures (`Failed`), and woken snoozes (`Woke`) pop straight to the top of your Inbox while already-read threads gently recede.
- **Project icons, emojis & auto-detected favicons**: Auto-detects favicons from your project repositories with T3's deterministic colored monogram fallback, plus a full Project Icon Picker (Emoji, Icon + Color, Monogram + Color, Auto) via right-click or Settings.
- **Yellow unfinished draft cards**: Type in a new thread and tab away — your unfinished draft stays saved in a T3 yellow draft card at the top of the sidebar (click to resume, hover `×` to discard). Existing threads with unsent text also tint yellow with an amber pen badge.
- **Snooze popup & right-click menu**: Hover any thread and click the clock icon — or right-click → **Snooze** — to pick a preset (`In 1 hour`, `In 3 hours`, `This evening`, `Tomorrow`, `Next week`, `Indefinitely`) or open the **Custom Snooze** dialog (Date & Time or Duration). Threads wake automatically with a dismissible amber `Woke` badge (or wake early if they need input or fail).
- **Collapsible Working section**: Active/running threads move into a collapsible **Working** menu with live elapsed timers and pop back to the top of Inbox the instant they finish.
- **Attached PRs & Issues**: Live PR status badges (`#123` with open/draft/merged/closed/checks-failed/conflicts colors) plus auto-detected issue keys (`ENG-42`) and manual issue linking via right-click → **Link issue…**.
- **Subagents & child threads**: Interactive `Bot` badge popover on parent cards plus `Parent` / `Subagents` header chips for instant navigation.
- **Local vs Cloud machine badge**: Shows the computer/environment icon (`Laptop`, `Cloud`, `Server`, `Monitor`, `Linux`) and `Local` / `Cloud` label directly underneath every thread title.
- **Settled shelf at the bottom**: Compact T3 slim rows with hover un-settle (`Undo`) and pagination (`Show more`).

## Install

```bash
room-cli plugin install https://github.com/joe-bren/room-plugin-t3-inbox.git
```

Then select **T3 Inbox** under **Settings → Appearance → Sidebar**.
