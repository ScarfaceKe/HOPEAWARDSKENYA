import { db } from "./db";
import {
  artists,
  votes,
  requests,
  categories,
  type AwardCategory,
  uploadedImages,
  pendingPayments,
  adminAuditLog,
  nomineeNotifications,
  type AdminAuditEntry,
  type NomineeNotification,
  type ArtistResponse,
  type InsertArtist,
  type InsertVote,
  type VoteResponse,
  type Request as NRequest,
  type InsertRequest,
  type UploadedImage,
  type PendingPayment,
  CATEGORY_CAP,
} from "@shared/schema";
import { eq, and, sql, lt, gte, desc, asc, ne, isNotNull } from "drizzle-orm";
import { VOTING_START, VOTING_END } from "@shared/dates";
import type { SiteVersion } from "@shared/edition";
import { paymentRecoveryJob } from "./job-runner";

// Re-exported so existing server imports (`import { CATEGORY_CAP } from "./storage"`)
// keep working; the value itself is defined once in `shared/schema.ts`.
export { CATEGORY_CAP };

export { VOTING_START, VOTING_END };

export interface IStorage {
  /** Award categories in display order; pass an edition to scope to Version A or B. */
  listCategories(version?: SiteVersion): Promise<AwardCategory[]>;
  getCategory(id: string): Promise<AwardCategory | undefined>;
  createCategory(input: { id: string; name: string; group: string; version?: SiteVersion }): Promise<AwardCategory>;
  deleteCategory(id: string): Promise<void>;
  /** Nominees and nominations still pointing at a category, used to block deletes. */
  countNomineesInCategory(id: string): Promise<{ artists: number; requests: number }>;
  getArtists(): Promise<ArtistResponse[]>;
  getArtistsByCategory(category: string): Promise<ArtistResponse[]>;
  getArtist(id: number): Promise<ArtistResponse | undefined>;
  createArtist(artist: InsertArtist): Promise<ArtistResponse>;
  deleteArtist(id: number): Promise<void>;
  createVote(vote: InsertVote): Promise<VoteResponse>;
  getVoteByReference(ref: string): Promise<VoteResponse | undefined>;
  /** Finds the vote by MegaPay's own id — the reference is now the account number. */
  getVoteByGatewayRequestId(id: string): Promise<VoteResponse | undefined>;
  /** Newest first. `limit` keeps an admin read from loading weeks of votes. */
  getVotesSince(withinMs: number, limit?: number): Promise<VoteResponse[]>;
  /**
   * Credited votes from the reversal window that can actually be re-checked
   * (they have a gateway id). Bounded, newest first, so a busy hour cannot turn
   * one reconciliation pass into thousands of gateway calls.
   */
  listVotesNeedingReverification(opts: { withinMs: number; limit?: number }): Promise<VoteResponse[]>;
  /** Removes a vote whose payment was reversed, and gives the votes back. */
  voidVoteByReference(ref: string): Promise<VoteResponse | undefined>;
  getVotesByPhone(phone: string): Promise<VoteResponse[]>;
  createRequest(request: InsertRequest, status?: string): Promise<NRequest>;
  getRequests(status?: string): Promise<NRequest[]>;
  getRequest(id: number): Promise<NRequest | undefined>;
  getRequestsByPhone(phone: string): Promise<NRequest[]>;
  updateRequestStatus(id: number, status: string): Promise<NRequest | undefined>;
  updateRequestCategory(id: number, category: string): Promise<NRequest | undefined>;
  countApprovedByCategory(category: string): Promise<number>;
  countAllApprovedByCategory(): Promise<Record<string, number>>;
  findArtistByNameCategory(name: string, category: string): Promise<ArtistResponse | undefined>;
  updateArtist(id: number, data: { name: string; imageUrl: string; posterReady?: boolean }): Promise<ArtistResponse>;
  setArtistPosterReady(id: number, posterReady: boolean): Promise<ArtistResponse>;
  updateArtistCategory(id: number, category: string): Promise<void>;
  updateArtistBio(id: number, bio: string): Promise<ArtistResponse>;
  getTotalVotesCast(): Promise<number>;
  getTotalRevenue(): Promise<{ paidVotes: number; revenueKes: number }>;
  addVotesToArtist(id: number, votes: number): Promise<ArtistResponse>;
  shuffleNominees(): Promise<void>;
  saveUploadedImage(filename: string, mimeType: string, data: string): Promise<void>;
  getUploadedImage(filename: string): Promise<UploadedImage | undefined>;
  countUploadedImages(): Promise<number>;
  deleteOrphanedUploads(olderThanMs: number): Promise<number>;
  createVoteForce(vote: InsertVote): Promise<VoteResponse>;
  createPendingPayment(reference: string, artistId: number, votesAdded: number, amountKes: number, voterPhone: string | null): Promise<void>;
  setPendingGatewayRequestId(reference: string, gatewayRequestId: string): Promise<void>;
  getPendingPayment(reference: string): Promise<PendingPayment | undefined>;
  getPendingPaymentByGatewayRequestId(id: string): Promise<PendingPayment | undefined>;
  deletePendingPayment(reference: string): Promise<void>;
  getOldPendingPayments(olderThanMs: number): Promise<PendingPayment[]>;
  /**
   * One bounded page of open vote orders for the background recovery pass,
   * oldest first (a queue, not a stack). The optional upper age bound keeps a
   * long tail of abandoned orders from crowding out fresh ones.
   */
  listPendingPaymentsForRecovery(opts: {
    olderThanMs: number;
    newerThanMs?: number;
    limit?: number;
  }): Promise<PendingPayment[]>;
  getAllPendingPayments(): Promise<PendingPayment[]>;
  purgeAbandonedPendingPayments(olderThanMs: number): Promise<number>;
  logAdminAction(entry: AdminActionInput): Promise<void>;
  getAdminAuditLog(limit?: number): Promise<AdminAuditEntry[]>;
  /** Records one WhatsApp attempt for a nominee's voting link. */
  createNomineeNotification(input: NomineeNotificationInput): Promise<NomineeNotification>;
  /** Newest first; the caller keeps the latest row per request. */
  listNomineeNotifications(limit?: number): Promise<NomineeNotification[]>;
  /** True once this nomination has received a message that WhatsApp accepted. */
  hasSentNomineeNotification(requestId: number): Promise<boolean>;
  /**
   * True once this phone has been messaged for a *different* nomination. The
   * same nominee can be approved on more than one request row; nobody should
   * receive the congratulation twice just because of a duplicate nomination.
   */
  hasSentNomineeNotificationToPhone(phone: string, exceptRequestId: number): Promise<boolean>;
}

