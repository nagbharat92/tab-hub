type PageIdentity = { title: string; site: string; siteName?: string };

const normalized = (value: string) => value.normalize("NFKC").toLocaleLowerCase()
  .replace(/^www\./, "").replace(/[^\p{L}\p{N}]/gu, "");

/** Display-only: the stored title remains the search and backup source of truth. */
export function displayTitle(page: PageIdentity): string {
  const host = page.site.replace(/^www\./i, "").toLowerCase();
  const names = [page.siteName ?? "", host, host.replace(/\.[^.]+$/, "")].filter(Boolean);
  for (const name of names) {
    for (const separator of [...page.title.matchAll(/[|·–—-]/g)].reverse()) {
      const remainder = page.title.slice(0, separator.index).trim();
      const suffix = page.title.slice(separator.index + 1).trim();
      if (normalized(name) !== normalized(suffix)) continue;
      if (!remainder || !/\s/.test(remainder) && [...remainder].length < 4) return page.title;
      return remainder;
    }
  }
  return page.title;
}
