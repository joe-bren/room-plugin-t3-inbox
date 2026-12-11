// room-plugin-t3-inbox frontend entry — 1-to-1 T3 Code Inbox Sidebar, Compose Page & Rich Markdown Editor for Cloudroom.
import { definePluginApp } from "@cloudroom-dev/plugin-sdk/app";
import "./src/t3-composer.css";
import { DollarSkillPopup } from "./src/DollarSkillPopup";
import { DraftObserverBanner } from "./src/DraftObserver";
import { ParentThreadChip } from "./src/HeaderChips";
import { ProjectIconsSettingsSection } from "./src/SettingsSection";
import { mountT3ComposerEnhancer } from "./src/t3-composer-enhancer";
import { T3_MARKDOWN_RICH_TEXT_EFFECTS } from "./src/t3-composer-markdown";
import { T3ComposePage } from "./src/T3ComposePage";
import { ThreadDetailsFloat } from "./src/ThreadDetailsFloat";
import {
  T3InboxSidebar,
  triggerOpenAddProjectDialog,
  triggerOpenNewBlankDraft,
} from "./src/T3InboxSidebar";

export default definePluginApp((app) => {
  // Trusted composer enhancer: auto-enables Cloudroom's TipTap rich-text Markdown mode,
  // adds `---` horizontal rule split behavior, sets the exact T3 placeholder, and strips
  // skills from `/` so `/` is commands-only while `$` owns all skills.
  app.contentScripts.register({
    id: "t3-composer-enhancer",
    mount: mountT3ComposerEnhancer,
  });

  app.slots.experimental_threadList({
    id: "t3-inbox",
    title: "T3 Inbox",
    description:
      "T3 Code inbox sidebar: project icons/images/emojis, multi-draft yellow cards, sticky Working/Snoozed/Settled bottom shelves, PR-merge auto-settle, full T3 right-click menu, and T3 project creation.",
    component: T3InboxSidebar,
  });

  // 1-to-1 T3 New Thread compose page with "What should we work on in [Project]?",
  // inline project / "No project" picker, per-draft isolated draftKey, and full Cloudroom composer.
  app.slots.navPanel({
    id: "compose",
    title: "T3 New thread",
    icon: "SquarePen",
    path: "compose",
    component: T3ComposePage,
  });

  // Invisible composer observer on ["new-thread", "thread"].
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

  // T3 `$` skills-only popup + Markdown visual decorations (`---` dividers, `~~strikethrough~~`,
  // fenced code blocks, and task checkboxes) applied across all Cloudroom composers.
  app.composer.customize({
    id: "t3-markdown-visuals",
    banners: [
      {
        id: "dollar-skills",
        chrome: "bare",
        component: DollarSkillPopup,
      },
    ],
    richText: {
      effects: [...T3_MARKDOWN_RICH_TEXT_EFFECTS],
    },
  });

  // Command palette entries for T3 New Thread & T3 Add Project.
  app.commands.register({
    id: "new-blank-draft",
    title: "New thread (T3 blank draft)",
    run: () => {
      triggerOpenNewBlankDraft();
    },
  });

  app.commands.register({
    id: "add-project",
    title: "Add project (T3)",
    run: () => {
      triggerOpenAddProjectDialog();
    },
  });

  // Parent navigation chip & T3 floating Thread Details card in the thread header.
  app.slots.experimental_threadHeaderAction({
    id: "parent-thread",
    title: "Parent thread",
    component: ParentThreadChip,
  });

  app.slots.experimental_threadHeaderAction({
    id: "thread-details",
    title: "Thread details",
    component: ThreadDetailsFloat,
  });

  // Project icons customization section in Settings → Plugins → T3 Inbox.
  app.slots.settingsSection({
    id: "project-icons",
    title: "Project icons & logos",
    description: "Assign uploaded images, emojis, icons, monograms, or auto-detected repo favicons.",
    component: ProjectIconsSettingsSection,
  });
});
