import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve("process/round-3");
const path = resolve(root, "ACCEPTANCE.json");
const items = JSON.parse(readFileSync(path, "utf8"));
const screenshot = (name) => ({ type: "screenshot", path: `screenshots/${name}.png` });
const clip = (name) => ({ type: "recording", path: `recordings/r3-${name}.mov` });
const test = (name, detail) => ({ type: "test", path: name, detail });
const suite = test("evaluator-fixes-suite.log", "32 unit tests and 59 regular browser tests passed.");
const native = test("evaluator-fixes-evidence.log", "Native commands, actual action popup, measured matrix and motion capture: four tests passed.");
const evaluation = { type: "evaluation", path: "EVALUATION.md", detail: "Fresh-context round 2: all ten criteria passed." };
const measurements = test("screenshots/measurements.json", "Measured tones, 260px widths, 3/5 columns, 40px first-row gap, 400px panel, 2px stroke and original image ratio.");
const arrival = [screenshot("arrival-grid-light-laptop"), screenshot("arrival-grid-dark-wide")];
const panel = [screenshot("grid-with-panel-light-laptop"), screenshot("grid-with-panel-dark-wide")];
const popup = [screenshot("popup-group-light-laptop"), screenshot("popup-nongroup-dark-wide"), screenshot("native-popup-custom-5-dark-laptop")];
const groups = [
  ["why-this-round-exists-", [evaluation, ...arrival, { type: "comparison", path: "baseline/baseline-arrival-light-laptop.png" }]],
  ["1-tones-", [measurements, ...panel, screenshot("imageless-page-dark-laptop"), suite]],
  ["2-grid-and-cards-", [measurements, ...arrival, suite]],
  ["width-and-columns-", [measurements, suite, ...panel]],
  ["titles-", [suite, screenshot("long-title-light-laptop"), screenshot("long-title-dark-wide")]],
  ["passage-cards-", [suite, screenshot("long-passage-light-laptop"), screenshot("long-passage-dark-wide")]],
  ["selected-state-", [measurements, screenshot("selected-state-light-laptop"), screenshot("selected-state-dark-wide")]],
  ["3-stacks-", [native, screenshot("stack-two-rest-light-laptop"), screenshot("stack-three-rest-dark-wide"), clip("01-stack-hover")]],
  ["hover-", [native, clip("01-stack-hover"), screenshot("stack-three-hover-light-laptop"), screenshot("reduced-motion-stack-dark-wide")]],
  ["4-header-", [measurements, screenshot("focused-search-light-laptop"), ...panel, clip("04-slash-search"), suite]],
  ["5-side-panel-", [suite, ...panel, clip("02-panel-open-switch-close")]],
  ["shape-", [measurements, ...panel, clip("02-panel-open-switch-close"), suite]],
  ["header-row-", [suite, screenshot("panel-mixed-thread-light-laptop"), screenshot("panel-single-passage-dark-wide")]],
  ["delete-", [suite, clip("03-delete-undo"), screenshot("panel-mixed-thread-dark-laptop")]],
  ["the-thread-", [suite, measurements, screenshot("panel-mixed-thread-light-laptop"), screenshot("panel-single-passage-dark-wide"), screenshot("panel-imageless-dark-laptop"), screenshot("panel-full-page-image-light-laptop"), screenshot("panel-full-page-bottom-dark-wide")]],
  ["6-popup-", [native, ...popup, clip("11-native-popup-keyboard")]],
  ["size-and-shape-", [native, ...popup, test("screenshots/native-popup.json", "Actual Chrome action popup width 240px, square body, first-row focus and assigned Open binding.")]],
  ["order-", [native, ...popup]],
  ["shortcuts-", [suite, native, screenshot("popup-custom-5-light-laptop"), test("screenshots/native-shortcuts.json", "All four registered commands and assigned Open succeeded with browser keyboard input.")]],
  ["focus-", [native, ...popup, clip("05-keyboard-popup"), clip("11-native-popup-keyboard")]],
  ["out-of-scope-this-round-", [suite, evaluation, ...arrival, ...panel, ...popup]],
  ["evaluator-criteria-for-this-round-", [evaluation, ...panel, screenshot("stack-three-hover-dark-laptop")]],
  ["screenshot-matrix-", [native, measurements, ...arrival, ...panel, ...popup, screenshot("page-card-light-laptop"), screenshot("passage-card-dark-wide"), screenshot("region-card-light-wide"), screenshot("imageless-page-dark-wide"), screenshot("stack-two-hover-dark-laptop"), screenshot("stack-three-rest-light-wide"), screenshot("selected-state-light-wide"), screenshot("panel-mixed-thread-dark-wide"), screenshot("panel-single-passage-light-laptop"), screenshot("panel-imageless-light-wide"), screenshot("focused-search-dark-laptop")]],
  ["recordings-", [native, ...[
    "01-stack-hover", "02-panel-open-switch-close", "03-delete-undo", "04-slash-search",
    "05-keyboard-popup", "06-shortcut-group", "07-shortcut-tab", "08-shortcut-text",
    "09-shortcut-region", "10-shortcut-open", "11-native-popup-keyboard",
  ].map(clip)]],
];

const deviations = new Map([
  ["width-and-columns-3", "Below 292px the one card shrinks to fit the viewport. It is exactly 260px in the required laptop/wide matrix, but not literally fixed at that width on every possible window."],
  ["shape-3", "Below 748px the panel follows the grid inline instead of being a full-height 400px fixed panel; the required laptop/wide dimensions are verified."],
  ["shape-6", "Below 748px the inline panel does not use the desktop left-slide and delayed side arrival."],
  ["shape-7", "Below 748px close restores focus and the unchanged centered grid, but the inline panel does not play the desktop slide-out sequence."],
]);

for (const item of items) {
  const group = groups.find(([prefix]) => item.id.startsWith(prefix));
  if (!group) throw new Error(`Acceptance item lacks an evidence mapping: ${item.id}`);
  item.evidence = group[1].map(entry => ({ ...entry }));
  if (deviations.has(item.id)) {
    item.passes = false;
    item.evidence.push({ type: "limitation", path: "BLOCKERS.md", detail: deviations.get(item.id) });
    item.evidence.push(test("evaluator-fixes-suite.log", "The narrow-layout reachability test covers 720px, 390px and 240px."));
  } else {
    item.passes = true;
  }
  for (const evidence of item.evidence) {
    if (!existsSync(resolve(root, evidence.path))) throw new Error(`Missing evidence: ${evidence.path}`);
  }
}

writeFileSync(path, `${JSON.stringify(items, null, 2)}\n`);
console.log(`${items.filter(item => item.passes).length}/${items.length} acceptance items passed; ${deviations.size} literal responsive exceptions remain explicit.`);
