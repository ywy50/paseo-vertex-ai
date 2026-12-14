import { type PluginSurfaceProps, useRpc, useSettings } from "@getpaseo/plugin/client";
import {
  Icon,
  SettingsAction,
  SettingsCard,
  SettingsInput,
  SettingsRow,
  SettingsSection,
  type SettingsInputHandle,
  SettingsSwitch,
} from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AccessibilityInfo, Platform, Pressable, Switch, Text, View } from "react-native";
import { FAMILIES, familyOf, modelOrder as newestFirst, publisherOf } from "../shared/families";
import { applyRpc, type DiscoveredModel, type DiscoveryResult, discoverRpc, statusRpc } from "../shared/rpc";
import {
  BUILT_IN_PROVIDER_IDS,
  clashingIds,
  type Draft,
  draftOf,
  fromDraft,
  LOCATION,
  normalizeRegion,
  PROJECT_ID,
  PROVIDER_ID,
  newestSettings,
  placeEdited,
  refreshDraft,
  stillTouched,
  type TargetDraft,
  textOf,
  usableProviderId,
} from "../shared/draft";
import { type TargetKey, type VertexSettings, vertexSettings } from "../shared/settings";

/** Text fields save this long after the last keystroke. */
const AUTOSAVE_MS = 900;
/**
 * Where Paseo's useSettings caches this settings document in React Query. It is Paseo's
 * internal key, not part of the plugin API: checked against Paseo 0.19.3, so re-check it when
 * raising requirements.paseo. If it ever changes, the save queue falls back to the rendered
 * snapshot, which is how it behaved before 0.1.2.
 */
const SETTINGS_QUERY_KEY = ["plugin-settings", vertexSettings.id] as const;

/** The harnesses, in display order. The server's targets carry the same keys. */
const TARGETS: { key: TargetKey; name: string; add: string; hint: string; runs(id: string): boolean }[] = [
  {
    key: "claude",
    name: "Claude Code",
    add: "Add a Claude Code provider",
    hint: "Adds a provider to Paseo's model picker that runs Claude Code against Vertex AI. Offers the Claude models only.",
    runs: (id) => id.startsWith("claude-"),
  },
  {
    key: "opencode",
    name: "OpenCode",
    add: "Add an OpenCode provider",
    hint: "Adds a provider to Paseo's model picker that runs OpenCode against Vertex AI. Offers Claude, Gemini and partner models.",
    runs: (id) => publisherOf(id) !== null,
  },
];

/**
 * No answer in time, discovery out of time, rate limited, a credentials problem (401) or a
 * server error (5xx, Anthropic's 529): says nothing about the model itself.
 */
function notChecked(m: DiscoveredModel): boolean {
  return m.kind === "error" && (m.status === 0 || m.status === 401 || m.status === 429 || m.status >= 500);
}

/** One line per probe result. The server's detail is added only where it says more. */
function describe(m: DiscoveredModel): string {
  switch (m.kind) {
    case "ok":
      return m.ms === undefined ? "Callable" : `Callable · ${(m.ms / 1000).toFixed(1)} s`;
    case "not_enabled":
      return m.publisher === "anthropic" ? "Not enabled in Model Garden for this project" : "Not available to this project";
    case "blocked":
      return "Blocked by an organization policy";
    case "data_sharing":
      return "Needs publisher data sharing · not recommended";
    case "denied":
      return m.detail.replace(/^permission denied/i, "Permission denied");
    default:
      // Older plugin processes prefixed the deadline detail with "not checked:" themselves.
      return notChecked(m) ? `Not checked: ${m.detail.replace(/^not checked:\s*/i, "")}` : `Error (HTTP ${m.status}): ${m.detail}`;
  }
}

/**
 * How each unavailable reason is marked: a small icon and a colour for the reason line.
 * Neutral reasons stay muted; only the ones worth noticing get a status colour.
 */
type Tone = "muted" | "warning" | "danger";
type ReasonKey = Exclude<DiscoveredModel["kind"], "ok"> | "unchecked";
const REASON: Record<ReasonKey, { icon: string; tone: Tone; short: string; note?: string }> = {
  not_enabled: { icon: "CircleSlash", tone: "muted", short: "not enabled" },
  data_sharing: {
    icon: "ShieldAlert",
    tone: "warning",
    short: "need data sharing",
    note: "Using it means agreeing to share your prompts and data with the model's publisher.",
  },
  blocked: { icon: "ShieldX", tone: "danger", short: "blocked by policy" },
  denied: { icon: "Lock", tone: "danger", short: "permission denied" },
  error: { icon: "TriangleAlert", tone: "warning", short: "failed" },
  unchecked: { icon: "Clock", tone: "muted", short: "not checked" },
};

function reasonKey(m: DiscoveredModel): ReasonKey {
  return notChecked(m) ? "unchecked" : ((m.kind === "ok" ? "error" : m.kind) as ReasonKey);
}

function toneColor(theme: PluginSurfaceProps["theme"], tone: Tone): string {
  return tone === "danger" ? theme.colors.statusDanger : tone === "warning" ? theme.colors.statusWarning : theme.colors.foregroundMuted;
}

