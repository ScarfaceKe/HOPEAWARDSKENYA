import { pgTable, text, serial, integer, timestamp, boolean } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod";
import type { SiteVersion } from "./edition";

export const CATEGORIES = [
  { id: "kamba-male-artist", name: "Kamba Male Artist of the Year 2026", group: "Main Awards" },
  { id: "kamba-female-artist", name: "Kamba Female Artist of the Year 2026", group: "Main Awards" },
  { id: "male-artist", name: "Male Artist of the Year 2026", group: "Main Awards" },
  { id: "female-artist", name: "Female Artist of the Year 2026", group: "Main Awards" },
  { id: "upcoming-male-artist", name: "Upcoming Male Artist of the Year 2026", group: "Main Awards" },
  { id: "upcoming-female-artist", name: "Upcoming Female Artist of the Year 2026", group: "Main Awards" },
  { id: "best-female-benga", name: "Best Female Benga Artist 2026", group: "Main Awards" },
  { id: "male-benga-artist", name: "Best Male Benga Artist 2026", group: "Main Awards" },
  { id: "urban-gospel-song", name: "Urban Gospel Song of the Year 2026", group: "Main Awards" },
  { id: "worship-song", name: "Worship Song of the Year 2026", group: "Main Awards" },
  { id: "new-song", name: "New Song of the Year 2026", group: "Main Awards" },
  { id: "trending-song", name: "Trending Song of the Year 2026", group: "Main Awards" },
  { id: "love-song", name: "Love Song of the Year 2026", group: "Main Awards" },
  { id: "audio-song", name: "Audio Song of the Year 2026", group: "Main Awards" },
  { id: "collabo-song", name: "Collabo Song of the Year 2026", group: "Main Awards" },
  { id: "most-promising-artist", name: "Most Promising Artist of the Year 2026", group: "Main Awards" },
  { id: "emerging-artist", name: "Emerging Artist of the Year 2026", group: "Main Awards" },
  { id: "radio-presenter", name: "Radio Presenter of the Year 2026", group: "Media & Entertainment" },
  { id: "radio-channel", name: "Radio Channel of the Year 2026", group: "Media & Entertainment" },
  { id: "tv-channel", name: "TV Channel of the Year 2026", group: "Media & Entertainment" },
  { id: "tv-show", name: "TV Show of the Year 2026", group: "Media & Entertainment" },
  { id: "radio-show", name: "Radio Show of the Year 2026", group: "Media & Entertainment" },
  { id: "tv-presenter", name: "TV Presenter of the Year 2026", group: "Media & Entertainment" },
  { id: "youtube-channel", name: "YouTube Channel of the Year 2026", group: "Media & Entertainment" },
  { id: "tiktok-channel", name: "TikTok Channel of the Year 2026", group: "Media & Entertainment" },
  { id: "dancer", name: "Dancer of the Year 2026", group: "Performance & Creative" },
  { id: "dance-crew", name: "Dance Crew of the Year 2026", group: "Performance & Creative" },
  { id: "mc", name: "MC of the Year 2026", group: "Performance & Creative" },
  { id: "actor", name: "Actor of the Year 2026", group: "Performance & Creative" },
  { id: "male-tiktoker", name: "Best Male TikToker of the Year 2026", group: "Performance & Creative" },
  { id: "female-tiktoker", name: "Best Female TikToker of the Year 2026", group: "Performance & Creative" },
  { id: "tiktok-icon", name: "TikTok Icon of the Year 2026", group: "Performance & Creative" },
  { id: "content-creator", name: "Content Creator of the Year 2026", group: "Performance & Creative" },
  { id: "top-youtuber", name: "Top YouTuber Creator 2026", group: "Performance & Creative" },
  { id: "influencer", name: "Influencer of the Year 2026", group: "Performance & Creative" },
  { id: "dj", name: "DJ of the Year 2026", group: "Performance & Creative" },
  { id: "trending-dancer", name: "Trending Dancer of the Year 2026", group: "Performance & Creative" },
  { id: "comedian", name: "Comedian of the Year 2026", group: "Performance & Creative" },
  { id: "comedy-crew", name: "Comedy Crew of the Year 2026", group: "Performance & Creative" },
  { id: "entertainment-crew", name: "Entertainment Crew of the Year 2026", group: "Performance & Creative" },
  { id: "blogger", name: "Best Blogger of the Year 2026", group: "Performance & Creative" },
  { id: "video-vixen", name: "Video Vixen of the Year 2026", group: "Performance & Creative" },
  { id: "videographer", name: "Videographer of the Year 2026", group: "Production & Behind the Scenes" },
  { id: "producer", name: "Producer of the Year 2026", group: "Production & Behind the Scenes" },
  { id: "digital-director", name: "Digital Director of the Year 2026", group: "Production & Behind the Scenes" },
  { id: "graphic-designer", name: "Graphic Designer of the Year 2026", group: "Production & Behind the Scenes" },
  { id: "best-video", name: "Best Video of the Year 2026", group: "Production & Behind the Scenes" },
  { id: "makeup-artist", name: "Makeup Artist of the Year 2026", group: "Creative & Fashion" },
  { id: "outfit-designer", name: "Outfit Designer of the Year 2026", group: "Creative & Fashion" },
  { id: "cake-baker", name: "Cake Baker of the Year 2026", group: "Creative & Fashion" },
  { id: "salonist", name: "Salonist of the Year 2026", group: "Creative & Fashion" },
  { id: "swahili-song", name: "Swahili Song of the Year 2026", group: "Special Music" },
  { id: "kamba-song", name: "Kamba Song of the Year 2026", group: "Special Music" },
  { id: "benga-song", name: "Benga Song of the Year 2026", group: "Special Music" },
  { id: "maa-song", name: "Maa Song of the Year 2026", group: "Special Music" },
  { id: "traditional-song", name: "Traditional Song of the Year 2026", group: "Special Music" },
  { id: "junior-artist", name: "Junior Artist of the Year 2026", group: "Special Music" },
  { id: "male-worshipper", name: "Male Worshipper of the Year 2026", group: "Special Music" },
  { id: "female-worshipper", name: "Female Worshipper of the Year 2026", group: "Special Music" },
  { id: "urban-artist", name: "Urban Artist of the Year 2026", group: "Special Music" },
  { id: "rapper", name: "Rapper of the Year 2026", group: "Special Music" },
  { id: "male-songwriter", name: "Male Songwriter of the Year 2026", group: "Special Music" },
  { id: "female-songwriter", name: "Female Songwriter of the Year 2026", group: "Special Music" },
  { id: "best-guitarist", name: "Best Guitarist of the Year 2026", group: "Special Music" },
  { id: "best-pianist", name: "Best Pianist of the Year 2026", group: "Special Music" },
  { id: "eastern-region-artist", name: "Eastern Region Artist of the Year 2026", group: "Regional & Cultural" },
  { id: "kikuyu-artist", name: "Kikuyu Artist of the Year 2026", group: "Regional & Cultural" },
  { id: "kalenjin-artist", name: "Kalenjin Artist of the Year 2026", group: "Regional & Cultural" },
  { id: "maasai-artist", name: "Maa Artist of the Year 2026", group: "Regional & Cultural" },
  { id: "nairobi-region-artist", name: "Best Artist Nairobi Region 2026", group: "Regional & Cultural" },
  { id: "western-region-artist", name: "Best Artist Western Region 2026", group: "Regional & Cultural" },
  { id: "central-region-artist", name: "Best Artist Central Region 2026", group: "Regional & Cultural" },
  { id: "coast-region-artist", name: "Best Artist Coast Region 2026", group: "Regional & Cultural" },
  { id: "legend", name: "Legend of the Year 2026", group: "Special Recognition" },
  { id: "hype-man", name: "Hype Man of the Year 2026", group: "Special Recognition" },
  { id: "event-planner", name: "Event Planner of the Year 2026", group: "Special Recognition" },
  { id: "preacher", name: "Digital Evangelist of the Year 2026", group: "Special Recognition" },
  { id: "charity-group", name: "Charity Group of the Year 2026", group: "Special Recognition" },
] as const;

