export function shortcutLabel(binding: string, mac = /Mac/.test(navigator.platform)): string {
  if (!mac) return binding;
  return binding.split("+").map(key => ({
    Ctrl: "⌃", Control: "⌃", MacCtrl: "⌃", Command: "⌘", Meta: "⌘", Shift: "⇧", Alt: "⌥"
  }[key] ?? key)).join("");
}