export interface NomineeNotificationInput {
  requestId: number;
  artistId?: number | null;
  phone: string;
  link: string;
  message: string;
  status: string;
  provider?: string | null;
  providerMessageId?: string | null;
  error?: string | null;
  sentAt?: Date | null;
}

export interface AdminActionInput {
  action: string;
  entity: string;
  entityId?: string | number | null;
  summary: string;
  ip?: string | null;
}

export class DatabaseStorage implements IStorage {
  async listCategories(version?: SiteVersion): Promise<AwardCategory[]> {
    const query = db.select().from(categories);
    const scoped = version ? query.where(eq(categories.version, version)) : query;
    return await scoped.orderBy(asc(categories.displayOrder), asc(categories.name));
  }

  async getCategory(id: string): Promise<AwardCategory | undefined> {
    const [row] = await db.select().from(categories).where(eq(categories.id, id));
    return row;
  }

  async createCategory(input: { id: string; name: string; group: string; version?: SiteVersion }): Promise<AwardCategory> {
    const [{ nextOrder }] = await db
      .select({ nextOrder: sql<number>`COALESCE(MAX(${categories.displayOrder}), -1) + 1` })
      .from(categories);
    const [row] = await db
      .insert(categories)
      .values({
        ...input,
        version: input.version ?? "A",
        displayOrder: Number(nextOrder) || 0,
      })
      .returning();
    return row;
  }

