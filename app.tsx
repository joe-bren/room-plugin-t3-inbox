// room-plugin-t3-inbox frontend entry — 1-to-1 T3 Code Inbox Sidebar for Cloudroom.
import { definePluginApp } from "@cloudroom-dev/plugin-sdk/app";
import { DraftObserverBanner } from "./src/DraftObserver";
import { ChildThreadsChip, ParentThreadChip } from "./src/HeaderChips";
import { ProjectIconsSettingsSection } from "./src/SettingsSection";
import { T3InboxSidebar } from "./src/T3InboxSidebar";

export default definePluginApp((app) => {
  app.slots.experimental_threadList({
    id: "t3-inbox",
    title: "T3 Inbox",
    description:
      "T3 Code inbox sidebar: project icons/emojis, yellow draft cards, collapsible Working shelf, Snooze popup & menu, PRs/issues, subagents, Local/Cloud badges, and Settled at the bottom.",
    component: T3InboxSidebar,
  });

  // Invisible composer observer capturing unfinished new-thread drafts & thread previews.
  app.composer.customize({
    id: "t3-draft-tracker",
    scopes: ["new-thread", "thread"],
    banners: [
      {
        id: "draft-observer",
        chrome: "bare",
        component: DraftObserverBanner,
      },
    ],
  });

  // Parent & subagent/child thread navigation chips in the thread header.
  app.slots.experimental_threadHeaderAction({
    id: "parent-thread",
    title: "Parent thread",
    component: ParentThreadChip,
  });

  app.slots.experimental_threadHeaderAction({
    id: "child-threads",
    title: "Subagents & child threads",
    component: ChildThreadsChip,
  });

  // Project icons customization section in Settings → Plugins → T3 Inbox.
  app.slots.settingsSection({
    id: "project-icons",
    title: "Project icons & logos",
    description: "Assign custom emojis, icons, monograms, or auto-detected repo favicons.",
    component: ProjectIconsSettingsSection,
  });
});
