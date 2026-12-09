import { useEffect, useRef, useState, type ChangeEvent, type DragEvent } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import {
  PROJECT_LUCIDE_ICONS,
  projectLucideIconById,
  FolderCodeIcon,
} from "./lucide-icons";
import {
  PROJECT_ICON_COLOR_VALUES,
  type ProjectIconColor,
  type ProjectIconConfig,
  type ProjectIconKind,
} from "./shared";

export const PROJECT_ICON_COLORS: ReadonlyArray<{
  readonly value: ProjectIconColor;
  readonly label: string;
  readonly className: string;
  readonly swatchClassName: string;
}> = [
  { value: "gray", label: "Gray", className: "text-gray-600 dark:text-gray-400", swatchClassName: "bg-gray-500" },
  { value: "red", label: "Red", className: "text-red-600 dark:text-red-400", swatchClassName: "bg-red-500" },
  { value: "orange", label: "Orange", className: "text-orange-600 dark:text-orange-400", swatchClassName: "bg-orange-500" },
  { value: "amber", label: "Amber", className: "text-amber-600 dark:text-amber-400", swatchClassName: "bg-amber-500" },
  { value: "yellow", label: "Yellow", className: "text-yellow-600 dark:text-yellow-400", swatchClassName: "bg-yellow-500" },
  { value: "lime", label: "Lime", className: "text-lime-600 dark:text-lime-400", swatchClassName: "bg-lime-500" },
  { value: "green", label: "Green", className: "text-green-600 dark:text-green-400", swatchClassName: "bg-green-500" },
  { value: "emerald", label: "Emerald", className: "text-emerald-600 dark:text-emerald-400", swatchClassName: "bg-emerald-500" },
  { value: "teal", label: "Teal", className: "text-teal-600 dark:text-teal-400", swatchClassName: "bg-teal-500" },
  { value: "cyan", label: "Cyan", className: "text-cyan-600 dark:text-cyan-400", swatchClassName: "bg-cyan-500" },
  { value: "sky", label: "Sky", className: "text-sky-600 dark:text-sky-400", swatchClassName: "bg-sky-500" },
  { value: "blue", label: "Blue", className: "text-blue-600 dark:text-blue-400", swatchClassName: "bg-blue-500" },
  { value: "indigo", label: "Indigo", className: "text-indigo-600 dark:text-indigo-400", swatchClassName: "bg-indigo-500" },
  { value: "violet", label: "Violet", className: "text-violet-600 dark:text-violet-400", swatchClassName: "bg-violet-500" },
  { value: "purple", label: "Purple", className: "text-purple-600 dark:text-purple-400", swatchClassName: "bg-purple-500" },
  { value: "fuchsia", label: "Fuchsia", className: "text-fuchsia-600 dark:text-fuchsia-400", swatchClassName: "bg-fuchsia-500" },
  { value: "pink", label: "Pink", className: "text-pink-600 dark:text-pink-400", swatchClassName: "bg-pink-500" },
  { value: "rose", label: "Rose", className: "text-rose-600 dark:text-rose-400", swatchClassName: "bg-rose-500" },
];

const COLOR_CLASS_MAP = Object.fromEntries(
  PROJECT_ICON_COLORS.map((c) => [c.value, c.className]),
) as Record<ProjectIconColor, string>;

export function projectIconColorClassName(color: ProjectIconColor): string {
  return COLOR_CLASS_MAP[color] ?? COLOR_CLASS_MAP.blue;
}

export const PROJECT_EMOJIS = [
  "💻", "🛠️", "🚀", "🤖", "✨", "⚡",
  "🌐", "📱", "🖥️", "⌨️", "⚙️", "🗄️",
  "☁️", "📦", "📚", "🧪", "🔒", "🎮",
  "🎵", "🎬", "🖼️", "🛍️", "🔥", "💡",
  "🧩", "📊", "🧠", "🦄", "🐙", "🌱",
] as const;

const monogramSegmenter =
  typeof Intl !== "undefined" && "Segmenter" in Intl
    ? new Intl.Segmenter(undefined, { granularity: "grapheme" })
    : null;

function splitGraphemes(value: string): string[] {
  if (!monogramSegmenter) return Array.from(value);
  return Array.from(monogramSegmenter.segment(value), (s) => s.segment);
}