/** One unavailable model: icon, name, and the reason in its tone. Read-only. */
function UnavailableRow({ theme, label, model }: { theme: PluginSurfaceProps["theme"]; label: string; model: DiscoveredModel }) {
  const reason = REASON[reasonKey(model)];
  const color = toneColor(theme, reason.tone);
  return (
    <View
      accessible
      accessibilityLabel={`${label}: ${describe(model)}${reason.note ? `. ${reason.note}` : ""}`}
      style={{ flexDirection: "row", alignItems: "flex-start", gap: 10, paddingHorizontal: 16, paddingVertical: 12 }}
    >
      <View style={{ paddingTop: 2 }}>
        <Icon name={reason.icon} size={16} color={color} />
      </View>
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={{ color: theme.colors.foreground, fontSize: 15 }}>{label}</Text>
        <Text style={{ color, fontSize: 13 }}>{describe(model)}</Text>
        {reason.note ? <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13 }}>{reason.note}</Text> : null}
      </View>
    </View>
  );
}

/**
 * An offered model that the last Discover found not callable: the same marker as in the
 * unavailable list, plus a switch so it can still be removed.
 */
function OfferedProblemRow({
  theme,
  label,
  model,
  runsOn,
  disabled,
  onRemove,
}: {
  theme: PluginSurfaceProps["theme"];
  label: string;
  model: DiscoveredModel;
  runsOn: string;
  disabled: boolean;
  onRemove(): void;
}) {
  const reason = REASON[reasonKey(model)];
  const color = toneColor(theme, reason.tone);
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 16, paddingVertical: 12 }}>
      <Icon name={reason.icon} size={16} color={color} />
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={{ color: theme.colors.foreground, fontSize: 15 }}>{label}</Text>
        <Text style={{ color, fontSize: 13 }}>
          Not callable any more: {describe(model).replace(/^./, (c) => c.toLowerCase())}
        </Text>
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13 }}>{runsOn}. Switch it off to remove it.</Text>
      </View>
      <Switch
        accessibilityLabel={`Offer ${label}. Not callable any more: ${describe(model)}`}
        value
        disabled={disabled}
        onValueChange={(on) => (on ? undefined : onRemove())}
        trackColor={{ true: theme.colors.accent, false: theme.colors.border }}
        // Thumb colours from the theme; without them react-native-web draws its own teal thumb.
        thumbColor={theme.colors.foreground}
        {...({ activeThumbColor: theme.colors.foreground } as object)}
      />
    </View>
  );
}

/** "7 not enabled · 3 need data sharing", in the order of REASON. */
function breakdown(models: DiscoveredModel[]): string {
  const counts = new Map<string, number>();
  for (const m of models) counts.set(reasonKey(m), (counts.get(reasonKey(m)) ?? 0) + 1);
  return (Object.keys(REASON) as (keyof typeof REASON)[])
    .filter((kind) => counts.has(kind))
    .map((kind) => `${counts.get(kind)} ${REASON[kind].short}`)
    .join(" · ");
}

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/**
 * The family filter: one row per group, its name on the left (press it to switch the whole
 * group), and a wrapping row of toggle chips on the right. Filled chips are switched on.
 */