  async deleteCategory(id: string): Promise<void> {
    await db.delete(categories).where(eq(categories.id, id));
  }

  async countNomineesInCategory(id: string): Promise<{ artists: number; requests: number }> {
    const [published] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(artists)
      .where(eq(artists.category, id));
    const [nominations] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(requests)
      .where(eq(requests.category, id));
    return {
      artists: Number(published?.count ?? 0),
      requests: Number(nominations?.count ?? 0),
    };
  }

  async getArtists(): Promise<ArtistResponse[]> {
    return await db.select().from(artists);
  }

  async getArtistsByCategory(category: string): Promise<ArtistResponse[]> {
    return await db.select().from(artists).where(eq(artists.category, category));
  }

  async getArtist(id: number): Promise<ArtistResponse | undefined> {
    const [artist] = await db.select().from(artists).where(eq(artists.id, id));
    return artist;
  }

  async createArtist(insertArtist: InsertArtist): Promise<ArtistResponse> {
    const [artist] = await db.insert(artists).values(insertArtist).returning();
    return artist;
  }

  async deleteArtist(id: number): Promise<void> {
    await db.delete(artists).where(eq(artists.id, id));
  }

  async createVote(insertVote: InsertVote): Promise<VoteResponse> {
    const now = Date.now();
    if (now < VOTING_START) {
      throw new Error("Voting has not started yet.");
    }
    if (now > VOTING_END) {
      throw new Error("Voting has closed. No further votes can be recorded.");
    }
    try {
      return await db.transaction(async (tx) => {
        // A callback, the vote dialog's status poll and the recovery pass can
        // all arrive for the same order in the same instant. `payment_reference`
        // is unique, so only one of them inserts and adds to the tally; the rest
        // take the row that is already there and answer "already recorded".
        //
        // `onConflictDoNothing` on purpose: a plain insert that trips the unique
        // index aborts the whole Postgres transaction, so a follow-up read in
        // the same transaction would fail and the duplicate would be a 500
        // instead of a harmless no-op.
        const [inserted] = await tx
          .insert(votes)
          .values(insertVote)
          .onConflictDoNothing({ target: votes.paymentReference })
          .returning();
        if (!inserted) {
          const [existing] = await tx
            .select()
            .from(votes)
            .where(eq(votes.paymentReference, insertVote.paymentReference));
          if (!existing) {
            throw new Error(`Vote ${insertVote.paymentReference} conflicted but could not be read back`);
          }
          return existing;
        }
        await tx.update(artists)
          .set({ totalVotes: sql`${artists.totalVotes} + ${insertVote.votesAdded}` })
          .where(eq(artists.id, insertVote.artistId));
        return inserted;
      });
    } catch (err: any) {
      console.error(`[CREATE-VOTE FAILED] ref=${insertVote.paymentReference}, artist=${insertVote.artistId}, votes=${insertVote.votesAdded}, errorCode=${err.code}, errorMessage=${err.message}`);
      throw err;
    }
  }

  async getVoteByReference(ref: string): Promise<VoteResponse | undefined> {
    const [vote] = await db.select().from(votes).where(eq(votes.paymentReference, ref));
    return vote;
  }

  async getVoteByGatewayRequestId(id: string): Promise<VoteResponse | undefined> {
    const [vote] = await db.select().from(votes).where(eq(votes.gatewayRequestId, id));
    return vote;
  }

  async getVotesSince(withinMs: number, limit = 200): Promise<VoteResponse[]> {
    const cutoff = new Date(Date.now() - withinMs);
    const safeLimit = Number.isFinite(limit) ? Math.min(Math.max(Math.trunc(limit), 1), 2000) : 200;
    return await db
      .select()
      .from(votes)
      .where(gte(votes.createdAt, cutoff))
      .orderBy(desc(votes.createdAt))
      .limit(safeLimit);
  }

