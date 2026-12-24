// ─── Hope Awards Kenya — edition switch (Version A / Version B) ──────────────
// Version A is the current (3rd Edition) gospel-centred awards. Version B is
// the next edition for secular (non-gospel) music artists. The admin panel
// switches the live site between the two; this module holds the shared facts
// so the server, the admin panel and every public page agree on them.

export type SiteVersion = "A" | "B";

export const SITE_VERSIONS: readonly SiteVersion[] = ["A", "B"];

/** Anything that is not exactly "B" is Version A (the existing edition). */
export function parseSiteVersion(value: unknown): SiteVersion {
  return value === "B" ? "B" : "A";
}

/** Edition label shown on Version B surfaces (Version A keeps "3rd Edition"). */
export const VERSION_B_EDITION = "4th Edition";

/** Display label for each edition, used by titles, meta tags and legal pages. */
export const EDITION_LABELS: Record<SiteVersion, string> = {
  A: "3rd Edition",
  B: VERSION_B_EDITION,
};

export function editionLabel(version: SiteVersion): string {
  return EDITION_LABELS[version];
}

/** Public version labels for the admin switch. */
export const SITE_VERSION_LABELS: Record<SiteVersion, string> = {
  A: "Version A — Current awards (gospel music & creatives)",
  B: "Version B — Music Awards (non-gospel / secular artists)",
};

/** Wording every Version B surface uses while voting is not open yet. */
export const VOTING_SOON_HEADLINE = "Voting starts soon";
export const VOTING_SOON_TEXT =
  "Voting is starting soon. Votes will be paid for through the same M-Pesa channels, at KES 10 per vote.";