/**
 * Version B (non-gospel / secular music awards) categories. The admin panel can
 * add more at runtime; these are the seeded starting list. Ids are unique
 * across both versions because artists and nominations store the category id.
 */
export const CATEGORIES_B = [
  { id: "artist-of-the-year", name: "Artist of the Year 2026", group: "Main Awards" },
  { id: "song-of-the-year", name: "Song of the Year 2026", group: "Main Awards" },
  { id: "album-ep-of-the-year", name: "Album / EP of the Year 2026", group: "Main Awards" },
  { id: "best-male-artist", name: "Best Male Artist of the Year 2026", group: "Main Awards" },
  { id: "best-female-artist", name: "Best Female Artist of the Year 2026", group: "Main Awards" },
  { id: "best-new-artist", name: "Best New Artist of the Year 2026", group: "Main Awards" },
  { id: "best-collaboration", name: "Best Collaboration of the Year 2026", group: "Main Awards" },
  { id: "best-live-performer", name: "Best Live Performer of the Year 2026", group: "Main Awards" },
  { id: "most-viral-song", name: "Most Viral Song of the Year 2026", group: "Main Awards" },
  { id: "best-fan-base", name: "Best Fan Base of the Year 2026", group: "Main Awards" },
  { id: "best-hip-hop-artist", name: "Best Hip Hop Artist of the Year 2026", group: "Genre Awards" },
  { id: "best-afrobeat-artist", name: "Best Afrobeat Artist of the Year 2026", group: "Genre Awards" },
  { id: "best-rnb-soul-artist", name: "Best R&B / Soul Artist of the Year 2026", group: "Genre Awards" },
  { id: "best-gengetone-arbantone-artist", name: "Best Gengetone / Arbantone Artist of the Year 2026", group: "Genre Awards" },
  { id: "best-ohangla-artist", name: "Best Ohangla Artist of the Year 2026", group: "Genre Awards" },
  { id: "best-ohangla-song", name: "Best Ohangla Song of the Year 2026", group: "Genre Awards" },
  { id: "best-upcoming-teen-artist", name: "Best Upcoming / Teen Artist of the Year 2026", group: "Genre Awards" },
  { id: "best-music-video", name: "Best Music Video of the Year 2026", group: "Craft & Production" },
  { id: "best-producer", name: "Best Producer of the Year 2026", group: "Craft & Production" },
  { id: "best-songwriter", name: "Best Songwriter of the Year 2026", group: "Craft & Production" },
  { id: "best-dj", name: "Best DJ of the Year 2026", group: "Craft & Production" },
  // "best-guitarist" already belongs to Version A's live category, so this
  // one carries a -b suffix to keep every category id unique.
  { id: "best-guitarist-b", name: "Best Guitarist of the Year 2026", group: "Instrumentalists" },
  { id: "best-lead-guitarist", name: "Best Lead Guitarist of the Year 2026", group: "Instrumentalists" },
  { id: "best-bass-guitarist", name: "Best Bass Guitarist of the Year 2026", group: "Instrumentalists" },
  { id: "best-acoustic-guitarist", name: "Best Acoustic Guitarist of the Year 2026", group: "Instrumentalists" },
  { id: "best-group-band", name: "Best Group / Band of the Year 2026", group: "Performance & Groups" },
  { id: "best-dance-choreography", name: "Best Dance / Choreography of the Year 2026", group: "Performance & Groups" },
  { id: "lifetime-achievement-award", name: "Lifetime Achievement Award of the Year 2026", group: "Special Recognition" },
] as const;