  async listVotesNeedingReverification(opts: {
    withinMs: number;
    limit?: number;
  }): Promise<VoteResponse[]> {
    const cutoff = new Date(Date.now() - opts.withinMs);
    const limit = opts.limit ?? 100;
    const safeLimit = Number.isFinite(limit) ? Math.min(Math.max(Math.trunc(limit), 1), 500) : 100;
    return await db
      .select({
        id: votes.id,
        artistId: votes.artistId,
        amountKes: votes.amountKes,
        votesAdded: votes.votesAdded,
        paymentReference: votes.paymentReference,
        gatewayRequestId: votes.gatewayRequestId,
        voterPhone: votes.voterPhone,
        createdAt: votes.createdAt,
      })
      .from(votes)
      .where(and(gte(votes.createdAt, cutoff), isNotNull(votes.gatewayRequestId)))
      .orderBy(desc(votes.createdAt))
      .limit(safeLimit);
  }

  async voidVoteByReference(ref: string): Promise<VoteResponse | undefined> {
    return await db.transaction(async (tx) => {
      const [vote] = await tx.select().from(votes).where(eq(votes.paymentReference, ref));
      if (!vote) return undefined;
      await tx.delete(votes).where(eq(votes.id, vote.id));
      // GREATEST keeps the nominee's tally from going negative if the vote was
      // already the only one and someone else's count moved underneath us.
      await tx
        .update(artists)
        .set({ totalVotes: sql`GREATEST(${artists.totalVotes} - ${vote.votesAdded}, 0)` })
        .where(eq(artists.id, vote.artistId));
      return vote;
    });
  }

  async createRequest(insertRequest: InsertRequest, status: string = "pending"): Promise<NRequest> {
    const [request] = await db.insert(requests).values({ ...insertRequest, status }).returning();
    return request;
  }

  async getRequests(status?: string): Promise<NRequest[]> {
    if (status) {
      return await db.select().from(requests).where(eq(requests.status, status));
    }
    return await db.select().from(requests);
  }

  async getRequest(id: number): Promise<NRequest | undefined> {
    const [r] = await db.select().from(requests).where(eq(requests.id, id));
    return r;
  }

  async getRequestsByPhone(phone: string): Promise<NRequest[]> {
    const normalized = phone.replace(/[^0-9+]/g, "");
    return await db
      .select()
      .from(requests)
      .where(sql`regexp_replace(${requests.submitterPhone}, '[^0-9+]', '', 'g') = ${normalized}`);
  }

  async findArtistByNameCategory(name: string, category: string): Promise<ArtistResponse | undefined> {
    const [artist] = await db
      .select()
      .from(artists)
      .where(sql`lower(${artists.name}) = lower(${name}) and ${artists.category} = ${category}`)
      .orderBy(sql`${artists.id} asc`)
      .limit(1);
    return artist;
  }

  async updateArtist(id: number, data: { name: string; imageUrl: string; posterReady?: boolean }): Promise<ArtistResponse> {
    const name = data.name.trim();
    const imageUrl = data.imageUrl.trim();
    if (!name) throw new Error("Name cannot be empty");
    if (!imageUrl) throw new Error("Image URL cannot be empty");
    const [updated] = await db.update(artists)
      .set({
        name,
        imageUrl,
        ...(typeof data.posterReady === "boolean" ? { posterReady: data.posterReady } : {}),
      })
      .where(eq(artists.id, id))
      .returning();
    if (!updated) throw new Error("Artist not found");
    return updated;
  }

  async setArtistPosterReady(id: number, posterReady: boolean): Promise<ArtistResponse> {
    const [updated] = await db.update(artists)
      .set({ posterReady })
      .where(eq(artists.id, id))
      .returning();
    if (!updated) throw new Error("Artist not found");
    return updated;
  }

  async updateArtistCategory(id: number, category: string): Promise<void> {
    await db.update(artists).set({ category }).where(eq(artists.id, id));
  }

  async updateArtistBio(id: number, bio: string): Promise<ArtistResponse> {
    const [updated] = await db.update(artists).set({ bio: bio.trim() || null }).where(eq(artists.id, id)).returning();
    if (!updated) throw new Error("Artist not found");
    return updated;
  }

