// Pure T3 Markdown composer decoration matchers, caret-aware `$` skill trigger logic,
// and `/` command filtering helpers. Zero DOM dependencies so every edge case is unit-tested.
import type { ComposerMention } from "@cloudroom-dev/plugin-sdk/app";
import type { DollarTriggerMatch, SkillSummary } from "./shared";

/** Exact T3 Code composer placeholder text. */
export const T3_COMPOSER_PLACEHOLDER = "Ask anything. @ files, $ skills, / commands";

export interface TextRange {
  from: number;
  to: number;
}

export interface MarkdownScanResult {
  hrRanges: TextRange[];
  fenceRanges: TextRange[];
  codeLineRanges: TextRange[];
  strikeDelimRanges: TextRange[];
  strikeTextRanges: TextRange[];
  taskUncheckedRanges: TextRange[];
  taskCheckedRanges: TextRange[];
}

const FENCE_LINE_RE = /^[ \t]*(`{3,}|~{3,})(.*)$/;
const HR_LINE_RE = /^[ \t]*(?:-{3,}|\*{3,}|_{3,})[ \t]*$/;
const TASK_PREFIX_RE = /^([ \t]*(?:(?:[-*+]|\d+[.)])[ \t]+)?)(\[[ xX]\])(?=[ \t]|$)/;

function isInsideRanges(offset: number, ranges: readonly TextRange[]): boolean {
  for (const r of ranges) {
    if (offset >= r.from && offset < r.to) return true;
  }
  return false;
}

function findInlineCodeSpans(line: string, lineStart: number): TextRange[] {
  const spans: TextRange[] = [];
  let i = 0;
  while (i < line.length) {
    if (line[i] !== "`") {
      i += 1;
      continue;
    }
    let tickEnd = i;
    while (tickEnd < line.length && line[tickEnd] === "`") tickEnd += 1;
    const ticks = line.slice(i, tickEnd);
    const closeIdx = line.indexOf(ticks, tickEnd);
    if (closeIdx > tickEnd) {
      spans.push({ from: lineStart + i, to: lineStart + closeIdx + ticks.length });
      i = closeIdx + ticks.length;
    } else {
      i = tickEnd;
    }
  }
  return spans;
}

/**
 * Scan serialized Markdown composer text once to compute all T3 visual decoration ranges:
 * - Horizontal rules (`---`, `***`, `___`) outside fenced code blocks
 * - Fenced code block delimiters & content lines
 * - Strikethrough (`~~text~~`) outside code blocks & inline code
 * - Task checkboxes (`[ ]`, `[x]`, `[X]`)
 */
export function scanT3MarkdownDecorations(text: string): MarkdownScanResult {
  const hrRanges: TextRange[] = [];
  const fenceRanges: TextRange[] = [];
  const codeLineRanges: TextRange[] = [];
  const strikeDelimRanges: TextRange[] = [];
  const strikeTextRanges: TextRange[] = [];
  const taskUncheckedRanges: TextRange[] = [];
  const taskCheckedRanges: TextRange[] = [];

  if (!text) {
    return {
      hrRanges,
      fenceRanges,
      codeLineRanges,
      strikeDelimRanges,
      strikeTextRanges,
      taskUncheckedRanges,
      taskCheckedRanges,
    };
  }

  const lines = text.split("\n");
  let offset = 0;
  let openFence: { char: string; length: number } | null = null;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    const lineStart = offset;
    const lineEnd = offset + line.length;
    offset = lineEnd + 1;

    const fenceMatch = FENCE_LINE_RE.exec(line);
    if (openFence !== null) {
      const isClosingFence =
        fenceMatch !== null &&
        fenceMatch[1] !== undefined &&
        fenceMatch[1][0] === openFence.char &&
        fenceMatch[1].length >= openFence.length &&
        (fenceMatch[2] ?? "").trim().length === 0;
      if (isClosingFence) {
        if (lineEnd > lineStart) {
          fenceRanges.push({ from: lineStart, to: lineEnd });
        }
        openFence = null;
      } else if (lineEnd > lineStart) {
        codeLineRanges.push({ from: lineStart, to: lineEnd });
      }
      continue;
    }

    if (fenceMatch && fenceMatch[1]) {
      const fenceToken = fenceMatch[1];
      const rest = fenceMatch[2] ?? "";
      // Backtick info strings cannot contain backticks per CommonMark.
      if (fenceToken[0] !== "`" || !rest.includes("`")) {
        openFence = { char: fenceToken[0]!, length: fenceToken.length };
        if (lineEnd > lineStart) {
          fenceRanges.push({ from: lineStart, to: lineEnd });
        }
        continue;
      }
    }

    if (line.length === 0) continue;

    // Horizontal rule line (`---`, `***`, `___`).
    if (HR_LINE_RE.test(line)) {
      hrRanges.push({ from: lineStart, to: lineEnd });
      continue;
    }

    // Task checkbox at start of line or list item (`- [ ] `, `1. [x] `, `[ ] `).
    const taskMatch = TASK_PREFIX_RE.exec(line);
    if (taskMatch && taskMatch[2]) {
      const boxStart = lineStart + (taskMatch[1]?.length ?? 0);
      const boxEnd = boxStart + taskMatch[2].length;
      if (taskMatch[2][1] === " ") {
        taskUncheckedRanges.push({ from: boxStart, to: boxEnd });
      } else {
        taskCheckedRanges.push({ from: boxStart, to: boxEnd });
      }
    }

    // Strikethrough (`~~text~~`), skipping inline code spans and triple tildes.
    if (line.includes("~~")) {
      const inlineCode = findInlineCodeSpans(line, lineStart);
      const strikeRe = /(?<!~)~~(?!~)([^\n~](?:[^\n~]*[^\n~\s])?)~~(?!~)/g;
      let m: RegExpExecArray | null;
      while ((m = strikeRe.exec(line)) !== null) {
        const fullStart = lineStart + m.index;
        const fullEnd = fullStart + m[0].length;
        if (isInsideRanges(fullStart, inlineCode) || isInsideRanges(fullEnd - 1, inlineCode)) {
          continue;
        }
        const innerStart = fullStart + 2;
        const innerEnd = fullEnd - 2;
        if (innerEnd > innerStart) {
          strikeDelimRanges.push({ from: fullStart, to: innerStart });
          strikeTextRanges.push({ from: innerStart, to: innerEnd });
          strikeDelimRanges.push({ from: innerEnd, to: fullEnd });
        }
      }
    }
  }

  return {
    hrRanges,
    fenceRanges,
    codeLineRanges,
    strikeDelimRanges,
    strikeTextRanges,
    taskUncheckedRanges,
    taskCheckedRanges,
  };
}

