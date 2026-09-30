import { readFileSync, writeFileSync } from "node:fs";

const path = "process/round-3/ACCEPTANCE.json";
const brief = readFileSync("process/round-3/BRIEF-v0.3.md", "utf8").split("# Part 2 · What to change")[1];
const items = [];
let section = "part2";
let sequence = 0;
for (const line of brief.split("\n")) {
  const text = line.trim();
  if (!text || text === "---" || /^\|[- :|]+\|$/.test(text)) continue;
  if (/^#{2,3} /.test(text)) {
    section = text.replace(/^#+ /, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/-$/, "");
    sequence = 0;
  }
  if (/^#{2,3} |^- |^\|/.test(text) || !text.startsWith("```")) {
    items.push({
      id: `${section}-${++sequence}`,
      description: text.replace(/^#+ /, "").replace(/^- /, ""),
      passes: false,
      evidence: []
    });
  }
}
writeFileSync(path, `${JSON.stringify(items, null, 2)}\n`, { flag: "wx" });