  async getTotalVotesCast(version?: SiteVersion): Promise<number> {
    // The official total is the paid ledger, never the cached tally. Manual
    // admin adjustments are audit-only and must not appear here.
    if (version) {
      const result = await db
        .select({ total: sql<number>`COALESCE(SUM(${votes.votesAdded}), 0)` })
        .from(votes)
        .innerJoin(artists, eq(votes.artistId, artists.id))
        .innerJoin(categories, eq(artists.category, categories.id))
        .where(eq(categories.version, version));
      return Number(result[0]?.total ?? 0);
    }
    const result = await db
      .select({ total: sql<number>`COALESCE(SUM(${votes.votesAdded}), 0)` })
      .from(votes)
      .innerJoin(artists, eq(votes.artistId, artists.id));
    return Number(result[0]?.total ?? 0);
  }

  async getTotalRevenue(version?: SiteVersion): Promise<{ paidVotes: number; revenueKes: number }> {
    if (version) {
      const result = await db
        .select({
          paidVotes: sql<number>`COALESCE(SUM(${votes.votesAdded}), 0)`,
          revenueKes: sql<number>`COALESCE(SUM(${votes.amountKes}), 0)`,
        })
        .from(votes)
        .innerJoin(artists, eq(votes.artistId, artists.id))
        .innerJoin(categories, eq(artists.category, categories.id))
        .where(eq(categories.version, version));
      return {
        paidVotes: Number(result[0]?.paidVotes ?? 0),
        revenueKes: Number(result[0]?.revenueKes ?? 0),
      };
    }
    const result = await db.select({
      paidVotes: sql<number>`COALESCE(SUM(${votes.votesAdded}), 0)`,
      revenueKes: sql<number>`COALESCE(SUM(${votes.amountKes}), 0)`,
    }).from(votes);
    return {
      paidVotes: Number(result[0]?.paidVotes ?? 0),
      revenueKes: Number(result[0]?.revenueKes ?? 0),
    };
  }

  /**
   * Ranking-only adjustment: it changes the nominee's position, but the
   * site-wide paid total is read from the `votes` ledger and never sums this.
   */
  async addVotesToArtist(id: number, votes: number): Promise<ArtistResponse> {
    const [updated] = await db.update(artists)
      .set({ totalVotes: sql`${artists.totalVotes} + ${votes}` })
      .where(eq(artists.id, id))
      .returning();
    if (!updated) throw new Error("Artist not found");
    return updated;
  }


  async getVotesByPhone(phone: string): Promise<VoteResponse[]> {
    const normalized = phone.replace(/\D/g, "");
    if (!normalized) return [];
    // Match on the subscriber part only (last 9 digits), so a vote stored as
    // 254712345678 is still found when the fan types 0712345678 — and an older
    // row saved in local format keeps working too.
    const subscriber = normalized.slice(-9);
    return await db.select().from(votes).where(
      sql`right(regexp_replace(coalesce(${votes.voterPhone}, ''), '[^0-9]', '', 'g'), 9) = ${subscriber}`
    );
  }

  async shuffleNominees(): Promise<void> {
    await db.execute(sql`UPDATE artists SET display_order = FLOOR(RANDOM() * 1000000)::INTEGER`);
  }

  async updateRequestStatus(id: number, status: string): Promise<NRequest | undefined> {
    const [request] = await db.update(requests)
      .set({ status })
      .where(eq(requests.id, id))
      .returning();
    return request;
  }

  async updateRequestCategory(id: number, category: string): Promise<NRequest | undefined> {
    const [request] = await db.update(requests)
      .set({ category })
      .where(eq(requests.id, id))
      .returning();
    return request;
  }

  async countApprovedByCategory(category: string): Promise<number> {
    const [{ count }] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(artists)
      .where(eq(artists.category, category));
    return Number(count) || 0;
  }

