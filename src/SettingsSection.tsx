import { useState } from "react";
import { experimental_useSidebarThreads as useSidebarThreads } from "@cloudroom-dev/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import { RefreshCwIcon } from "./lucide-icons";
import { ProjectIconPickerDialog, ProjectMark } from "./project-icon";
import { useT3InboxStore } from "./use-t3-inbox-store";

export function ProjectIconsSettingsSection() {
  const { projects } = useSidebarThreads();
  const store = useT3InboxStore();
  const [editingProjectId, setEditingProjectId] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const editingProject = projects.find((p) => p.id === editingProjectId) ?? null;

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs text-muted-foreground">
          Icons show on every thread card in the T3 Inbox sidebar. Auto mode uses your repo&apos;s
          favicon or a colored monogram.
        </p>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={refreshing}
          onClick={() => {
            setRefreshing(true);
            void store.refreshFavicons().finally(() => setRefreshing(false));
          }}
        >
          <RefreshCwIcon className={refreshing ? "size-3.5 animate-spin" : "size-3.5"} />
          Refresh favicons
        </Button>
      </div>

      {projects.length === 0 ? (
        <p className="rounded-lg border border-dashed border-border p-4 text-center text-xs text-muted-foreground">
          No projects found yet.
        </p>
      ) : (
        <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-card">
          {projects.map((project) => {
            const config = store.projectIconsById.get(project.id) ?? null;
            const favicon = store.faviconsByProjectId.get(project.id) ?? null;
            return (
              <li key={project.id} className="flex items-center gap-3 px-3 py-2 text-sm">
                <ProjectMark
                  projectName={project.name}
                  iconConfig={config}
                  faviconDataUrl={favicon}
                  className="size-5"
                />
                <div className="min-w-0 flex-1">
                  <div className="truncate font-medium text-foreground">{project.name}</div>
                  <div className="text-xs text-muted-foreground">
                    {config
                      ? `Custom ${config.kind}${config.color ? ` · ${config.color}` : ""}`
                      : favicon
                        ? "Auto · repo favicon"
                        : "Auto · monogram"}
                  </div>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setEditingProjectId(project.id)}
                >
                  Customize
                </Button>
              </li>
            );
          })}
        </ul>
      )}

      {editingProject ? (
        <ProjectIconPickerDialog
          open
          projectName={editingProject.name}
          currentConfig={store.projectIconsById.get(editingProject.id) ?? null}
          faviconDataUrl={store.faviconsByProjectId.get(editingProject.id) ?? null}
          onClose={() => setEditingProjectId(null)}
          onSave={(next) => store.setProjectIcon(editingProject.id, next)}
          onReset={() => store.clearProjectIcon(editingProject.id)}
        />
      ) : null}
    </div>
  );
}