/**
 * Every Version B category name ends with "of the Year 2026" (for example
 * "Best Male Artist of the Year 2026"). Fix the ending an admin typed, or add
 * it when it is missing. Already-correct names come back unchanged.
 */
export function versionBCategoryName(raw: string): string {
  const base = raw
    .trim()
    .replace(/\s+/g, " ")
    .replace(/\s+of\s+the\s+year(?:\s+\d{4})?\s*$/i, "")
    .trim();
  if (!base) return raw.trim().replace(/\s+/g, " ");
  return `${base} of the Year 2026`;
}

/**
 * The compact category label shown on nominee cards and discovery rows.
 * Drops the year, and drops "of the Year" when a more specific name remains
 * ("Kamba Male Artist of the Year 2026" -> "Kamba Male Artist"). The flagship
 * awards keep "of the Year", because "Artist", "Song" or "Album / EP" alone
 * reads wrong on a card.
 */
export function shortCategoryName(name: string): string {
  const trimmed = name.trim().replace(/\s+/g, " ");
  const withoutYear = trimmed.replace(/\s+20\d{2}\s*$/i, "").trim();
  const stem = withoutYear.replace(/\s+of\s+the\s+year$/i, "").trim();
  if (!stem) return trimmed || "Nominee";
  if (/^(artist|song|album\s*\/\s*ep)$/i.test(stem)) return withoutYear;
  return stem;
}