  async countAllApprovedByCategory(): Promise<Record<string, number>> {
    const rows = await db
      .select({ category: artists.category, count: sql<number>`count(*)::int` })
      .from(artists)
      .groupBy(artists.category);
    const out: Record<string, number> = {};
    for (const r of rows) out[r.category] = Number(r.count) || 0;
    return out;
  }

  async saveUploadedImage(filename: string, mimeType: string, data: string): Promise<void> {
    await db.insert(uploadedImages).values({ filename, mimeType, data });
  }

  async getUploadedImage(filename: string): Promise<UploadedImage | undefined> {
    const [image] = await db.select().from(uploadedImages).where(eq(uploadedImages.filename, filename));
    return image;
  }

  async countUploadedImages(): Promise<number> {
    const [{ count }] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(uploadedImages);
    return Number(count) || 0;
  }

  /**
   * One statement instead of three full-table reads: the old shape loaded every
   * nomination, every nominee and every upload row (base64 payloads excluded only
   * by luck) into Node once every 30 minutes just to find a handful of orphans.
   */
  async deleteOrphanedUploads(olderThanMs: number): Promise<number> {
    const cutoff = new Date(Date.now() - olderThanMs);
    const result = await db.execute(sql`
      DELETE FROM uploaded_images u
      WHERE u.created_at < ${cutoff}
        AND NOT EXISTS (
          SELECT 1 FROM requests r WHERE r.image_url LIKE '%' || u.filename
        )
        AND NOT EXISTS (
          SELECT 1 FROM artists a WHERE a.image_url LIKE '%' || u.filename
        )
      RETURNING u.id
    `);
    return (result as { rowCount?: number | null }).rowCount ?? 0;
  }
  async createVoteForce(insertVote: InsertVote): Promise<VoteResponse> {
    return await db.transaction(async (tx) => {
      let vote: VoteResponse;
      try {
        const [inserted] = await tx.insert(votes).values(insertVote).returning();
        vote = inserted;
      } catch (err: any) {
        if (err.code === "23505") {
          const [existing] = await tx.select().from(votes).where(eq(votes.paymentReference, insertVote.paymentReference));
          return existing;
        }
        throw err;
      }
      await tx.update(artists)
        .set({ totalVotes: sql`${artists.totalVotes} + ${insertVote.votesAdded}` })
        .where(eq(artists.id, insertVote.artistId));
      return vote;
    });
  }

  async createPendingPayment(reference: string, artistId: number, votesAdded: number, amountKes: number, voterPhone: string | null): Promise<void> {
    await db.insert(pendingPayments).values({ reference, artistId, votesAdded, amountKes, voterPhone }).onConflictDoNothing();
    // A real order exists now, so the recovery pass is worth running: it starts
    // a one-minute cadence until this order is credited or abandoned. Until
    // this point the loop is dormant and the database can go idle.
    paymentRecoveryJob.wake(15_000);
  }

  async setPendingGatewayRequestId(reference: string, gatewayRequestId: string): Promise<void> {
    await db
      .update(pendingPayments)
      .set({ gatewayRequestId })
      .where(eq(pendingPayments.reference, reference));
  }

  async getPendingPayment(reference: string): Promise<PendingPayment | undefined> {
    const [row] = await db.select().from(pendingPayments).where(eq(pendingPayments.reference, reference));
    return row;
  }

  /**
   * Looks an order up by MegaPay's transaction id. Every order sends the same
   * reference (the KCB account number), so this is how a callback or a retried
   * poll finds the right order.
   */
  async getPendingPaymentByGatewayRequestId(id: string): Promise<PendingPayment | undefined> {
    const [row] = await db
      .select()
      .from(pendingPayments)
      .where(eq(pendingPayments.gatewayRequestId, id));
    return row;
  }

  async deletePendingPayment(reference: string): Promise<void> {
    await db.delete(pendingPayments).where(eq(pendingPayments.reference, reference));
  }

  async getOldPendingPayments(olderThanMs: number): Promise<PendingPayment[]> {
    const cutoff = new Date(Date.now() - olderThanMs);
    return await db.select().from(pendingPayments).where(lt(pendingPayments.createdAt, cutoff));
  }

