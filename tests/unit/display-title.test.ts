import { describe, expect, it } from "vitest";
import { displayTitle } from "../../src/display-title";
import { searchThreads } from "../../src/search";
import { projectThreads } from "../../src/threads";

describe("conservative display titles", () => {
  it("recognizes every specified suffix delimiter and normalized site names", () => {
    for (const delimiter of ["|", "-", "·", "–", "—"]) {
      expect(displayTitle({ title: `Social media ${delimiter} Claude`, site: "claude.ai" })).toBe("Social media");
    }
    expect(displayTitle({ title: "Birthday Calendar: Compare Rarity by Date | Birthday Traffic",
      site: "birthdaytraffic.com", siteName: "Birthday Traffic" })).toBe("Birthday Calendar: Compare Rarity by Date");
    expect(displayTitle({ title: "A typography study — www.archive.design", site: "archive.design" })).toBe("A typography study");
    expect(displayTitle({ title: "Social media-Claude", site: "claude.ai" })).toBe("Social media");
    expect(displayTitle({ title: "A quiet frame | Design-Studio", site: "studio.test", siteName: "Design-Studio" })).toBe("A quiet frame");
  });
  it("never guesses at unrelated suffixes, and protects empty or short single-word titles", () => {
    for (const title of ["Art | Claude", " | Claude", "Social media - Not Claude", "Claude", "What - ever"]) {
      expect(displayTitle({ title, site: "claude.ai" })).toBe(title);
    }
    expect(displayTitle({ title: "Type | Claude", site: "claude.ai" })).toBe("Type");
  });
  it("retains raw titles and optional site metadata in storage projection and search", () => {
    const card = { id: "c", groupId: "g", title: "Social media - Claude", site: "claude.ai",
      siteName: "Claude", url: "https://claude.ai/social", savedAt: 1, order: 0, note: "" };
    const threads = projectThreads({ cards: [card], groups: [], archives: { cards: {}, groups: {} } }, []);
    expect(displayTitle(threads[0]!.face)).toBe("Social media");
    expect(searchThreads(threads, "Claude")[0]!.face.title).toBe(card.title);
    expect(threads[0]!.face.siteName).toBe("Claude");
    expect(card.title).toBe("Social media - Claude");
  });
});