/** Exact T3 Code monogram derivation (splits camelCase, hyphens, underscores, spaces). */
export function deriveProjectMonogram(projectName: string): string {
  const cleaned = projectName.normalize("NFKC").trim();
  if (!cleaned) return "PR";
  const words = cleaned
    .replace(/([a-z0-9])([A-Z])/gu, "$1 $2")
    .match(/[\p{L}\p{N}]+/gu);
  if (!words || words.length === 0) return "PR";

  const firstGlyphs = splitGraphemes(words[0]!);
  const first = firstGlyphs[0] ?? "P";
  if (/^[\p{scx=Han}\p{scx=Hiragana}\p{scx=Katakana}\p{scx=Hangul}]/u.test(first)) {
    return first;
  }
  const second =
    firstGlyphs.slice(1).find((g) => /\p{N}/u.test(g)) ??
    (words.length > 1 ? splitGraphemes(words[words.length - 1]!)[0] : firstGlyphs[firstGlyphs.length - 1]) ??
    first;

  return `${first.toUpperCase()}${second.toUpperCase()}`;
}

export function deriveProjectColor(projectName: string): ProjectIconColor {
  const seed = projectName.normalize("NFKC").trim().toLowerCase() || "project";
  let index = 0;
  for (const ch of seed) {
    index = (index * 31 + (ch.codePointAt(0) ?? 0)) % PROJECT_ICON_COLOR_VALUES.length;
  }
  return PROJECT_ICON_COLOR_VALUES[index] ?? "blue";
}

export function ProjectMonogram({
  text,
  color,
  className,
}: {
  text: string;
  color: ProjectIconColor;
  className?: string;
}) {
  const len = splitGraphemes(text).length;
  return (
    <span
      aria-hidden="true"
      className={cn("inline-flex size-4 shrink-0 items-center justify-center", className)}
    >
      <svg
        viewBox="0 0 16 16"
        className={cn(
          "size-full overflow-hidden rounded-[25%] font-mono select-none",
          projectIconColorClassName(color),
        )}
        style={{
          backgroundColor: "color-mix(in srgb, currentColor 15%, transparent)",
        }}
      >
        <text
          x="8"
          y="10.9"
          textAnchor="middle"
          fill="currentColor"
          className="font-mono"
          fontSize="8.25"
          fontWeight="700"
          textLength={len <= 1 ? 6 : 11.5}
          lengthAdjust="spacingAndGlyphs"
          textRendering="geometricPrecision"
        >
          {text}
        </text>
      </svg>
    </span>
  );
}

/**
 * T3 Code 1-to-1 project mark:
 * 1. Custom emoji / icon / monogram override if configured
 * 2. Auto-detected repository favicon data URL if found
 * 3. Deterministic colored T3 ProjectMonogram fallback
 */
export function ProjectMark({
  projectName,
  iconConfig,
  faviconDataUrl,
  className,
}: {
  projectName: string | null;
  iconConfig?: ProjectIconConfig | null;
  faviconDataUrl?: string | null;
  className?: string;
}) {
  const [imgFailed, setImgFailed] = useState(false);
  const imgSrc = iconConfig?.kind === "image" ? iconConfig.value : faviconDataUrl ?? "";
  useEffect(() => {
    setImgFailed(false);
  }, [imgSrc]);

  if (iconConfig?.kind === "image" && iconConfig.value.startsWith("data:image/") && !imgFailed) {
    return (
      <img
        src={iconConfig.value}
        alt=""
        aria-hidden="true"
        onError={() => setImgFailed(true)}
        className={cn("size-4 shrink-0 rounded-[25%] object-cover", className)}
      />
    );
  }

  if (iconConfig?.kind === "emoji" && iconConfig.value.trim()) {
    return (
      <span
        aria-hidden="true"
        className={cn(
          "inline-flex size-4 shrink-0 items-center justify-center text-[13px] leading-none select-none",
          className,
        )}
      >
        {iconConfig.value}
      </span>
    );
  }

  if (iconConfig?.kind === "icon" && iconConfig.value) {
    const Glyph = projectLucideIconById(iconConfig.value);
    const colorClass = projectIconColorClassName(
      iconConfig.color ?? deriveProjectColor(projectName ?? "project"),
    );
    return (
      <span
        aria-hidden="true"
        className={cn(
          "inline-flex size-4 shrink-0 items-center justify-center",
          colorClass,
          className,
        )}
      >
        <Glyph className="size-3.5" />
      </span>
    );
  }

  if (iconConfig?.kind === "monogram" && iconConfig.value.trim()) {
    return (
      <ProjectMonogram
        text={iconConfig.value.trim().slice(0, 2).toUpperCase()}
        color={iconConfig.color ?? deriveProjectColor(projectName ?? "project")}
        className={className}
      />
    );
  }

  if (faviconDataUrl && !imgFailed) {
    return (
      <img
        src={faviconDataUrl}
        alt=""
        aria-hidden="true"
        onError={() => setImgFailed(true)}
        className={cn("size-4 shrink-0 rounded-[25%] object-contain", className)}
      />
    );
  }

  if (projectName && projectName.trim().length > 0) {
    return (
      <ProjectMonogram
        text={deriveProjectMonogram(projectName)}
        color={deriveProjectColor(projectName)}
        className={className}
      />
    );
  }

  return <FolderCodeIcon aria-hidden="true" className={cn("size-4 shrink-0 text-muted-foreground", className)} />;
}