  async listPendingPaymentsForRecovery(opts: {
    olderThanMs: number;
    newerThanMs?: number;
    limit?: number;
  }): Promise<PendingPayment[]> {
    const now = Date.now();
    const limit = opts.limit ?? 25;
    const safeLimit = Number.isFinite(limit) ? Math.min(Math.max(Math.trunc(limit), 1), 100) : 25;

    const conditions = [lt(pendingPayments.createdAt, new Date(now - opts.olderThanMs))];
    if (opts.newerThanMs !== undefined) {
      conditions.push(gte(pendingPayments.createdAt, new Date(now - opts.newerThanMs)));
    }

    return await db
      .select()
      .from(pendingPayments)
      .where(and(...conditions))
      .orderBy(asc(pendingPayments.createdAt))
      .limit(safeLimit);
  }

  async getAllPendingPayments(): Promise<PendingPayment[]> {
    return await db.select().from(pendingPayments).orderBy(pendingPayments.createdAt);
  }

  /**
   * Deletes vote orders that were started but never paid for. They hold the
   * fan's phone number, so keeping them forever would break the retention
   * promise in the Privacy Policy; anything this old cannot still be confirmed.
   */
  async purgeAbandonedPendingPayments(olderThanMs: number): Promise<number> {
    const cutoff = new Date(Date.now() - olderThanMs);
    const deleted = await db
      .delete(pendingPayments)
      .where(lt(pendingPayments.createdAt, cutoff))
      .returning({ id: pendingPayments.id });
    return deleted.length;
  }

  async logAdminAction(entry: AdminActionInput): Promise<void> {
    await db.insert(adminAuditLog).values({
      action: entry.action,
      entity: entry.entity,
      entityId: entry.entityId == null ? null : String(entry.entityId),
      summary: entry.summary,
      ip: entry.ip ?? null,
    });
  }

  async getAdminAuditLog(limit = 100): Promise<AdminAuditEntry[]> {
    const safeLimit = Number.isFinite(limit) ? Math.min(Math.max(Math.trunc(limit), 1), 500) : 100;
    return await db.select().from(adminAuditLog).orderBy(desc(adminAuditLog.createdAt)).limit(safeLimit);
  }

  async createNomineeNotification(input: NomineeNotificationInput): Promise<NomineeNotification> {
    const [row] = await db
      .insert(nomineeNotifications)
      .values({
        requestId: input.requestId,
        artistId: input.artistId ?? null,
        phone: input.phone,
        link: input.link,
        message: input.message,
        status: input.status,
        provider: input.provider ?? null,
        providerMessageId: input.providerMessageId ?? null,
        error: input.error ?? null,
        sentAt: input.sentAt ?? null,
      })
      .returning();
    return row;
  }

  async listNomineeNotifications(limit = 200): Promise<NomineeNotification[]> {
    const safeLimit = Number.isFinite(limit) ? Math.min(Math.max(Math.trunc(limit), 1), 500) : 200;
    return await db
      .select()
      .from(nomineeNotifications)
      .orderBy(desc(nomineeNotifications.createdAt))
      .limit(safeLimit);
  }

  async hasSentNomineeNotification(requestId: number): Promise<boolean> {
    const [row] = await db
      .select({ id: nomineeNotifications.id })
      .from(nomineeNotifications)
      .where(and(eq(nomineeNotifications.requestId, requestId), eq(nomineeNotifications.status, "sent")))
      .limit(1);
    return Boolean(row);
  }

  async hasSentNomineeNotificationToPhone(phone: string, exceptRequestId: number): Promise<boolean> {
    const [row] = await db
      .select({ id: nomineeNotifications.id })
      .from(nomineeNotifications)
      .where(
        and(
          eq(nomineeNotifications.phone, phone),
          eq(nomineeNotifications.status, "sent"),
          ne(nomineeNotifications.requestId, exceptRequestId),
        ),
      )
      .limit(1);
    return Boolean(row);
  }
}

export async function seedInitialData() {
  return;
}

export const storage = new DatabaseStorage();
