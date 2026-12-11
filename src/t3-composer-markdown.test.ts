import assert from "node:assert/strict";
import test from "node:test";
import type { ComposerMention } from "@cloudroom-dev/plugin-sdk/app";
import {
  applyDollarSkillReplacement,
  filterOutSkillCommandsPayload,
  isProjectCommandsApiUrl,
  isStandaloneHorizontalRuleLine,
  matchDollarSkillTriggerAtOffset,
  normalizeSkillMentionName,
  scanT3MarkdownDecorations,
  stepSkillSelectionIndex,
} from "./t3-composer-markdown.ts";

test("scanT3MarkdownDecorations matches horizontal rules outside code fences", () => {
  const md = [
    "# Title",
    "---",
    "Some text",
    "***",
    "```md",
    "---",
    "```",
    "___",
  ].join("\n");

  const res = scanT3MarkdownDecorations(md);
  const hrTexts = res.hrRanges.map((r) => md.slice(r.from, r.to));
  assert.deepEqual(hrTexts, ["---", "***", "___"]);

  const fenceTexts = res.fenceRanges.map((r) => md.slice(r.from, r.to));
  assert.deepEqual(fenceTexts, ["```md", "```"]);

  const codeLines = res.codeLineRanges.map((r) => md.slice(r.from, r.to));
  assert.deepEqual(codeLines, ["---"]);
});

test("scanT3MarkdownDecorations matches strikethrough outside code spans", () => {
  const md = "Keep ~~old text~~ and ignore `~~code~~` and ~~also this~~";
  const res = scanT3MarkdownDecorations(md);
  assert.deepEqual(
    res.strikeTextRanges.map((r) => md.slice(r.from, r.to)),
    ["old text", "also this"],
  );
  assert.deepEqual(
    res.strikeDelimRanges.map((r) => md.slice(r.from, r.to)),
    ["~~", "~~", "~~", "~~"],
  );
});

test("scanT3MarkdownDecorations matches task checkboxes", () => {
  const md = ["- [ ] todo item", "- [x] done item", "1. [X] numbered done", "[ ] bare"].join("\n");
  const res = scanT3MarkdownDecorations(md);
  assert.deepEqual(
    res.taskUncheckedRanges.map((r) => md.slice(r.from, r.to)),
    ["[ ]", "[ ]"],
  );
  assert.deepEqual(
    res.taskCheckedRanges.map((r) => md.slice(r.from, r.to)),
    ["[x]", "[X]"],
  );
});

test("isStandaloneHorizontalRuleLine detects ---, ***, ___ cleanly", () => {
  assert.equal(isStandaloneHorizontalRuleLine("---"), true);
  assert.equal(isStandaloneHorizontalRuleLine("-----"), true);
  assert.equal(isStandaloneHorizontalRuleLine("  ***  "), true);
  assert.equal(isStandaloneHorizontalRuleLine("___"), true);
  assert.equal(isStandaloneHorizontalRuleLine("--"), false);
  assert.equal(isStandaloneHorizontalRuleLine("- item"), false);
  assert.equal(isStandaloneHorizontalRuleLine("--- heading"), false);
});

test("matchDollarSkillTriggerAtOffset works at end, middle of multiline prompt, and ignores currency/code", () => {
  const multiline = "First line\nUse $perf on this\nThird line";
  const caret = multiline.indexOf("$perf") + "$perf".length;
  assert.deepEqual(matchDollarSkillTriggerAtOffset(multiline, caret), {
    start: multiline.indexOf("$perf"),
    end: caret,
    query: "perf",
  });

  // Bare $ in middle of prompt
  const bare = "Run $ now";
  assert.deepEqual(matchDollarSkillTriggerAtOffset(bare, 5), {
    start: 4,
    end: 5,
    query: "",
  });

  // Currency is ignored
  assert.equal(matchDollarSkillTriggerAtOffset("Costs $50 today", 9), null);

  // Inside inline code is ignored
  assert.equal(matchDollarSkillTriggerAtOffset("Run `$perf` now", 10), null);

  // Inside fenced code block is ignored
  const fenced = "```sh\n$HOME\n```";
  assert.equal(matchDollarSkillTriggerAtOffset(fenced, 11), null);
});

