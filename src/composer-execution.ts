// Capture, sanitize, merge, and restore full Cloudroom NewThreadComposer execution
// state (provider, model, reasoning effort, service tier, permission/access mode,
// and Local / Worktree / Cloud / VPS target) per T3 Compose draft.
import type {
  ComposerSelection,
  JsonValue,
  NewThreadComposerProps,
} from "@cloudroom-dev/plugin-sdk/app";

type CreateThreadEnvironmentArgs = NonNullable<NewThreadComposerProps["defaultEnvironment"]>;
type ReasoningLevel = NonNullable<NewThreadComposerProps["defaultReasoningLevel"]>;
type ServiceTier = NonNullable<NewThreadComposerProps["defaultServiceTier"]>;
type PermissionMode = NonNullable<NewThreadComposerProps["defaultPermissionMode"]>;

export type SavedExecutionTarget = "local" | "cloud" | "vps";

export interface SavedDraftExecutionState {
  providerId?: string;
  model?: string;
  reasoningLevel?: ReasoningLevel;
  serviceTier?: ServiceTier;
  permissionMode?: PermissionMode;
  executionTarget?: SavedExecutionTarget;
  environment?: CreateThreadEnvironmentArgs;
  cloudBaseBranch?: string | null;
  cloudEnvironmentId?: string | null;
}

const REASONING_LEVELS = new Set<string>([
  "none",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
  "ultra",
  "ultracode",
]);