// Single-entry memo cache so the 7 effect callbacks for one ProseMirror doc edit share 1 scan.
let lastScanText: string | null = null;
let lastScanResult: MarkdownScanResult | null = null;

function cachedScan(text: string): MarkdownScanResult {
  if (lastScanText === text && lastScanResult !== null) {
    return lastScanResult;
  }
  const result = scanT3MarkdownDecorations(text);
  lastScanText = text;
  lastScanResult = result;
  return result;
}

/**
 * Check whether the current paragraph text is a standalone horizontal rule (`---`, `***`, `___`).
 */
export function isStandaloneHorizontalRuleLine(lineText: string): boolean {
  return HR_LINE_RE.test(lineText);
}

/**
 * Cloudroom `app.composer.customize({ richText: { effects } })` rule list for T3 Markdown visuals
 * that Cloudroom's built-in TipTap rich-text mode leaves unstyled (horizontal rules, strikethrough,
 * fenced code blocks, and task list checkboxes).
 */
export const T3_MARKDOWN_RICH_TEXT_EFFECTS = [
  {
    id: "t3-md-hr",
    className: "t3-md-hr",
    match: (text: string) => cachedScan(text).hrRanges,
  },
  {
    id: "t3-md-code-fence",
    className: "t3-md-code-fence",
    match: (text: string) => cachedScan(text).fenceRanges,
  },
  {
    id: "t3-md-code-block-line",
    className: "t3-md-code-block-line",
    match: (text: string) => cachedScan(text).codeLineRanges,
  },
  {
    id: "t3-md-strike-delim",
    className: "t3-md-strike-delim",
    match: (text: string) => cachedScan(text).strikeDelimRanges,
  },
  {
    id: "t3-md-strike",
    className: "t3-md-strike",
    match: (text: string) => cachedScan(text).strikeTextRanges,
  },
  {
    id: "t3-md-task-unchecked",
    className: "t3-md-task-unchecked",
    match: (text: string) => cachedScan(text).taskUncheckedRanges,
  },
  {
    id: "t3-md-task-checked",
    className: "t3-md-task-checked",
    match: (text: string) => cachedScan(text).taskCheckedRanges,
  },
] as const;

/**
 * Caret-aware `$` skill trigger matcher.
 * Works anywhere in a multiline Markdown prompt (start, middle, end, inside lists/headings),
 * ignores currency literals (`$50`), and stays quiet inside fenced code blocks or inline code.
 */