test("applyDollarSkillReplacement inserts a proper Cloudroom /skill mention with one slash and rebases surrounding mentions", () => {
  const text = "Check @a.ts then $perf and @b.ts";
  const beforeMention: ComposerMention = {
    from: 6,
    to: 11,
    label: "@a.ts",
    kind: "path",
    path: "a.ts",
    source: "workspace",
    entryKind: "file",
  };
  const afterMention: ComposerMention = {
    from: 27,
    to: 32,
    label: "@b.ts",
    kind: "path",
    path: "b.ts",
    source: "workspace",
    entryKind: "file",
  };

  const trigger = matchDollarSkillTriggerAtOffset(text, 22);
  assert.ok(trigger);

  const result = applyDollarSkillReplacement({
    text,
    mentions: [beforeMention, afterMention],
    trigger,
    skill: {
      name: "addy-performance-optimization",
      description: "Perf",
      origin: "user",
    },
  });

  // Serialized text uses a single leading `/`, and `label` omits `/` because Cloudroom renders `/${resource.label}`.
  assert.equal(result.text, "Check @a.ts then /addy-performance-optimization and @b.ts");
  assert.equal(result.mentions.length, 3);
  assert.deepEqual(result.mentions[0], beforeMention);
  assert.deepEqual(result.mentions[1], {
    from: 17,
    to: 47,
    label: "addy-performance-optimization",
    kind: "command",
    trigger: "/",
    name: "addy-performance-optimization",
    source: "skill",
    origin: "user",
    argumentHint: null,
  });
  assert.equal(
    result.text.slice(result.mentions[1]!.from, result.mentions[1]!.to),
    "/addy-performance-optimization",
  );
  // @b.ts shifted by +25 characters
  assert.equal(result.text.slice(result.mentions[2]!.from, result.mentions[2]!.to), "@b.ts");
});

test("applyDollarSkillReplacement strips accidental leading slashes/dollars and preserves sequential skills", () => {
  assert.equal(normalizeSkillMentionName("//my-skill"), "my-skill");
  assert.equal(normalizeSkillMentionName("$my-skill"), "my-skill");

  // First skill from empty composer -> adds trailing space
  const firstTrigger = matchDollarSkillTriggerAtOffset("$tdd", 4);
  assert.ok(firstTrigger);
  const first = applyDollarSkillReplacement({
    text: "$tdd",
    mentions: [],
    trigger: firstTrigger,
    skill: { name: "/addy-tdd", description: "TDD", origin: "project" },
  });
  assert.equal(first.text, "/addy-tdd ");
  assert.equal(first.mentions.length, 1);
  assert.deepEqual(first.mentions[0], {
    from: 0,
    to: 9,
    label: "addy-tdd",
    kind: "command",
    trigger: "/",
    name: "addy-tdd",
    source: "skill",
    origin: "project",
    argumentHint: null,
  });

  // Second skill typed after first skill
  const withSecondDollar = `${first.text}$perf`;
  const secondTrigger = matchDollarSkillTriggerAtOffset(withSecondDollar, withSecondDollar.length);
  assert.ok(secondTrigger);
  const second = applyDollarSkillReplacement({
    text: withSecondDollar,
    mentions: first.mentions,
    trigger: secondTrigger,
    skill: { name: "$perf-skill", description: "Perf", origin: "cloudroom" },
  });
  assert.equal(second.text, "/addy-tdd /perf-skill ");
  assert.equal(second.mentions.length, 2);
  assert.equal(second.text.slice(second.mentions[0]!.from, second.mentions[0]!.to), "/addy-tdd");
  assert.equal(second.text.slice(second.mentions[1]!.from, second.mentions[1]!.to), "/perf-skill");
  const secondMention = second.mentions[1]!;
  assert.equal(secondMention.kind, "command");
  if (secondMention.kind === "command") {
    assert.equal(secondMention.label, "perf-skill");
    assert.equal(secondMention.trigger, "/");
    assert.equal(secondMention.origin, "user");
  }
});

test("stepSkillSelectionIndex wraps cleanly for ArrowDown and ArrowUp", () => {
  assert.equal(stepSkillSelectionIndex(0, 0, 1), 0);
  assert.equal(stepSkillSelectionIndex(0, 3, 1), 1);
  assert.equal(stepSkillSelectionIndex(2, 3, 1), 0);
  assert.equal(stepSkillSelectionIndex(0, 3, -1), 2);
  assert.equal(stepSkillSelectionIndex(1, 3, -1), 0);
  assert.equal(stepSkillSelectionIndex(99, 3, 1), 0);
});

test("filterOutSkillCommandsPayload strips skills while keeping real commands", () => {
  const payload = {
    commands: [
      { name: "plan", source: "command", origin: "builtin", description: "Plan mode" },
      { name: "addy-tdd", source: "skill", origin: "user", description: "TDD skill" },
      { name: "compact", source: "command", origin: "builtin", description: "Compact" },
      { name: "deploy", source: "command", origin: "project", description: "Deploy" },
    ],
  };
  const filtered = filterOutSkillCommandsPayload(payload) as {
    commands: Array<{ name: string; source: string }>;
  };
  assert.deepEqual(
    filtered.commands.map((c) => c.name),
    ["plan", "compact", "deploy"],
  );
});

test("isProjectCommandsApiUrl matches project commands endpoint only", () => {
  assert.equal(isProjectCommandsApiUrl("/api/v1/projects/proj_123/commands?provider=claude-code"), true);
  assert.equal(
    isProjectCommandsApiUrl("http://127.0.0.1:39886/api/v1/projects/proj_personal/commands?provider=codex"),
    true,
  );
  assert.equal(isProjectCommandsApiUrl("/api/v1/projects/proj_123/files/search?q=foo"), false);
  assert.equal(isProjectCommandsApiUrl("/api/v1/skills"), false);
});
