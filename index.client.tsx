import type { PluginClientContext, PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { SidebarRow } from "@getpaseo/plugin/client/ui";
import { VertexSettingsScreen } from "./client/settings-screen";

const SETTINGS_ID = "vertex";

export default function contribute(client: PluginClientContext) {
  client.addSettingsScreen({ id: SETTINGS_ID, title: "Vertex AI (Gemini Platform)", icon: "Cloud", Component: VertexSettingsScreen });

  // A sidebar row under New workspace, History and the rest, that opens the settings screen.
  function VertexSidebarItem(_props: PluginSidebarItemProps) {
    return <SidebarRow icon="Cloud" onPress={() => client.openSettings(SETTINGS_ID)} />;
  }
  client.addSidebarHeaderItem({ id: "vertex-settings", title: "Vertex AI", Component: VertexSidebarItem });

  client.addCommandCenterItem({
    id: "open-vertex-settings",
    title: "Vertex AI (Gemini Platform) settings",
    icon: "Cloud",
    context: "global",
    onSelect({ openSettings }) {
      openSettings(SETTINGS_ID);
    },
  });
  return () => {};
}
