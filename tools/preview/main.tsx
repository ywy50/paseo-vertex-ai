// Renders the real settings screen with demo data, for screenshots. Run: npm run screenshots
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import { ScrollView, Text, View } from "react-native";
import { VertexSettingsScreen } from "../../client/settings-screen";
import { theme } from "./theme";

const compact = new URLSearchParams(location.search).has("compact");
const props = { theme, layout: { platform: "web", compact }, host: { id: "demo", label: "Demo host" }, params: {} } as any;

function Frame() {
  return (
    <View style={{ backgroundColor: theme.colors.surface0, minHeight: "100%" as any }}>
      <View style={{ paddingHorizontal: compact ? 16 : 32, paddingVertical: 16, borderBottomWidth: 1, borderBottomColor: theme.colors.border }}>
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13 }}>Settings › Plugins</Text>
        <Text style={{ color: theme.colors.foreground, fontSize: 20, fontWeight: "600", marginTop: 2 }}>Vertex AI (Gemini Platform)</Text>
      </View>
      <ScrollView contentContainerStyle={{ padding: compact ? 16 : 32, maxWidth: 780, width: "100%" as any, alignSelf: "center" }}>
        <VertexSettingsScreen {...props} />
      </ScrollView>
    </View>
  );
}

createRoot(document.getElementById("root")!).render(
  <QueryClientProvider client={new QueryClient()}>
    <Frame />
  </QueryClientProvider>,
);