function FamilyFilter({
  theme,
  compact,
  selected,
  disabled,
  onToggle,
}: {
  theme: PluginSurfaceProps["theme"];
  compact: boolean;
  selected: string[];
  disabled: boolean;
  onToggle(families: string[], on: boolean): void;
}) {
  const styles = useMemo(
    () => ({
      box: { paddingHorizontal: 16, paddingTop: 14, paddingBottom: 10, gap: 10 },
      intro: { color: theme.colors.foregroundMuted, fontSize: 13 },
      row: {
        flexDirection: compact ? ("column" as const) : ("row" as const),
        alignItems: compact ? ("flex-start" as const) : ("center" as const),
        gap: compact ? 6 : 12,
      },
      // The group name is a button. All families on: outlined in the accent colour with a
      // check, like a selected chip. Some on: plain. None on: dimmed.
      groupCell: { width: compact ? undefined : 132 },
      group: (state: "all" | "some" | "none") => ({
        alignSelf: "flex-start" as const,
        flexDirection: "row" as const,
        alignItems: "center" as const,
        gap: 5,
        borderRadius: 999,
        borderWidth: 1,
        borderColor: state === "all" ? theme.colors.accent : "transparent",
        paddingHorizontal: 10,
        paddingVertical: 4,
        marginLeft: -10,
        opacity: disabled ? 0.6 : 1,
      }),
      groupText: (state: "all" | "some" | "none") => ({
        color: state === "all" ? theme.colors.accent : state === "some" ? theme.colors.foreground : theme.colors.foregroundMuted,
        fontSize: 14,
        fontWeight: "600" as const,
      }),
      chips: { flex: compact ? undefined : 1, flexDirection: "row" as const, flexWrap: "wrap" as const, gap: 6 },
      chip: (on: boolean) => ({
        borderRadius: 999,
        borderWidth: 1,
        borderColor: on ? theme.colors.accent : theme.colors.border,
        backgroundColor: on ? theme.colors.accent : "transparent",
        paddingHorizontal: 12,
        paddingVertical: 5,
        opacity: disabled ? 0.6 : 1,
      }),
      chipText: (on: boolean) => ({ color: on ? theme.colors.accentForeground : theme.colors.foreground, fontSize: 13 }),
    }),
    [theme, compact, disabled],
  );
  const familyGroups = [...new Set(FAMILIES.map((f) => f.group))];
  return (
    <View style={styles.box}>
      <Text style={styles.intro}>Which model families Discover looks for. Press a group name to switch the whole group.</Text>
      {familyGroups.map((group) => {
        const members = FAMILIES.filter((f) => f.group === group);
        const allOn = members.every((f) => selected.includes(f.id));
        const state = allOn ? "all" : members.some((f) => selected.includes(f.id)) ? "some" : "none";
        const toggleGroup = () => onToggle(members.map((f) => f.id), !allOn);
        return (
          <View key={group} style={styles.row}>
            <View style={styles.groupCell}>
              <Pressable
                accessibilityRole="checkbox"
                accessibilityState={{ checked: state === "all" ? true : state === "some" ? "mixed" : false, disabled }}
                accessibilityLabel={`All ${group} families`}
                accessibilityHint={allOn ? "Switches every family in this group off" : "Switches every family in this group on"}
                disabled={disabled}
                hitSlop={{ top: 8, bottom: 8, left: 4, right: 4 }}
                style={styles.group(state)}
                onPress={toggleGroup}
              >
                {state === "all" ? <Icon name="Check" size={14} color={theme.colors.accent} /> : null}
                <Text style={styles.groupText(state)}>{group}</Text>
              </Pressable>
            </View>
            <View style={styles.chips}>
              {members.map((f) => {
                const on = selected.includes(f.id);
                return (
                  <Pressable
                    key={f.id}
                    accessibilityRole="checkbox"
                    accessibilityState={{ checked: on, disabled }}
                    accessibilityLabel={`${group} ${f.label}`}
                    disabled={disabled}
                    hitSlop={{ top: 8, bottom: 8, left: 3, right: 3 }}
                    style={styles.chip(on)}
                    onPress={() => onToggle([f.id], !on)}
                  >
                    <Text style={styles.chipText(on)}>{f.label}</Text>
                  </Pressable>
                );
              })}
            </View>
          </View>
        );
      })}
    </View>
  );
}

