import { fileURLToPath } from "node:url";
import { defineConfig } from "wxt";

export default defineConfig({
  modules: ["@wxt-dev/module-react"],
  outDirTemplate: "feedback-fixes-{{browser}}-mv{{manifestVersion}}{{modeSuffix}}",
  vite: () => ({
    resolve: {
      alias: {
        "@": fileURLToPath(new URL(".", import.meta.url)),
      },
    },
  }),
  manifest: {
    name: "Tab Hub",
    description: "A local visual home for saved tab groups and the fragments that matter.",
    version: "0.3.2",
    commands: {
      "save-current-group": { description: "Save the active browser group", suggested_key: { default: "Ctrl+Shift+1", mac: "MacCtrl+Shift+1" } },
      "save-current-tab": { description: "Save the active tab", suggested_key: { default: "Ctrl+Shift+2", mac: "MacCtrl+Shift+2" } },
      "mark-selected-text": { description: "Save selected passage", suggested_key: { default: "Ctrl+Shift+3", mac: "MacCtrl+Shift+3" } },
      "mark-region": { description: "Save part of the page", suggested_key: { default: "Ctrl+Shift+4", mac: "MacCtrl+Shift+4" } },
      "open-hub": { description: "Open Tab Hub" }
    },
    permissions: [
      "activeTab",
      "alarms",
      "clipboardWrite",
      "contextMenus",
      "debugger",
      "favicon",
      "scripting",
      "storage",
      "tabs",
      "tabGroups",
      "unlimitedStorage"
    ],
    host_permissions: ["<all_urls>"]
  }
});