async function resizeImageFileToDataUrl(file: File): Promise<string> {
  if (!file.type.startsWith("image/")) {
    throw new Error("Please select an image file (PNG, JPG, WebP, SVG, or GIF).");
  }
  if (file.type === "image/svg+xml" && file.size <= 48_000) {
    return await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result ?? ""));
      reader.onerror = () => reject(new Error("Could not read image file."));
      reader.readAsDataURL(file);
    });
  }
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("Could not decode image file."));
      el.src = objectUrl;
    });
    const size = 128;
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas context unavailable.");
    const sw = img.naturalWidth || size;
    const sh = img.naturalHeight || size;
    const cropSize = Math.min(sw, sh);
    const sx = (sw - cropSize) / 2;
    const sy = (sh - cropSize) / 2;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(img, sx, sy, cropSize, cropSize, 0, 0, size, size);
    const webp = canvas.toDataURL("image/webp", 0.9);
    if (webp.startsWith("data:image/webp") && webp.length < 240_000) {
      return webp;
    }
    return canvas.toDataURL("image/png");
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export function ProjectIconPickerDialog({
  open,
  projectName,
  currentConfig,
  faviconDataUrl,
  onClose,
  onSave,
  onReset,
}: {
  open: boolean;
  projectName: string;
  currentConfig: ProjectIconConfig | null;
  faviconDataUrl: string | null;
  onClose: () => void;
  onSave: (next: { kind: ProjectIconKind; value: string; color: ProjectIconColor | null }) => void;
  onReset: () => void;
}) {
  const defaultColor = currentConfig?.color ?? deriveProjectColor(projectName);
  const [tab, setTab] = useState<ProjectIconKind>(currentConfig?.kind ?? "auto");
  const [emoji, setEmoji] = useState(
    currentConfig?.kind === "emoji" ? currentConfig.value : "🚀",
  );
  const [iconId, setIconId] = useState(
    currentConfig?.kind === "icon" ? currentConfig.value : "folder-code",
  );
  const [monogram, setMonogram] = useState(
    currentConfig?.kind === "monogram" ? currentConfig.value : deriveProjectMonogram(projectName),
  );
  const [imageDataUrl, setImageDataUrl] = useState(
    currentConfig?.kind === "image" ? currentConfig.value : "",
  );
  const [imageError, setImageError] = useState<string | null>(null);
  const [draggingFile, setDraggingFile] = useState(false);
  const [color, setColor] = useState<ProjectIconColor>(defaultColor);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setTab(currentConfig?.kind ?? "auto");
    setEmoji(currentConfig?.kind === "emoji" ? currentConfig.value : "🚀");
    setIconId(currentConfig?.kind === "icon" ? currentConfig.value : "folder-code");
    setMonogram(
      currentConfig?.kind === "monogram" ? currentConfig.value : deriveProjectMonogram(projectName),
    );
    setImageDataUrl(currentConfig?.kind === "image" ? currentConfig.value : "");
    setColor(currentConfig?.color ?? deriveProjectColor(projectName));
    setImageError(null);
  }, [open, currentConfig, projectName]);

  const handleImageFile = async (file: File | null | undefined) => {
    if (!file) return;
    setImageError(null);
    try {
      const dataUrl = await resizeImageFileToDataUrl(file);
      setImageDataUrl(dataUrl);
      setTab("image");
    } catch (err) {
      setImageError(err instanceof Error ? err.message : "Could not process image.");
    }
  };

  const handleFileInputChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    void handleImageFile(file);
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDraggingFile(false);
    const file = event.dataTransfer.files?.[0];
    void handleImageFile(file);
  };

  const previewConfig: ProjectIconConfig | null =
    tab === "auto"
      ? null
      : tab === "image"
        ? imageDataUrl
          ? {
              projectId: "preview",
              kind: "image",
              value: imageDataUrl,
              color: null,
              updatedAt: 0,
            }
          : null
        : {
            projectId: "preview",
            kind: tab,
            value: tab === "emoji" ? emoji : tab === "icon" ? iconId : monogram || "PR",
            color: tab === "emoji" ? null : color,
            updatedAt: 0,
          };

  const canSave = tab !== "image" || imageDataUrl.startsWith("data:image/");

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-sm">
            <ProjectMark
              projectName={projectName}
              iconConfig={previewConfig}
              faviconDataUrl={faviconDataUrl}
              className="size-5"
            />
            <span>Icon for {projectName}</span>
          </DialogTitle>
        </DialogHeader>

        <div className="flex flex-col gap-3 py-1">
          <div className="grid grid-cols-5 gap-1 rounded-lg bg-muted p-1 text-xs">
            {(["auto", "image", "emoji", "icon", "monogram"] as const).map((mode) => (
              <button
                key={mode}
                type="button"
                onClick={() => setTab(mode)}
                className={cn(
                  "cursor-pointer rounded-md px-1.5 py-1 font-medium capitalize transition-colors",
                  tab === mode
                    ? "bg-background text-foreground shadow-xs"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {mode === "auto" ? "Auto" : mode}
              </button>
            ))}
          </div>

          {tab === "image" ? (
            <div className="flex flex-col gap-2.5">
              <input
                ref={fileInputRef}
                type="file"
                accept="image/png,image/jpeg,image/webp,image/svg+xml,image/gif"
                className="hidden"
                onChange={handleFileInputChange}
              />
              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setDraggingFile(true);
                }}
                onDragLeave={() => setDraggingFile(false)}
                onDrop={handleDrop}
                className={cn(
                  "flex flex-col items-center justify-center gap-2.5 rounded-lg border border-dashed p-4 text-center transition-colors",
                  draggingFile
                    ? "border-primary bg-primary/5"
                    : "border-border bg-muted/25 hover:border-muted-foreground/50",
                )}
              >
                {imageDataUrl ? (
                  <img
                    src={imageDataUrl}
                    alt=""
                    className="size-14 rounded-lg border border-border object-cover shadow-xs"
                  />
                ) : (
                  <div className="flex size-12 items-center justify-center rounded-lg border border-border bg-background text-xs font-medium text-muted-foreground">
                    IMG
                  </div>
                )}
                <div className="space-y-0.5">
                  <p className="text-xs font-medium text-foreground">
                    {imageDataUrl ? "Custom icon ready" : "Upload a project logo or image"}
                  </p>
                  <p className="text-[11px] text-muted-foreground">
                    PNG, JPG, WebP, SVG, or GIF — auto-cropped to a crisp square icon
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => fileInputRef.current?.click()}
                  >
                    {imageDataUrl ? "Choose another image…" : "Choose image…"}
                  </Button>
                  {imageDataUrl ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={() => setImageDataUrl("")}
                    >
                      Remove
                    </Button>
                  ) : null}
                </div>
              </div>
              {imageError ? (
                <p role="alert" className="text-xs text-destructive">
                  {imageError}
                </p>
              ) : null}
            </div>
          ) : null}

          {tab === "auto" ? (
            <div className="flex items-center gap-3 rounded-lg border border-border bg-muted/30 p-3 text-xs text-muted-foreground">
              <ProjectMark
                projectName={projectName}
                iconConfig={null}
                faviconDataUrl={faviconDataUrl}
                className="size-6"
              />
              <div>
                <div className="font-medium text-foreground">
                  {faviconDataUrl ? "Detected repository favicon" : "Automatic colored monogram"}
                </div>
                <div>
                  {faviconDataUrl
                    ? "Uses the favicon found in your project repo."
                    : "No favicon found in repo — uses a deterministic T3 monogram."}
                </div>
              </div>
            </div>
          ) : null}

          {tab === "emoji" ? (
            <div className="flex flex-col gap-2">
              <Input
                value={emoji}
                onChange={(e) => {
                  const first = splitGraphemes(e.target.value.trim())[0] ?? "";
                  setEmoji(first);
                }}
                placeholder="Paste any emoji…"
                className="h-8 text-sm"
                aria-label="Custom emoji"
              />
              <div className="grid grid-cols-6 gap-1">
                {PROJECT_EMOJIS.map((item) => (
                  <button
                    key={item}
                    type="button"
                    onClick={() => setEmoji(item)}
                    className={cn(
                      "flex h-8 items-center justify-center rounded-md text-base transition-colors hover:bg-accent",
                      emoji === item && "bg-accent ring-1 ring-primary",
                    )}
                  >
                    {item}
                  </button>
                ))}
              </div>
            </div>
          ) : null}

          {tab === "icon" ? (
            <div className="flex flex-col gap-2.5">
              <div className="grid grid-cols-6 gap-1">
                {PROJECT_LUCIDE_ICONS.map(({ id, label, Icon }) => (
                  <button
                    key={id}
                    type="button"
                    title={label}
                    aria-label={label}
                    onClick={() => setIconId(id)}
                    className={cn(
                      "flex h-8 items-center justify-center rounded-md transition-colors hover:bg-accent",
                      projectIconColorClassName(color),
                      iconId === id && "bg-accent ring-1 ring-primary",
                    )}
                  >
                    <Icon className="size-4" />
                  </button>
                ))}
              </div>
              <ColorSwatchGrid selected={color} onSelect={setColor} />
            </div>
          ) : null}

          {tab === "monogram" ? (
            <div className="flex flex-col gap-2.5">
              <Input
                value={monogram}
                maxLength={4}
                onChange={(e) => setMonogram(splitGraphemes(e.target.value.trim()).slice(0, 2).join("").toUpperCase())}
                placeholder="2 letters (e.g. LF)"
                className="h-8 font-mono text-sm uppercase"
                aria-label="Monogram text"
              />
              <ColorSwatchGrid selected={color} onSelect={setColor} />
            </div>
          ) : null}
        </div>

        <DialogFooter className="flex items-center justify-between gap-2 sm:justify-between">
          {currentConfig ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => {
                onReset();
                onClose();
              }}
            >
              Reset to auto
            </Button>
          ) : (
            <span />
          )}
          <div className="flex items-center gap-2">
            <Button type="button" variant="outline" size="sm" onClick={onClose}>
              Cancel
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={!canSave}
              onClick={() => {
                if (tab === "auto") {
                  onReset();
                } else if (tab === "image") {
                  if (!imageDataUrl) return;
                  onSave({
                    kind: "image",
                    value: imageDataUrl,
                    color: null,
                  });
                } else {
                  onSave({
                    kind: tab,
                    value: tab === "emoji" ? emoji || "🚀" : tab === "icon" ? iconId : monogram || deriveProjectMonogram(projectName),
                    color: tab === "emoji" ? null : color,
                  });
                }
                onClose();
              }}
            >
              Save icon
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ColorSwatchGrid({
  selected,
  onSelect,
}: {
  selected: ProjectIconColor;
  onSelect: (color: ProjectIconColor) => void;
}) {
  return (
    <div className="flex flex-wrap gap-1.5">
      {PROJECT_ICON_COLORS.map((c) => (
        <button
          key={c.value}
          type="button"
          title={c.label}
          aria-label={c.label}
          onClick={() => onSelect(c.value)}
          className={cn(
            "size-5 rounded-full transition-transform hover:scale-110",
            c.swatchClassName,
            selected === c.value && "ring-2 ring-foreground ring-offset-2 ring-offset-background",
          )}
        />
      ))}
    </div>
  );
}