export function matchDollarSkillTriggerAtOffset(
  text: string,
  caretOffset: number = text.length,
): DollarTriggerMatch | null {
  if (!text) return null;
  const clamped = Math.max(0, Math.min(text.length, caretOffset));

  // Ignore when inside a fenced code block.
  const scan = cachedScan(text);
  if (
    isInsideRanges(clamped, scan.codeLineRanges) ||
    isInsideRanges(Math.max(0, clamped - 1), scan.codeLineRanges) ||
    isInsideRanges(clamped, scan.fenceRanges)
  ) {
    return null;
  }

  const lineStart = text.lastIndexOf("\n", Math.max(0, clamped - 1)) + 1;
  const nextNewline = text.indexOf("\n", clamped);
  const lineEnd = nextNewline === -1 ? text.length : nextNewline;
  const line = text.slice(lineStart, lineEnd);
  const inlineCode = findInlineCodeSpans(line, lineStart);
  if (isInsideRanges(Math.max(lineStart, clamped - 1), inlineCode)) {
    return null;
  }

  const beforeCaretInLine = text.slice(lineStart, clamped);
  const match = /(?:^|[\s(\[{])\$([a-zA-Z0-9_.:-]*)$/.exec(beforeCaretInLine);
  if (!match) return null;

  const query = match[1] ?? "";
  if (query.length > 0 && /^\d+$/.test(query)) return null;

  const dollarOffset = clamped - query.length - 1;
  if (dollarOffset < 0 || text[dollarOffset] !== "$") return null;

  // If the caret is mid-token (e.g. `$ad|dy`), consume the rest of the contiguous token on apply.
  const afterCaretInLine = text.slice(clamped, lineEnd);
  const tailMatch = /^[a-zA-Z0-9_.:-]*/.exec(afterCaretInLine);
  const end = clamped + (tailMatch?.[0]?.length ?? 0);

  return {
    start: dollarOffset,
    end,
    query,
  };
}

export interface ApplyDollarSkillResult {
  text: string;
  mentions: ComposerMention[];
  caretAfter: number;
}

/**
 * Compute the next highlighted skill index for ArrowDown / ArrowUp navigation with wrap-around.
 */
export function stepSkillSelectionIndex(
  currentIndex: number,
  itemCount: number,
  delta: 1 | -1,
): number {
  if (itemCount <= 0) return 0;
  const clamped = Math.max(0, Math.min(currentIndex, itemCount - 1));
  return (clamped + delta + itemCount) % itemCount;
}

/**
 * Strip any accidental leading `/` or `$` prefix so a skill mention always has a clean name
 * and Cloudroom's `/${resource.label}` renderer displays exactly ONE leading slash mark.
 */
export function normalizeSkillMentionName(rawName: string): string {
  return rawName.trim().replace(/^[/\$]+/, "");
}

/**
 * Replace the active `$query` token with a proper Cloudroom `/skill-name` skill mention pill
 * while preserving and rebasing all surrounding mentions before and after the insertion.
 *
 * Cloudroom's composer host (`promptMentionResource`) requires `trigger: "/"`, serialized text
 * matching `/${name}`, and `label: name` (without leading `/`, because `PromptMentionPillNodeView`
 * renders `` `/${resource.label}` ``).
 */
export function applyDollarSkillReplacement(params: {
  text: string;
  mentions: readonly ComposerMention[];
  trigger: DollarTriggerMatch;
  skill: SkillSummary;
}): ApplyDollarSkillResult {
  const { text, mentions, trigger, skill } = params;
  const skillName = normalizeSkillMentionName(skill.name);
  if (!skillName) {
    return {
      text,
      mentions: [...mentions],
      caretAfter: trigger.end,
    };
  }

  const before = text.slice(0, trigger.start);
  const after = text.slice(trigger.end);
  const insertion = `/${skillName}`;
  const needsTrailingSpace = after.length === 0 || !/^\s/.test(after);
  const replacement = needsTrailingSpace ? `${insertion} ` : insertion;
  const nextText = `${before}${replacement}${after}`;
  const delta = replacement.length - (trigger.end - trigger.start);

  const rebased: ComposerMention[] = [];
  for (const mention of mentions) {
    if (mention.to <= trigger.start) {
      rebased.push(mention);
    } else if (mention.from >= trigger.end) {
      rebased.push({
        ...mention,
        from: mention.from + delta,
        to: mention.to + delta,
      });
    }
    // Mentions overlapping the replaced `$query` range are dropped.
  }

  rebased.push({
    from: trigger.start,
    to: trigger.start + insertion.length,
    label: skillName,
    kind: "command",
    trigger: "/",
    name: skillName,
    source: "skill",
    origin: skill.origin === "project" ? "project" : "user",
    argumentHint: null,
  });

  rebased.sort((a, b) => a.from - b.from || a.to - b.to);

  return {
    text: nextText,
    mentions: rebased,
    caretAfter: trigger.start + replacement.length,
  };
}

/**
 * Filter `source === "skill"` entries out of Cloudroom's `/api/v1/projects/:id/commands` payload
 * so `/` shows ONLY commands and `$` owns 100% of skills (matching T3 Code).
 */
export function filterOutSkillCommandsPayload(payload: unknown): unknown {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return payload;
  }
  const record = payload as Record<string, unknown>;
  if (!Array.isArray(record.commands)) {
    return payload;
  }
  const filtered = record.commands.filter((entry) => {
    if (!entry || typeof entry !== "object") return true;
    return (entry as { source?: unknown }).source !== "skill";
  });
  if (filtered.length === record.commands.length) {
    return payload;
  }
  return {
    ...record,
    commands: filtered,
  };
}

/**
 * Match Cloudroom's `/api/v1/projects/:id/commands` API URL (relative or same-origin).
 */
export function isProjectCommandsApiUrl(rawUrl: string): boolean {
  try {
    const pathname = rawUrl.startsWith("http://") || rawUrl.startsWith("https://")
      ? new URL(rawUrl).pathname
      : rawUrl.split("?")[0] ?? "";
    return /^\/api\/v1\/projects\/[^/]+\/commands\/?$/.test(pathname);
  } catch {
    return false;
  }
}
