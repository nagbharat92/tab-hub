import { expect, it } from "vitest";
import { shortcutLabel } from "../../src/shortcuts";

it("keeps real Control distinct from Command and formats actual custom bindings", () => {
  expect(shortcutLabel("Ctrl+Shift+5", true)).toBe("⌃⇧5");
  expect(shortcutLabel("Command+Shift+5", true)).toBe("⌘⇧5");
  expect(shortcutLabel("MacCtrl+Shift+4", true)).toBe("⌃⇧4");
  expect(shortcutLabel("Ctrl+Shift+2", false)).toBe("Ctrl+Shift+2");
  expect(shortcutLabel("Alt+Shift+X", true)).toBe("⌥⇧X");
});