/**
 * Maximum number of approved nominees published in a single category.
 * Lives in `shared` so the nomination API, the admin panel and the
 * client-facing legal pages all quote the same limit.
 */
export const CATEGORY_CAP = 9;

/**
 * The award categories an admin can add at runtime.
 *
 * `CATEGORIES` above started as the only source of truth and is now the seed
 * for this table plus the offline fallback the client renders before the live
 * list arrives. Nomination, voting and every category listing read the table,
 * so a category added in the admin panel is a first-class category everywhere.
 */
export const categories = pgTable("categories", {
  /** URL-safe slug, e.g. "kamba-song". Derived from the name when created. */
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  /** Award group shown as a section heading, e.g. "Main Awards". */
  group: text("group_name").notNull(),
  /** Which site edition owns this category: "A" (current) or "B" (non-gospel awards). */
  version: text("version").notNull().default("A").$type<SiteVersion>(),
  displayOrder: integer("display_order").notNull().default(0),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export type AwardCategory = typeof categories.$inferSelect;
/** The three fields every screen needs; what `/api/categories` returns. */
export type AwardCategoryOption = Pick<AwardCategory, "id" | "name" | "group">;

export type CategoryId = typeof CATEGORIES[number]["id"];

export function isSongCategory(categoryId: string): boolean {
  const cat = CATEGORIES.find((c) => c.id === categoryId);
  if (!cat) {
    // A category an admin added after this build has no entry above, and its id
    // is derived from a name like "Best Gospel Song 2026", so the same test
    // works on the slug.
    if (/songwriter/.test(categoryId)) return false;
    return /(^|-|_)songs?(-|_|$)/.test(categoryId);
  }
  if (/songwriter/i.test(cat.name)) return false;
  return /\bsong\b/i.test(cat.name);
}

export const artists = pgTable("artists", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  genre: text("genre").notNull(),
  imageUrl: text("image_url").notNull(),
  /**
   * Admin-confirmed: the image is the nominee's official campaign poster. The
   * social queue only uses these when `social_automation.only_with_posters` is on;
   * an ordinary profile photo must never be published as an official poster.
   */
  posterReady: boolean("poster_ready").notNull().default(false),
  category: text("category").notNull(),
  totalVotes: integer("total_votes").notNull().default(0),
  displayOrder: integer("display_order").notNull().default(0),
  bio: text("bio"),
  /** When the nominee was published. Drives the "new this week" discovery rail. */
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const insertArtistSchema = createInsertSchema(artists).omit({
  id: true,
  totalVotes: true,
  displayOrder: true,
  createdAt: true,
}).refine(
  // Existence is checked against the `categories` table by the route: the static
  // list no longer contains every category an admin may have added.
  (a) => a.category.trim().length > 0,
  { message: "Choose a category", path: ["category"] },
);

export const votes = pgTable("votes", {
  id: serial("id").primaryKey(),
  artistId: integer("artist_id").notNull(),
  amountKes: integer("amount_kes").notNull(),
  votesAdded: integer("votes_added").notNull(),
  /** Our own order reference, echoed back by MegaPay on every status call. */
  paymentReference: text("payment_reference").notNull(),
  /**
   * MegaPay's transaction id, kept after the vote is credited so a later
   * reversal can be checked against `/backend/v1/transactionstatus`.
   */
  gatewayRequestId: text("gateway_request_id"),
  voterPhone: text("voter_phone"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertVoteSchema = createInsertSchema(votes).omit({
  id: true,
  createdAt: true,
});

export const requests = pgTable("requests", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  imageUrl: text("image_url").notNull(),
  category: text("category").notNull(),
  submitterName: text("submitter_name").notNull(),
  submitterPhone: text("submitter_phone").notNull(),
  status: text("status").notNull().default("pending"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertRequestSchema = createInsertSchema(requests).omit({
  id: true,
  status: true,
  createdAt: true,
}).refine(
  // See insertArtistSchema: the route checks the category against the table.
  (r) => r.category.trim().length > 0,
  { message: "Choose a category", path: ["category"] },
);

export type Artist = typeof artists.$inferSelect;
export type InsertArtist = z.infer<typeof insertArtistSchema>;

export type VoteRecord = typeof votes.$inferSelect;
export type InsertVote = z.infer<typeof insertVoteSchema>;

export type Request = typeof requests.$inferSelect;
export type InsertRequest = z.infer<typeof insertRequestSchema>;


export const pendingPayments = pgTable("pending_payments", {
  id: serial("id").primaryKey(),
  reference: text("reference").notNull(),
  /**
   * MegaPay's own `transaction_request_id` (also handed to the browser as
   * `checkout_id`). Required to ask `/backend/v1/transactionstatus` whether a
   * payment actually went through when the callback never arrives.
   */
  gatewayRequestId: text("gateway_request_id"),
  artistId: integer("artist_id").notNull(),
  votesAdded: integer("votes_added").notNull(),
  amountKes: integer("amount_kes").notNull(),
  voterPhone: text("voter_phone"),
  createdAt: timestamp("created_at").defaultNow(),
});

export type PendingPayment = typeof pendingPayments.$inferSelect;

/**
 * Who changed what in the admin panel, and when. Every admin mutation writes a
 * row so a disputed vote or nominee change can be traced after the fact.
 */
export const adminAuditLog = pgTable("admin_audit_log", {
  id: serial("id").primaryKey(),
  action: text("action").notNull(),
  entity: text("entity").notNull(),
  entityId: text("entity_id"),
  summary: text("summary").notNull(),
  ip: text("ip"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export type AdminAuditEntry = typeof adminAuditLog.$inferSelect;

export const uploadedImages = pgTable("uploaded_images", {
  id: serial("id").primaryKey(),
  filename: text("filename").notNull(),
  mimeType: text("mime_type").notNull(),
  data: text("data").notNull(),
  createdAt: timestamp("created_at").defaultNow(),
});

export type UploadedImage = typeof uploadedImages.$inferSelect;

/**
 * One row per attempt to put a nominee's voting link in their own hands on
 * WhatsApp. Kept in the database (not memory) so a resend is a decision the
 * admin can see, and so a restart never looks like "nobody was ever messaged".
 *
 * `status`: `sent` · `failed` · `not_configured` (no Meta credentials yet, the
 * message is waiting for a one-tap `wa.me` send) · `skipped` (voting closed).
 */
export const nomineeNotifications = pgTable("nominee_notifications", {
  id: serial("id").primaryKey(),
  requestId: integer("request_id").notNull(),
  artistId: integer("artist_id"),
  /** E.164 without the plus, e.g. 254712345678. */
  phone: text("phone").notNull(),
  link: text("link").notNull(),
  /** The exact text sent (or handed to the one-tap fallback). */
  message: text("message").notNull(),
  channel: text("channel").notNull().default("whatsapp"),
  status: text("status").notNull(),
  provider: text("provider"),
  providerMessageId: text("provider_message_id"),
  error: text("error"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  sentAt: timestamp("sent_at"),
});

export type NomineeNotification = typeof nomineeNotifications.$inferSelect;

export type ArtistResponse = Artist;
export type ArtistsListResponse = Artist[];

export type CreateVoteRequest = InsertVote;
export type VoteResponse = VoteRecord;
