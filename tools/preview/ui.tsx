// Stand-ins for @getpaseo/plugin/client/ui, drawn with React Native primitives so the real
// settings screen renders in a browser. They approximate Paseo's look; they are not Paseo.
import type { ReactNode } from "react";
import { Pressable, Switch, Text, TextInput, View } from "react-native";
import { theme } from "./theme";

const c = theme.colors;
// Paseo stacks a text field under its label on phones; the stand-in does the same.
const compact = typeof location !== "undefined" && new URLSearchParams(location.search).has("compact");
const rowStyle = { flexDirection: "row" as const, alignItems: "center" as const, gap: 16, paddingHorizontal: 16, paddingVertical: 12 };
const inputRowStyle = compact ? { ...rowStyle, flexDirection: "column" as const, alignItems: "stretch" as const, gap: 8 } : rowStyle;

export function SettingsSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <View style={{ marginBottom: 22 }}>
      <Text style={{ color: c.foregroundMuted, fontSize: 13, fontWeight: "600", marginBottom: 8, marginLeft: 4 }}>{title}</Text>
      {children}
    </View>
  );
}

export function SettingsCard({ children }: { children: ReactNode }) {
  const items = (Array.isArray(children) ? children.flat() : [children]).filter(Boolean);
  return (
    <View style={{ backgroundColor: c.surface1, borderRadius: 12, borderWidth: 1, borderColor: c.border, overflow: "hidden" }}>
      {items.map((child, i) => (
        <View key={i} style={i ? { borderTopWidth: 1, borderTopColor: c.border } : undefined}>
          {child as ReactNode}
        </View>
      ))}
    </View>
  );
}

function Label({ label, hint, error }: { label: string; hint?: string; error?: string | null }) {
  return (
    <View style={{ flex: 1, gap: 2 }}>
      <Text style={{ color: c.foreground, fontSize: 15 }}>{label}</Text>
      {hint ? <Text style={{ color: c.foregroundMuted, fontSize: 13 }}>{hint}</Text> : null}
      {error ? <Text style={{ color: c.statusDanger, fontSize: 13 }}>{error}</Text> : null}
    </View>
  );
}

export function SettingsRow({ label, hint, error, children }: { label: string; hint?: string; error?: string | null; children?: ReactNode }) {
  return (
    <View style={rowStyle}>
      <Label label={label} hint={hint} error={error} />
      {children}
    </View>
  );
}

export function SettingsSwitch(props: { label: string; hint?: string; value: boolean; disabled?: boolean; onValueChange(v: boolean): void }) {
  return (
    <View style={rowStyle}>
      <Label label={props.label} hint={props.hint} />
      <Switch value={props.value} disabled={props.disabled} onValueChange={props.onValueChange} accessibilityLabel={props.label} />
    </View>
  );
}

export function SettingsInput(props: { label: string; hint?: string; error?: string | null; initialValue?: string; placeholder?: string; onChangeText(t: string): void }) {
  return (
    <View style={inputRowStyle}>
      <Label label={props.label} hint={props.hint} error={props.error} />
      <TextInput
        accessibilityLabel={props.label}
        defaultValue={props.initialValue}
        placeholder={props.placeholder}
        onChangeText={props.onChangeText}
        style={{ width: compact ? undefined : 240, color: c.foreground, backgroundColor: c.surface0, borderWidth: 1, borderColor: c.border, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 7, fontSize: 14 }}
      />
    </View>
  );
}

export function SettingsAction(props: { label: string; hint?: string; actionLabel: string; disabled?: boolean; onPress(): void }) {
  return (
    <View style={rowStyle}>
      <Label label={props.label} hint={props.hint} />
      <Pressable accessibilityRole="button" accessibilityLabel={props.actionLabel} disabled={props.disabled} onPress={props.onPress}
        style={{ borderWidth: 1, borderColor: c.border, borderRadius: 8, paddingHorizontal: 14, paddingVertical: 7, opacity: props.disabled ? 0.5 : 1 }}>
        <Text style={{ color: c.foreground, fontSize: 14 }}>{props.actionLabel}</Text>
      </Pressable>
    </View>
  );
}

const GLYPHS: Record<string, string> = {
  ChevronRight: "›", ChevronDown: "⌄", Check: "✓",
  CircleSlash: "⊘", ShieldAlert: "⛉", ShieldX: "⛒", Lock: "🔒︎", TriangleAlert: "⚠︎",
};
export function Icon({ name, size, color }: { name?: string; size?: number; color?: string }) {
  return <Text style={{ color, fontSize: (size ?? 16) + 2, lineHeight: (size ?? 16) + 2, width: size }}>{GLYPHS[name ?? ""] ?? "•"}</Text>;
}