export function VertexSettingsScreen({ theme, layout }: PluginSurfaceProps) {
  const settings = useSettings(vertexSettings);
  const discoverCall = useRpc(discoverRpc);
  const applyCall = useRpc(applyRpc);
  const statusCall = useRpc(statusRpc);
  const queryClient = useQueryClient();

  const status = useQuery({ queryKey: ["vertex-status"], queryFn: () => statusCall({}) });
  const applying = useMutation({
    mutationFn: (input: { renamed?: string[]; sweep?: boolean } = {}) => applyCall(input),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["vertex-status"] }),
  });
  // A discovery Paseo cut off may still finish on the server, which keeps its result; reloading
  // the status shows it.
  const discovery = useMutation({
    mutationFn: discoverCall,
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["vertex-status"] }),
  });

  // Drafts for the text fields. Seeded from the saved document, kept across this screen's own
  // saves (so a save never resets what is being typed), and reloaded when the document changes
  // elsewhere while nothing here is waiting to be saved.
  const [draft, setDraft] = useState<Draft | null>(null);
  const [inputsKey, setInputsKey] = useState(0);
  const [unavailableOpen, setUnavailableOpen] = useState(false);
  const [pending, setPending] = useState(false);
  // A save that kept failing, and the last reason Paseo gave. Shown until one succeeds.
  const [unsaved, setUnsaved] = useState(false);
  const [failReason, setFailReason] = useState<string | null>(null);
  // Bumped when the save queue goes idle, to re-run the sync check a busy moment skipped.
  const [syncTick, setSyncTick] = useState(0);
  // Refs for code that runs later (timers, the save queue) and must see the latest values.
  const draftRef = useRef<Draft | null>(null);
  const pendingRef = useRef(false);
  // Switch changes whose save failed; every later save applies them again until one succeeds.
  const failedChanges = useRef<((base: VertexSettings) => VertexSettings)[]>([]);
  const lastRevision = useRef<string | null>(null);
  const busyRef = useRef(0);
  const latest = useRef(settings);
  latest.current = settings;
  draftRef.current = draft;
  // Project or region typed here and not used yet; saved when the screen closes.
  const placeRef = useRef(false);
  placeRef.current = !!draft && settings.status === "ready" && placeEdited(draft, settings.values);
  // The text inputs, by draft field, so a change made elsewhere can replace one field's text
  // without remounting every input (which would drop focus and anything half-typed).
  const inputs = useRef<Record<string, SettingsInputHandle | null>>({});
  const inputRef = useCallback((field: string) => (handle: SettingsInputHandle | null) => {
    inputs.current[field] = handle;
  }, []);

  const revision = settings.status === "ready" ? settings.revision : null;
  useEffect(() => {
    const s = latest.current;
    if (s.status !== "ready") return;
    const current = draftRef.current;
    if (!current) {
      setDraft(draftOf(s.values));
      return;
    }
    const revisionChanged = lastRevision.current !== s.revision;
    lastRevision.current = s.revision;
    if (busyRef.current > 0) return;
    if (pendingRef.current) {
      // An edit a failed save left behind is tried again when the settings change (they became
      // readable again, or another device saved), never in a loop while saving keeps failing.
      if (revisionChanged) setPending(true);
      return;
    }
    // Changed elsewhere: take the saved text for every field not edited here. Inputs read their
    // text only when mounted, so each changed field gets its new text through its handle; if a
    // handle is missing, all inputs are remounted instead.
    const next = refreshDraft(current, s.values);
    if (JSON.stringify(next) === JSON.stringify(current)) return;
    const fields = ["project", "region", "modelLabel", ...TARGETS.flatMap(({ key }) => [`${key}.providerId`, `${key}.label`, `${key}.command`])];
    const changed = fields.filter((f) => textOf(next, f) !== textOf(current, f));
    draftRef.current = next;
    setDraft(next);
    if (changed.some((f) => !inputs.current[f])) setInputsKey((k) => k + 1);
    else for (const f of changed) inputs.current[f]?.replaceText(textOf(next, f));
  }, [revision, syncTick]);

  // Stable handlers with functional updates, so an input that keeps its first callback
  // still updates the current draft.
  const edit = useCallback((field: string, update: (d: Draft) => Draft) => {
    const current = draftRef.current;
    if (!current) return;
    const changed = update(current);
    if (textOf(changed, field) === textOf(current, field)) return; // no new text, e.g. replaceText
    const next = { ...changed, touched: current.touched.includes(field) ? current.touched : [...current.touched, field] };
    draftRef.current = next;
    pendingRef.current = true;
    setPending(true);
    setDraft(next);
  }, []);
  const onChange = useMemo(() => {
    const top = (key: "project" | "region" | "modelLabel") => (text: string) =>
      edit(key, (d) => ({ ...d, [key]: text }));
    const target = (t: TargetKey, key: keyof TargetDraft) => (text: string) =>
      edit(`${t}.${key}`, (d) => ({ ...d, targets: { ...d.targets, [t]: { ...d.targets[t], [key]: text } } }));
    return {
      project: top("project"),
      region: top("region"),
      modelLabel: top("modelLabel"),
      targets: Object.fromEntries(
        TARGETS.map(({ key }) => [
          key,
          { providerId: target(key, "providerId"), label: target(key, "label"), command: target(key, "command") },
        ]),
      ) as Record<TargetKey, Record<keyof TargetDraft, (text: string) => void>>,
    };
  }, [edit]);

  /**
   * Save through one queue. Each save builds its document when it runs, from the latest saved
   * settings plus the current draft plus `change`, so a slow action (Discover) never writes
   * back an old snapshot and quick clicks never undo each other. A revision conflict waits for
   * the newer revision and tries again; if it keeps failing, the draft stays marked unsaved.
   * Every successful save then writes the providers into Paseo's config.
   */
  const applyNow = applying.mutate; // stable across renders, unlike the mutation object
  /**
   * The newest saved settings and revision. Paseo's useSettings keeps the document in the React
   * Query cache under SETTINGS_QUERY_KEY and writes each save's result there, so
   * the cache stays current after this screen unmounts, while the rendered snapshot (`latest`)
   * stops updating. A save queued as the screen closes would otherwise use an old revision and
   * conflict. Falls back to the snapshot if the cache entry is missing or does not parse.
   */
  const freshSettings = useCallback(
    (values: VertexSettings, revision: string): { values: VertexSettings; revision: string } => {
      return newestSettings(queryClient.getQueryData(SETTINGS_QUERY_KEY), { values, revision });
    },
    [queryClient],
  );
  const queue = useRef<Promise<boolean>>(Promise.resolve(true));
  const commit = useCallback(
    (change?: (base: VertexSettings) => VertexSettings, opts: { place?: boolean } = {}): Promise<boolean> => {
      const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
      // The draft a save was built from is settled only if nobody typed since. A field whose text
      // is now saved follows the saved settings again; a field whose text was rejected (too short,
      // empty, clashing) stays touched, so the re-sync does not replace what the user is typing.
      const settle = (used: Draft | null, saved: VertexSettings) => {
        if (draftRef.current === used) {
          pendingRef.current = false;
          if (used && used.touched.length) {
            const remaining = stillTouched(used, saved);
            if (remaining.length !== used.touched.length) {
              const updated = { ...used, touched: remaining };
              draftRef.current = updated;
              setDraft((d) => (d === used ? updated : d));
            }
          }
        } else setPending(true); // typed during the save: autosave again
      };
      const run = async (): Promise<boolean> => {
        busyRef.current += 1;
        try {
          let reason: string | null = null;
          for (let attempt = 0; attempt < 3; attempt++) {
            const s = latest.current;
            if (s.status !== "ready") {
              // The settings cannot be read right now: keep the edit and retry once they can.
              pendingRef.current = true;
              if (change && !failedChanges.current.includes(change)) failedChanges.current.push(change);
              setFailReason("Paseo cannot read the plugin's settings right now");
              setUnsaved(true);
              return false;
            }
            const fresh = freshSettings(s.values, s.revision);
            const used = draftRef.current;
            const base = used ? fromDraft(fresh.values, used, { place: opts.place ?? false }) : fresh.values;
            const changes = [...failedChanges.current.filter((f) => f !== change), ...(change ? [change] : [])];
            const next = changes.reduce((doc, f) => f(doc), base);
            if (JSON.stringify(next) === JSON.stringify(fresh.values)) {
              settle(used, next);
              failedChanges.current = [];
              setUnsaved(false);
              setFailReason(null);
              return true;
            }
            if (await s.save(next, fresh.revision)) {
              settle(used, next);
              failedChanges.current = [];
              setUnsaved(false);
              setFailReason(null);
              // A save that changed provider IDs names the old ones, so the server removes them.
              const renamed = (Object.keys(next.targets) as TargetKey[])
                .map((k) => fresh.values.targets[k].providerId)
                .filter((id) => !(Object.keys(next.targets) as TargetKey[]).some((k) => next.targets[k].providerId === id));
              applyNow(renamed.length ? { renamed } : {});
              await wait(50); // let useSettings write the new revision to its cache before the next save
              return true;
            }
            // Keep Paseo's reason: reload() below clears saveError. Then fetch the newer revision,
            // ours or another device's, and rebuild.
            await wait(30);
            reason = latest.current.saveError ?? reason;
            await s.reload().catch(() => undefined);
            await wait(250);
          }
          pendingRef.current = true; // keep the edit in the fields
          if (change && !failedChanges.current.includes(change)) failedChanges.current.push(change);
          setFailReason(reason);
          setUnsaved(true);
          return false;
        } finally {
          busyRef.current -= 1;
          if (busyRef.current === 0) setSyncTick((t) => t + 1);
        }
      };
      const next = queue.current.then(run, run);
      queue.current = next.catch(() => false);
      return next;
    },
    [applyNow, freshSettings],
  );

  // Typing not yet saved when the screen closes is saved then; the save finishes after unmount.
  const commitRef = useRef(commit);
  commitRef.current = commit;
  useEffect(
    () => () => {
      // Leaving the screen is a deliberate end of typing, so the project and region go too.
      if (pendingRef.current || placeRef.current) void commitRef.current(undefined, { place: true });
    },
    [],
  );

  // Save problems are a live region for Android and web; iOS needs an explicit announcement.
  const saveProblem = settings.status === "ready" && settings.saveError ? settings.saveError : unsaved ? failReason ?? "not saved" : null;
  useEffect(() => {
    if (saveProblem && Platform.OS === "ios") AccessibilityInfo.announceForAccessibility(`Saving failed: ${saveProblem}`);
  }, [saveProblem]);

  // Autosave the text fields once typing pauses.
  useEffect(() => {
    if (!draft || !pending) return;
    const timer = setTimeout(() => {
      setPending(false);
      void commit();
    }, AUTOSAVE_MS);
    return () => clearTimeout(timer);
  }, [draft, pending, commit]);

  const styles = useMemo(
    () => ({
      muted: { color: theme.colors.foregroundMuted, fontSize: 13 },
      text: { color: theme.colors.foreground, fontSize: 15 },
      saveLine: { color: theme.colors.foregroundMuted, fontSize: 13, paddingBottom: 12 },
      saveError: { color: theme.colors.statusDanger, fontSize: 13, paddingBottom: 12 },
      fold: {
        flexDirection: "row" as const,
        alignItems: "center" as const,
        gap: 10,
        paddingHorizontal: 16,
        paddingVertical: 14,
      },
      foldText: { flex: 1, gap: 2 },
    }),
    [theme],
  );

  if (settings.status === "loading" || (settings.status === "ready" && !draft)) {
    return <Text style={styles.muted}>Loading…</Text>;
  }
  if (settings.status === "error") {
    return <Text style={styles.text}>Could not read the settings: {errorText(settings.error)}</Text>;
  }
  if (settings.status === "invalid" || !draft) {
    return (
      <SettingsSection title="Settings">
        <SettingsCard>
          <SettingsAction
            label="The saved settings are invalid"
            hint={settings.status === "invalid" ? String(settings.error) : undefined}
            actionLabel="Reset"
            onPress={() => void settings.reset()}
          />
        </SettingsCard>
      </SettingsSection>
    );
  }

  const values = settings.values;
  const d = draft;

  // ---- discovery: this session's result, else the one the plugin process kept
  const kept: DiscoveryResult | undefined = status.data?.discovery;
  const ran = discovery.variables;
  const result =
    discovery.data?.ok && ran && ran.project === values.project && ran.region === values.region
      ? { models: discovery.data.models, credentials: discovery.data.credentials, families: ran.families }
      : kept && kept.project === values.project && kept.region === values.region
      ? { models: kept.models, credentials: kept.credentials, families: kept.families }
      : null;
  // Families switched on since that discovery: nothing is known about them yet.
  const unsearched = result ? values.families.filter((f) => !result.families.includes(f)) : [];
  const searchedAny = !!result && values.families.length > unsearched.length;
  // Offered models are the saved selection, shown with or without a Discover. Discovery
  // results show only the families switched on, and only models not offered yet: switching
  // one on moves it up into Offered models.
  const inFilter = (id: string) => {
    const f = familyOf(id);
    return !!f && values.families.includes(f.id);
  };
  const discovered = (result?.models ?? []).filter((m) => inFilter(m.id));
  const byId = new Map((result?.models ?? []).map((m) => [m.id, m]));
  const offered = [...values.models].sort(newestFirst);
  const offeredSet = new Set(offered);
  const found = discovered
    .filter((m) => m.kind === "ok" && !offeredSet.has(m.id))
    .map((m) => m.id)
    .sort(newestFirst);
  const alreadyOffered = discovered.filter((m) => m.kind === "ok" && offeredSet.has(m.id)).length;
  const unavailable = discovered
    .filter((m) => m.kind !== "ok" && !offeredSet.has(m.id))
    .sort((a, b) => newestFirst(a.id, b.id));

  async function runDiscovery() {
    // Save pending edits first, the project and region included: pressing Discover is using
    // them. The project it checks is then the saved one, so switching a model on afterwards
    // creates the provider. Nothing is saved after Discover returns, so edits made while it ran
    // are never undone.
    setPending(false);
    await commit(undefined, { place: true });
    const s = latest.current;
    const now = s.status === "ready" ? freshSettings(s.values, s.revision).values : values;
    await discovery
      .mutateAsync({ project: now.project, region: now.region, families: now.families })
      .catch((e) => ({ ok: false as const, error: errorText(e), models: [] }));
  }

  // Each action is a change applied to the latest document when its save runs.
  function toggleModel(id: string, on: boolean) {
    void commit((base) => {
      const models = on ? [...new Set([...base.models, id])] : base.models.filter((m) => m !== id);
      return { ...base, models: models.sort(newestFirst) };
    });
  }

  function toggleFamilies(ids: string[], on: boolean) {
    void commit((base) => {
      const chosen = on ? new Set([...base.families, ...ids]) : new Set(base.families.filter((f) => !ids.includes(f)));
      // Keep the registry's order, so the saved list does not depend on click order.
      return { ...base, families: FAMILIES.map((f) => f.id).filter((id) => chosen.has(id)) };
    });
  }

  function toggleTarget(key: TargetKey, enabled: boolean) {
    void commit((base) => ({ ...base, targets: { ...base.targets, [key]: { ...base.targets[key], enabled } } }));
  }

  const label = (id: string) => values.modelLabel.replaceAll("{id}", id);
  // Which harnesses can run a model, and which of them are switched on and so offer it.
  const canRun = (id: string) => TARGETS.filter((t) => t.runs(id)).map((t) => t.name).join(" and ");
  const runsOn = (id: string) => TARGETS.filter((t) => t.runs(id) && values.targets[t.key].enabled).map((t) => t.name).join(" and ");
  const offeredIn = (id: string) => (runsOn(id) ? `Offered in ${runsOn(id)}` : `Not offered: ${canRun(id)} is turned off`);
  const modelLabelError = d.modelLabel.includes("{id}") ? null : "Must contain {id}. Not saved.";
  const discoveryError =
    discovery.data && !discovery.data.ok
      ? (discovery.data.error ?? "No detail")
      : discovery.error
        ? /timed out/i.test(errorText(discovery.error))
          ? "Discovery took longer than Paseo's 30-second limit for a plugin request. Its result appears here if it finishes; otherwise discover fewer families."
          : errorText(discovery.error)
        : null;
  const projectOk = PROJECT_ID.test(d.project.trim());
  const regionOk = LOCATION.test(normalizeRegion(d.region));
  const placeWaiting = placeEdited(d, values);
  // Typed project or region text that cannot be used: Use and Discover stay disabled for it.
  const placeInvalid = (d.touched.includes("project") && !projectOk) || (d.touched.includes("region") && !regionOk);
  // What saving the draft would keep, to explain a typed value that would not be saved.
  const wouldSave = fromDraft(values, d);
  const notes = applying.data?.notes ?? status.data?.lastApply ?? [];
  const familyCount = values.families.length;

  const saveError = settings.saveError
    ? `Saving failed: ${String(settings.saveError)}`
    : unsaved
      ? failReason
        ? `Some changes are not saved: ${failReason}. Edit again to retry.`
        : "Some changes are not saved: the settings kept changing elsewhere. Edit again to retry."
      : null;
  const saveState = pending || settings.saving || applying.isPending ? "Saving…" : "All changes saved";
  const saveLine = !placeWaiting
    ? `Changes save automatically. ${saveState}`
    : placeInvalid
      ? `Changes save automatically. ${saveState}, except the project or region, which is not valid yet.`
      : `Changes save automatically. ${saveState}, except the project and region: press Use or Discover.`;

  return (
    <View>
      <Text style={saveError ? styles.saveError : styles.saveLine} accessibilityLiveRegion="polite">
        {saveError ?? saveLine}
      </Text>

      <SettingsSection title="Google Cloud">
        <SettingsCard>
          <SettingsInput
            key={`project-${inputsKey}`}
            ref={inputRef("project")}
            label="Project ID"
            hint="The Google Cloud project that is billed for every request. Which models you can use depends on what this project has access to in Model Garden. Takes effect when you press Use or Discover, or leave this screen."
            initialValue={d.project}
            placeholder="my-gcp-project"
            error={d.project.trim() && !projectOk ? "Not a Google Cloud project ID: 6 to 30 lowercase letters, digits and dashes, starting with a letter. Not saved." : null}
            onChangeText={onChange.project}
          />
          <SettingsInput
            key={`region-${inputsKey}`}
            ref={inputRef("region")}
            label="Region"
            hint="Where requests are served. global works for most models; otherwise us, eu, or a Vertex region such as us-east5."
            initialValue={d.region}
            placeholder="global"
            error={d.region.trim() && !regionOk ? "Not a Vertex location: global, us, eu, or a region such as us-east5. Not saved." : null}
            onChangeText={onChange.region}
          />
          {placeWaiting ? (
            <SettingsAction
              label={`Use ${projectOk ? d.project.trim() : values.project || "this project"} · ${regionOk ? normalizeRegion(d.region) : values.region}`}
              hint="Every Vertex provider then bills this project. Discover does this too."
              actionLabel="Use"
              disabled={placeInvalid}
              onPress={() => {
                setPending(false);
                void commit(undefined, { place: true });
              }}
            />
          ) : null}
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="Offered models">
        <SettingsCard>
          {offered.length === 0 ? (
            <SettingsRow label="No models offered yet" hint="Discover below, then switch on the models to offer." />
          ) : (
            offered.map((id) => {
              const m = byId.get(id);
              // Flag a model only when the probe said something about it; a timeout or a
              // rate limit is reported as not checked on a normal row.
              if (m && m.kind !== "ok" && !notChecked(m)) {
                return (
                  <OfferedProblemRow
                    key={id}
                    theme={theme}
                    label={label(id)}
                    model={m}
                    runsOn={offeredIn(id)}
                    disabled={settings.saving}
                    onRemove={() => toggleModel(id, false)}
                  />
                );
              }
              return (
                <SettingsSwitch
                  key={id}
                  label={label(id)}
                  hint={m ? `${describe(m)} · ${offeredIn(id)}` : offeredIn(id)}
                  value
                  disabled={settings.saving}
                  onValueChange={(on) => toggleModel(id, on)}
                />
              );
            })
          )}
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="Discover models">
        <SettingsCard>
          <FamilyFilter
            theme={theme}
            compact={layout.compact}
            selected={values.families}
            disabled={settings.saving || discovery.isPending}
            onToggle={toggleFamilies}
          />
          <SettingsAction
            label={
              familyCount === 0
                ? "Choose at least one family"
                : `Discover · ${familyCount} ${familyCount === 1 ? "family" : "families"}`
            }
            hint={
              discovery.isPending
                ? "Finding the models and sending each one a short test request…"
                : !projectOk
                  ? "Enter a valid project ID first"
                  : d.touched.includes("region") && !regionOk
                    ? "Enter a valid region first"
                  : result?.credentials
                    ? `Signed in with ${result.credentials}`
                    : "Uses Application Default Credentials on the daemon machine (gcloud auth application-default login)"
            }
            actionLabel={discovery.isPending ? "Checking…" : "Discover"}
            disabled={discovery.isPending || !projectOk || (d.touched.includes("region") && !regionOk) || familyCount === 0}
            onPress={() => void runDiscovery()}
          />
          {discoveryError ? <SettingsRow label="Discovery failed" error={discoveryError} /> : null}
          {(discovery.data?.notes ?? []).map((note, i) => (
            <SettingsRow key={`dnote-${i}`} label="Note" hint={note} />
          ))}
          {unsearched.length > 0 ? (
            <SettingsRow
              label={`Not discovered yet: ${unsearched.map((id) => FAMILIES.find((f) => f.id === id)?.label ?? id).join(", ")}`}
              hint="Switched on after the last Discover. Discover again to check them."
            />
          ) : null}
          {searchedAny && found.length === 0 && unavailable.length === 0 && alreadyOffered === 0 ? (
            <SettingsRow label="No models found" hint="Nothing in the families discovered. Choose other families and discover again." />
          ) : null}
          {searchedAny && found.length === 0 && (unavailable.length > 0 || alreadyOffered > 0) ? (
            <SettingsRow
              label="No new callable models"
              hint={
                alreadyOffered > 0
                  ? "Every callable model in these families is already offered."
                  : unavailable.some(notChecked)
                    ? "None answered, and some could not be checked. Discover again, or choose fewer families."
                    : "This project cannot call any model in these families."
              }
            />
          ) : null}
          {found.map((id) => (
            <SettingsSwitch
              key={id}
              label={label(id)}
              hint={`${describe(byId.get(id)!)} · Runs in ${canRun(id)}${runsOn(id) ? "" : ", which is turned off"}`}
              value={false}
              disabled={settings.saving}
              onValueChange={(on) => toggleModel(id, on)}
            />
          ))}
          {alreadyOffered > 0 && found.length > 0 ? (
            <SettingsRow
              label={`${alreadyOffered} more ${alreadyOffered === 1 ? "is" : "are"} already offered`}
              hint="Listed under Offered models above."
            />
          ) : null}
          {unavailable.length > 0 ? (
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ expanded: unavailableOpen }}
              accessibilityLabel={`${unavailableOpen ? "Hide" : "Show"} ${unavailable.length} unavailable models`}
              style={styles.fold}
              onPress={() => setUnavailableOpen((open) => !open)}
            >
              <Icon
                name={unavailableOpen ? "ChevronDown" : "ChevronRight"}
                size={16}
                color={theme.colors.foregroundMuted}
              />
              <View style={styles.foldText}>
                <Text style={styles.text}>Unavailable models ({unavailable.length})</Text>
                <Text style={styles.muted}>{breakdown(unavailable)}</Text>
              </View>
            </Pressable>
          ) : null}
          {unavailableOpen
            ? unavailable.map((m) => <UnavailableRow key={m.id} theme={theme} label={label(m.id)} model={m} />)
            : null}
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="Model names">
        <SettingsCard>
          <SettingsInput
            key={`model-label-${inputsKey}`}
            ref={inputRef("modelLabel")}
            label="Name in Paseo's model picker"
            hint="How each model is named when you choose a model for an agent in Paseo. {id} is replaced by the Vertex model ID, so vertex-{id} shows vertex-claude-sonnet-5-5."
            error={modelLabelError}
            initialValue={d.modelLabel}
            placeholder="vertex-{id}"
            onChangeText={onChange.modelLabel}
          />
        </SettingsCard>
      </SettingsSection>

      {TARGETS.map((t) => {
        const saved = values.targets[t.key];
        const td = d.targets[t.key];
        return (
          <SettingsSection key={t.key} title={t.name}>
            <SettingsCard>
              <SettingsSwitch
                label={t.add}
                hint={t.hint}
                value={saved.enabled}
                disabled={settings.saving}
                onValueChange={(on) => toggleTarget(t.key, on)}
              />
              <SettingsInput
                key={`${t.key}-id-${inputsKey}`}
                ref={inputRef(`${t.key}.providerId`)}
                label="Provider ID"
                hint="This provider's internal name in Paseo's configuration. Change it only if it clashes with another provider."
                error={
                  !PROVIDER_ID.test(td.providerId.trim())
                    ? "Lowercase letters, digits and dashes, starting with a letter. Not saved."
                    : BUILT_IN_PROVIDER_IDS.includes(td.providerId.trim())
                      ? "That is one of Paseo's built-in providers. Not saved."
                      : clashingIds(d).has(td.providerId.trim())
                        ? "Another harness here already uses this ID. Neither ID is saved until they differ."
                        : d.touched.includes(`${t.key}.providerId`) && usableProviderId(td.providerId.trim()) && wouldSave.targets[t.key].providerId !== td.providerId.trim()
                          ? "The other harness keeps this ID until its own new ID is valid. Not saved yet."
                          : null
                }
                initialValue={td.providerId}
                onChangeText={onChange.targets[t.key].providerId}
              />
              <SettingsInput
                key={`${t.key}-name-${inputsKey}`}
                ref={inputRef(`${t.key}.label`)}
                label="Provider name"
                hint="The name this provider has in Paseo's model picker, next to Claude, OpenCode and the others."
                error={td.label.trim() ? null : "Cannot be empty. Not saved."}
                initialValue={td.label}
                onChangeText={onChange.targets[t.key].label}
              />
              <SettingsInput
                key={`${t.key}-command-${inputsKey}`}
                ref={inputRef(`${t.key}.command`)}
                label={`${t.name} command`}
                hint={`The program Paseo starts for these agents. A bare name such as ${t.key} is looked up on the PATH of the machine Paseo runs on.`}
                error={td.command.trim() ? null : "Cannot be empty. Not saved."}
                initialValue={td.command}
                onChangeText={onChange.targets[t.key].command}
              />
            </SettingsCard>
          </SettingsSection>
        );
      })}

      <SettingsSection title="Status">
        <SettingsCard>
          {(status.data?.targets ?? []).map((t) => (
            <SettingsRow
              key={t.target}
              label={
                t.present
                  ? `${t.label}: in Paseo's model picker`
                  : t.foreign
                    ? `${t.label}: provider ID taken`
                    : `${t.label}: not in Paseo's model picker`
              }
              hint={
                t.present
                  ? `Provider "${t.providerId}" with ${t.models.length} ${t.models.length === 1 ? "model" : "models"}: ${t.models.join(", ")}`
                  : t.foreign
                    ? `"${t.providerId}" belongs to another provider in Paseo's config. Choose another provider ID.`
                    : !t.enabled
                      ? "Turned off"
                      : !values.project
                        ? "Enter a project, then Discover"
                        : "Switch on a model it can run, and it appears"
              }
            />
          ))}
          {status.error ? <SettingsRow label="Could not read the status" error={errorText(status.error)} /> : null}
          {applying.error ? (
            <SettingsRow label="Writing the providers failed" error={errorText(applying.error)} />
          ) : null}
          {notes.map((note, i) => (
            <SettingsRow key={`note-${i}`} label={note} />
          ))}
          <SettingsAction
            label="Rewrite the providers in Paseo"
            hint="Every change already does this. Use it after editing Paseo's config by hand, or after changing or upgrading OpenCode, so its effort levels are read again."
            actionLabel={applying.isPending ? "Writing…" : "Apply"}
            disabled={applying.isPending}
            onPress={() => applying.mutate({ sweep: true })}
          />
        </SettingsCard>
      </SettingsSection>
    </View>
  );
}