const SERVICE_TIERS = new Set<string>(["default", "fast", "ultrafast"]);
const PERMISSION_MODES = new Set<string>(["accept-edits", "auto", "full"]);
const EXECUTION_TARGETS = new Set<string>(["local", "cloud", "vps"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function isJsonSafe(value: unknown, depth = 0): value is JsonValue {
  if (depth > 8) return false;
  if (value === null || typeof value === "string" || typeof value === "boolean") {
    return true;
  }
  if (typeof value === "number") return Number.isFinite(value);
  if (Array.isArray(value)) {
    return value.every((item) => isJsonSafe(item, depth + 1));
  }
  if (isRecord(value)) {
    return Object.values(value).every((v) => isJsonSafe(v, depth + 1));
  }
  return false;
}

function sanitizeEnvironmentArgs(raw: unknown): CreateThreadEnvironmentArgs | undefined {
  if (!isRecord(raw) || typeof raw.type !== "string") return undefined;

  if (raw.type === "project-default") {
    return { type: "project-default" };
  }

  if (raw.type === "reuse" && isNonEmptyString(raw.environmentId)) {
    return { type: "reuse", environmentId: raw.environmentId };
  }

  if (raw.type === "provider" && isNonEmptyString(raw.environmentProviderId)) {
    let machine:
      | { type: "existing"; hostId: string }
      | { type: "new"; machineProviderId: string; inputs: JsonValue | null }
      | undefined;

    if (isRecord(raw.machine)) {
      if (raw.machine.type === "existing" && isNonEmptyString(raw.machine.hostId)) {
        machine = { type: "existing", hostId: raw.machine.hostId };
      } else if (
        raw.machine.type === "new" &&
        isNonEmptyString(raw.machine.machineProviderId)
      ) {
        const machineInputs =
          raw.machine.inputs === undefined || raw.machine.inputs === null
            ? null
            : isJsonSafe(raw.machine.inputs)
              ? raw.machine.inputs
              : null;
        machine = {
          type: "new",
          machineProviderId: raw.machine.machineProviderId,
          inputs: machineInputs,
        };
      }
    }

    const inputs =
      raw.inputs === undefined || raw.inputs === null
        ? null
        : isJsonSafe(raw.inputs)
          ? raw.inputs
          : null;

    return {
      type: "provider",
      environmentProviderId: raw.environmentProviderId,
      ...(machine ? { machine } : {}),
      inputs,
    };
  }

  if (raw.type === "host" && isRecord(raw.workspace) && typeof raw.workspace.type === "string") {
    const hostId = isNonEmptyString(raw.hostId) ? raw.hostId : undefined;
    if (raw.workspace.type === "personal") {
      return {
        type: "host",
        ...(hostId ? { hostId } : {}),
        workspace: { type: "personal" },
      };
    }
    if (raw.workspace.type === "managed-worktree" && isRecord(raw.workspace.baseBranch)) {
      const bb = raw.workspace.baseBranch;
      if (bb.kind === "default") {
        return {
          type: "host",
          ...(hostId ? { hostId } : {}),
          workspace: { type: "managed-worktree", baseBranch: { kind: "default" } },
        };
      }
      if (bb.kind === "named" && isNonEmptyString(bb.name)) {
        return {
          type: "host",
          ...(hostId ? { hostId } : {}),
          workspace: {
            type: "managed-worktree",
            baseBranch: { kind: "named", name: bb.name },
          },
        };
      }
    }
    if (raw.workspace.type === "unmanaged") {
      const path =
        raw.workspace.path === null
          ? null
          : isNonEmptyString(raw.workspace.path)
            ? raw.workspace.path
            : null;
      return {
        type: "host",
        ...(hostId ? { hostId } : {}),
        workspace: { type: "unmanaged", path },
      };
    }
  }

  return undefined;
}

export function sanitizeSavedDraftExecutionState(
  raw: unknown,
): SavedDraftExecutionState | undefined {
  if (!isRecord(raw)) return undefined;

  const out: SavedDraftExecutionState = {};
  if (isNonEmptyString(raw.providerId)) out.providerId = raw.providerId;
  if (isNonEmptyString(raw.model)) out.model = raw.model;
  if (typeof raw.reasoningLevel === "string" && REASONING_LEVELS.has(raw.reasoningLevel)) {
    out.reasoningLevel = raw.reasoningLevel as ReasoningLevel;
  }
  if (typeof raw.serviceTier === "string" && SERVICE_TIERS.has(raw.serviceTier)) {
    out.serviceTier = raw.serviceTier as ServiceTier;
  }
  if (typeof raw.permissionMode === "string" && PERMISSION_MODES.has(raw.permissionMode)) {
    out.permissionMode = raw.permissionMode as PermissionMode;
  }
  if (typeof raw.executionTarget === "string" && EXECUTION_TARGETS.has(raw.executionTarget)) {
    out.executionTarget = raw.executionTarget as SavedExecutionTarget;
  }
  const env = sanitizeEnvironmentArgs(raw.environment);
  if (env) out.environment = env;

  if (raw.cloudBaseBranch === null || isNonEmptyString(raw.cloudBaseBranch)) {
    out.cloudBaseBranch = raw.cloudBaseBranch;
  }
  if (raw.cloudEnvironmentId === null || isNonEmptyString(raw.cloudEnvironmentId)) {
    out.cloudEnvironmentId = raw.cloudEnvironmentId;
  }

  return Object.keys(out).length > 0 ? out : undefined;
}

export function areExecutionStatesEqual(
  left: SavedDraftExecutionState | undefined,
  right: SavedDraftExecutionState | undefined,
): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  return (
    left.providerId === right.providerId &&
    left.model === right.model &&
    left.reasoningLevel === right.reasoningLevel &&
    left.serviceTier === right.serviceTier &&
    left.permissionMode === right.permissionMode &&
    left.executionTarget === right.executionTarget &&
    left.cloudBaseBranch === right.cloudBaseBranch &&
    left.cloudEnvironmentId === right.cloudEnvironmentId &&
    JSON.stringify(left.environment ?? null) === JSON.stringify(right.environment ?? null)
  );
}

/**
 * Merge newly observed execution fields onto a previously saved snapshot without
 * letting transient loading frames erase already-known values.
 */
export function mergeExecutionState(
  prev: SavedDraftExecutionState | undefined,
  observed: SavedDraftExecutionState | undefined,
): SavedDraftExecutionState | undefined {
  if (!observed) return prev;
  if (!prev) return sanitizeSavedDraftExecutionState(observed);

  const next: SavedDraftExecutionState = { ...prev };
  if (observed.providerId !== undefined) next.providerId = observed.providerId;
  if (observed.model !== undefined) next.model = observed.model;
  if (observed.reasoningLevel !== undefined) next.reasoningLevel = observed.reasoningLevel;
  if (observed.serviceTier !== undefined) next.serviceTier = observed.serviceTier;
  if (observed.permissionMode !== undefined) next.permissionMode = observed.permissionMode;
  if (observed.executionTarget !== undefined) next.executionTarget = observed.executionTarget;
  if (observed.environment !== undefined) next.environment = observed.environment;
  if (observed.cloudBaseBranch !== undefined) next.cloudBaseBranch = observed.cloudBaseBranch;
  if (observed.cloudEnvironmentId !== undefined) {
    next.cloudEnvironmentId = observed.cloudEnvironmentId;
  }

  return sanitizeSavedDraftExecutionState(next);
}

/**
 * Adapt a draft's execution state when the user changes projects inside the same
 * draft so model, effort, access, and Local/Cloud target stay intact while
 * project-specific worktree IDs or branch names from the old project don't leak.
 */
export function adaptExecutionForProjectSwitch(
  exec: SavedDraftExecutionState | null | undefined,
  opts: { fromPersonal: boolean; toPersonal: boolean },
): SavedDraftExecutionState | undefined {
  if (!exec) return undefined;

  const next: SavedDraftExecutionState = {
    ...(exec.providerId !== undefined ? { providerId: exec.providerId } : {}),
    ...(exec.model !== undefined ? { model: exec.model } : {}),
    ...(exec.reasoningLevel !== undefined ? { reasoningLevel: exec.reasoningLevel } : {}),
    ...(exec.serviceTier !== undefined ? { serviceTier: exec.serviceTier } : {}),
    ...(exec.permissionMode !== undefined ? { permissionMode: exec.permissionMode } : {}),
    ...(exec.executionTarget !== undefined ? { executionTarget: exec.executionTarget } : {}),
    ...(exec.cloudEnvironmentId !== undefined
      ? { cloudEnvironmentId: exec.cloudEnvironmentId }
      : {}),
  };

  if (exec.environment && !opts.fromPersonal && !opts.toPersonal) {
    if (exec.environment.type === "provider") {
      // Keep the user's chosen Local vs Worktree provider and host, but drop
      // project-specific inputs (e.g. base branch from the previous repo).
      next.environment = {
        type: "provider",
        environmentProviderId: exec.environment.environmentProviderId,
        ...(exec.environment.machine ? { machine: exec.environment.machine } : {}),
        inputs: null,
      };
    }
  }

  return sanitizeSavedDraftExecutionState(next);
}

export type NewThreadComposerSeedProps = Pick<
  NewThreadComposerProps,
  | "defaultProviderId"
  | "defaultModel"
  | "defaultReasoningLevel"
  | "defaultServiceTier"
  | "defaultPermissionMode"
  | "defaultEnvironment"
>;

/**
 * Convert a saved draft execution state into the exact `default*` seed props
 * consumed by Cloudroom's `experimental_NewThreadComposer`.
 *
 * When the draft was Local, passing `{ type: "project-default" }` as a fallback
 * `defaultEnvironment` ensures Cloudroom initializes in Local mode even when the
 * user's global last-started machine was Cloud.
 */
export function resolveNewThreadComposerSeed(
  exec: SavedDraftExecutionState | null | undefined,
): NewThreadComposerSeedProps {
  if (!exec) return {};

  const defaultEnvironment: CreateThreadEnvironmentArgs | undefined =
    exec.executionTarget === "cloud" || exec.executionTarget === "vps"
      ? undefined
      : exec.environment ??
        (exec.executionTarget === "local" ? { type: "project-default" } : undefined);

  return {
    ...(exec.providerId !== undefined ? { defaultProviderId: exec.providerId } : {}),
    ...(exec.model !== undefined ? { defaultModel: exec.model } : {}),
    ...(exec.reasoningLevel !== undefined ? { defaultReasoningLevel: exec.reasoningLevel } : {}),
    ...(exec.serviceTier !== undefined ? { defaultServiceTier: exec.serviceTier } : {}),
    ...(exec.permissionMode !== undefined ? { defaultPermissionMode: exec.permissionMode } : {}),
    ...(defaultEnvironment !== undefined ? { defaultEnvironment } : {}),
  };
}

export function extractExecutionStateFromSdkSelection(
  selection: ComposerSelection | null | undefined,
): SavedDraftExecutionState | undefined {
  if (!selection) return undefined;
  return sanitizeSavedDraftExecutionState({
    providerId: selection.providerId,
    model: selection.model,
    reasoningLevel: selection.reasoningLevel,
    serviceTier: selection.serviceTier,
    permissionMode: selection.permissionMode,
    environment: selection.environment,
  });
}

export interface LiveComposerBridge {
  state: SavedDraftExecutionState;
  isModelLoading: boolean;
  isEnvironmentLoading: boolean;
  cloudSelected: boolean;
  vpsSelected: boolean;
  cloudUnavailable: boolean;
  selectCloud?: () => void;
  selectVps?: () => void;
  setCloudBaseBranch?: (branch: string | null) => void;
  setCloudEnvironmentId?: (id: string | null) => void;
}

function readEnvironmentProviderInputs(slot: unknown): JsonValue | null | undefined {
  if (!isRecord(slot) || !isRecord(slot.props)) return undefined;
  const inner = slot.props.children;
  if (!isRecord(inner) || !isRecord(inner.props)) return undefined;
  const val = inner.props.value;
  if (val === undefined) return undefined;
  if (val === null) return null;
  return isJsonSafe(val) ? val : undefined;
}

function readCloudInputsSlot(slot: unknown): {
  cloudBaseBranch?: string | null;
  cloudEnvironmentId?: string | null;
  setCloudBaseBranch?: (branch: string | null) => void;
  setCloudEnvironmentId?: (id: string | null) => void;
} {
  if (!isRecord(slot) || !isRecord(slot.props)) return {};
  const rawChildren = slot.props.children;
  const children = Array.isArray(rawChildren) ? rawChildren : [rawChildren];
  const out: {
    cloudBaseBranch?: string | null;
    cloudEnvironmentId?: string | null;
    setCloudBaseBranch?: (branch: string | null) => void;
    setCloudEnvironmentId?: (id: string | null) => void;
  } = {};

  for (const child of children) {
    if (!isRecord(child) || !isRecord(child.props)) continue;
    const props = child.props;
    // Cloud base branch picker carries `projectId` + `fromRemote` (or `gitlab`).
    if ("projectId" in props && ("fromRemote" in props || "gitlab" in props)) {
      if (props.value === null || isNonEmptyString(props.value)) {
        out.cloudBaseBranch = props.value;
      }
      if (typeof props.onChange === "function") {
        out.setCloudBaseBranch = props.onChange as (branch: string | null) => void;
      }
      continue;
    }
    // Cloud environment picker carries `enabled` + `value` + `onChange`.
    if ("enabled" in props && "value" in props && typeof props.onChange === "function") {
      if (props.value === null || isNonEmptyString(props.value)) {
        out.cloudEnvironmentId = props.value;
      }
      out.setCloudEnvironmentId = props.onChange as (id: string | null) => void;
    }
  }
  return out;
}

/**
 * Pure extractor for Cloudroom's PromptBox (`Wnt` / `Gnt`) props.
 * Safely feature-detects every nested field so Cloudroom internal changes never throw.
 */
export function extractExecutionStateFromComposerProps(
  props: unknown,
): LiveComposerBridge | null {
  if (!isRecord(props)) return null;
  const execution = isRecord(props.execution) ? props.execution : null;
  const modeConfig = isRecord(props.modeConfig) ? props.modeConfig : null;
  if (!execution || !modeConfig) return null;

  const providerObj = isRecord(execution.provider) ? execution.provider : null;
  const modelObj = isRecord(execution.model) ? execution.model : null;
  const reasoningObj = isRecord(execution.reasoning) ? execution.reasoning : null;
  const serviceTierObj = isRecord(execution.serviceTier) ? execution.serviceTier : null;
  const envObj = isRecord(modeConfig.environment) ? modeConfig.environment : null;
  const worktreeObj = isRecord(modeConfig.worktree) ? modeConfig.worktree : null;
  const permissionObj = isRecord(modeConfig.permission) ? modeConfig.permission : null;

  if (!providerObj || !modelObj || !envObj) return null;

  const isModelLoading = modelObj.isLoading === true;
  const isEnvironmentLoading = envObj.isLoading === true;

  const cloudObj = isRecord(envObj.cloud) ? envObj.cloud : null;
  const vpsObj = cloudObj && isRecord(cloudObj.vps) ? cloudObj.vps : null;
  const cloudSelected = cloudObj?.selected === true;
  const vpsSelected = vpsObj?.selected === true;
  const cloudUnavailable = isNonEmptyString(cloudObj?.unavailableReason);

  const executionTarget: SavedExecutionTarget = vpsSelected
    ? "vps"
    : cloudSelected
      ? "cloud"
      : "local";

  const state: SavedDraftExecutionState = {
    executionTarget,
  };

  if (isNonEmptyString(providerObj.selectedId)) {
    state.providerId = providerObj.selectedId;
  }

  if (!isModelLoading) {
    const activeModelId =
      isRecord(modelObj.active) && isNonEmptyString(modelObj.active.model)
        ? modelObj.active.model
        : isNonEmptyString(modelObj.selected)
          ? modelObj.selected
          : undefined;
    if (activeModelId) {
      state.model = activeModelId;
    }

    if (
      reasoningObj &&
      typeof reasoningObj.value === "string" &&
      REASONING_LEVELS.has(reasoningObj.value)
    ) {
      state.reasoningLevel = reasoningObj.value as ReasoningLevel;
    }

    if (
      serviceTierObj &&
      serviceTierObj.supported === true &&
      typeof serviceTierObj.value === "string" &&
      SERVICE_TIERS.has(serviceTierObj.value)
    ) {
      state.serviceTier = serviceTierObj.value as ServiceTier;
    }
  }

  // Only record permissionMode when local permission selection is active and resolved
  // (in Cloud mode Cloudroom forces `value: "full"` with `supported: false`).
  if (
    permissionObj &&
    permissionObj.supported === true &&
    !permissionObj.displayOverride &&
    typeof permissionObj.value === "string" &&
    PERMISSION_MODES.has(permissionObj.value)
  ) {
    state.permissionMode = permissionObj.value as PermissionMode;
  }

  if (executionTarget === "local" && !isEnvironmentLoading) {
    const rawEnvVal = typeof envObj.value === "string" ? envObj.value : "";
    const reuseId =
      worktreeObj && isNonEmptyString(worktreeObj.value)
        ? worktreeObj.value
        : rawEnvVal.startsWith("reuse:") && rawEnvVal.length > 6
          ? rawEnvVal.slice(6)
          : null;

    if (reuseId) {
      state.environment = { type: "reuse", environmentId: reuseId };
    } else if (rawEnvVal.startsWith("provider:") && rawEnvVal.length > 9) {
      const environmentProviderId = rawEnvVal.slice(9);
      const providers = Array.isArray(envObj.providers) ? envObj.providers : [];
      const matchedProvider = providers.find(
        (p) => isRecord(p) && p.id === environmentProviderId,
      ) as Record<string, unknown> | undefined;
      const hostId = isNonEmptyString(envObj.selectedProviderHostId)
        ? envObj.selectedProviderHostId
        : undefined;
      const providerAcceptsInputs = matchedProvider ? matchedProvider.inputs !== null : false;
      const slotInputs = providerAcceptsInputs
        ? readEnvironmentProviderInputs(modeConfig.environmentProviderInputsSlot)
        : null;

      if (!providerAcceptsInputs || slotInputs !== undefined) {
        state.environment = {
          type: "provider",
          environmentProviderId,
          ...(hostId ? { machine: { type: "existing", hostId } } : {}),
          inputs: providerAcceptsInputs ? (slotInputs ?? null) : null,
        };
      }
    }
  }

  const cloudInputs =
    executionTarget === "cloud" || executionTarget === "vps"
      ? readCloudInputsSlot(modeConfig.cloudInputsSlot)
      : {};
  if (cloudInputs.cloudBaseBranch !== undefined) {
    state.cloudBaseBranch = cloudInputs.cloudBaseBranch;
  }
  if (cloudInputs.cloudEnvironmentId !== undefined) {
    state.cloudEnvironmentId = cloudInputs.cloudEnvironmentId;
  }

  return {
    state,
    isModelLoading,
    isEnvironmentLoading,
    cloudSelected,
    vpsSelected,
    cloudUnavailable,
    selectCloud:
      cloudObj && typeof cloudObj.onSelect === "function"
        ? (cloudObj.onSelect as () => void)
        : undefined,
    selectVps:
      vpsObj && typeof vpsObj.onSelect === "function"
        ? (vpsObj.onSelect as () => void)
        : undefined,
    setCloudBaseBranch: cloudInputs.setCloudBaseBranch,
    setCloudEnvironmentId: cloudInputs.setCloudEnvironmentId,
  };
}

interface ReactFiberLike {
  child?: ReactFiberLike | null;
  sibling?: ReactFiberLike | null;
  memoizedProps?: unknown;
}

function getReactFiberForElement(element: Element): ReactFiberLike | null {
  const record = element as unknown as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (key.startsWith("__reactFiber$") || key.startsWith("__reactInternalInstance$")) {
      const value = record[key];
      if (isRecord(value)) return value as ReactFiberLike;
    }
  }
  return null;
}

/**
 * Inspect the mounted `<NewThreadComposer>` React subtree inside `container` to
 * read its live execution & environment state (including Cloud/VPS, provider,
 * model, effort, service tier, worktree/host, and access level).
 */
export function findLiveComposerBridge(container: HTMLElement | null): LiveComposerBridge | null {
  if (!container) return null;
  const rootFiber = getReactFiberForElement(container);
  if (!rootFiber) return null;

  const stack: ReactFiberLike[] = [];
  if (rootFiber.child) stack.push(rootFiber.child);
  let visited = 0;
  const MAX_VISITED = 600;

  while (stack.length > 0 && visited < MAX_VISITED) {
    const fiber = stack.pop()!;
    visited += 1;

    const extracted = extractExecutionStateFromComposerProps(fiber.memoizedProps);
    if (extracted) return extracted;

    if (fiber.sibling) stack.push(fiber.sibling);
    if (fiber.child) stack.push(fiber.child);
  }

  return null;
}
