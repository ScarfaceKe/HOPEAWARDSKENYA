import type { Express, Request, Response, NextFunction } from "express";
import type { Server } from "http";
import session from "express-session";
import MemoryStore from "memorystore";
import multer from "multer";
import path from "path";
import { pool } from "./db";
import { storage, CATEGORY_CAP, VOTING_START, VOTING_END } from "./storage";
import {
  paymentRecoveryJob,
  voteReconcileJob,
  maintenanceJob,
  type JobResult,
} from "./job-runner";
import { apiCache, imgCache, TTL_API, TTL_IMG } from "./cache";
import { api } from "@shared/routes";
import { HALL_OF_FAME_REVEAL, VOTING_OPEN_DATE } from "@shared/dates";
import { insertRequestSchema, CATEGORIES, CATEGORIES_B, versionBCategoryName, type ArtistResponse, type AwardCategoryOption, type PendingPayment, type NomineeNotification } from "@shared/schema";
import type { SiteVersion } from "@shared/edition";
import { getSiteVersion, setSiteVersion } from "./site-mode";
import { DISCOVERY_TAGS, categoriesWithTag, type DiscoveryTagId } from "@shared/categoryContent";
import {
  collectionAccountNumber,
  PENDING_PAYMENT_RETENTION_DAYS,
  VOTE_PRICE_KES,
  ussdNomineeCode,
} from "@shared/site";
import { z } from "zod";
import crypto from "crypto";
import { recordAlert, recordAlertThrottled, getRecentAlerts } from "./alerts";
import { parseVoteOrder, voteVelocity, maskPhone, normalizeVotePhone } from "./vote-rules";
import { classifySettlement, paymentFailureReason } from "./payment-proof";
import { issueCsrfToken, requireCsrf } from "./csrf";
import { verifyTotp, twoFactorEnabled, enrollmentSecret, otpauthUri } from "./totp";
import {
  getManualVoteSettings,
  setManualVoteSettings,
  MAX_MANUAL_VOTES_PER_ADDITION,
} from "./manual-votes";
import { registerUssdRoutes } from "./ussd";
import {
  buildNomineeMessage,
  nomineeVotingLink,
  notifyNominee,
  votingState,
  waLinkFor,
  whatsappConfig,
} from "./whatsapp";
import {
  claimWhatsAppBatch,
  getWhatsAppAutomationState,
  isWhatsAppAutomationPaused,
  setWhatsAppAutomationPaused,
  WHATSAPP_BATCH_SIZE,
  WHATSAPP_MESSAGE_GAP_MS,
  WHATSAPP_RUN_INTERVAL_MS,
} from "./whatsapp-control";
import {
  SOCIAL_PLATFORMS,
  getSocialAccounts,
  getSocialStatus,
  runSocialQueue,
  runSocialQueueOnce,
  setSocialAutomationEnabled,
  setSocialOnlyWithPosters,
  socialConnectUrl,
  socialPostingAllowedInThisProcess,
  zernioConfigured,
  type SocialPlatform,
} from "./social";

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

// Edition-scoped payloads must revalidate with the server. A browser that kept
// Version B's list for 30-60s would keep showing it after the admin switches
// back to Version A. The server still has its short in-process cache.
const EDITION_CACHE_CONTROL = "no-cache";

const loginAttempts = new Map<string, { count: number; lockedUntil: number | null }>();
const MAX_LOGIN_ATTEMPTS = 5;
const LOCKOUT_DURATION_MS = 15 * 60 * 1000;

const uploadAttempts = new Map<string, { count: number; windowStart: number }>();
const MAX_PUBLIC_UPLOADS_PER_WINDOW = 10;
const UPLOAD_WINDOW_MS = 10 * 60 * 1000;

function checkRateLimit(store: Map<string, { count: number; windowStart: number }>, ip: string, max: number, windowMs: number): boolean {
  const now = Date.now();
  const entry = store.get(ip);
  if (!entry || now - entry.windowStart > windowMs) {
    store.set(ip, { count: 1, windowStart: now });
    return true;
  }
  if (entry.count >= max) return false;
  entry.count += 1;
  return true;
}

const tokenIssuanceAttempts = new Map<string, { count: number; windowStart: number }>();
const MAX_TOKEN_REQUESTS_PER_WINDOW = 10;

const uploadTokens = new Map<string, number>();
const UPLOAD_TOKEN_TTL_MS = 15 * 60 * 1000;
setInterval(() => {
  const now = Date.now();
  for (const [token, expiry] of Array.from(uploadTokens.entries())) {
    if (now > expiry) uploadTokens.delete(token);
  }
}, 5 * 60 * 1000).unref();

const SAFE_IMAGE_MIME: Record<string, string> = {
  "image/jpeg": "image/jpeg",
  "image/png": "image/png",
  "image/gif": "image/gif",
  "image/webp": "image/webp",
};

function detectImageMimeType(buf: Buffer): string | null {
  if (buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg";
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return "image/png";
  if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x38) return "image/gif";
  if (
    buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46 &&
    buf[8] === 0x57 && buf[9] === 0x45 && buf[10] === 0x42 && buf[11] === 0x50
  ) return "image/webp";
  return null;
}

function getLoginState(ip: string) {
  if (!loginAttempts.has(ip)) {
    loginAttempts.set(ip, { count: 0, lockedUntil: null });
  }
  return loginAttempts.get(ip)!;
}

function sanitizeCsvCell(value: any): string {
  const s = value == null ? "" : String(value);
  if (s.length > 0 && /^[=+\-@\t\r]/.test(s)) {
    return "\t" + s;
  }
  return s;
}

/**
 * The live category list. The `categories` table is the source of truth; the
 * build-time list is only a fallback for a database hiccup, so a category an
 * admin added still exists even if the table cannot be read.
 */
async function loadCategories(version?: SiteVersion): Promise<AwardCategoryOption[]> {
  const edition = version ?? (await getSiteVersion());
  try {
    const rows = await storage.listCategories(edition);
    if (rows.length > 0) return rows.map(({ id, name, group }) => ({ id, name, group }));
  } catch (err) {
    console.error("[categories] Falling back to the built-in list:", err);
  }
  const seed = edition === "B" ? CATEGORIES_B : CATEGORIES;
  return seed.map(({ id, name, group }) => ({ id, name, group }));
}

/** Category ids that belong to the given (or currently active) edition. */
async function activeCategoryIds(version?: SiteVersion): Promise<Set<string>> {
  return new Set((await loadCategories(version)).map((c) => c.id));
}

async function categoryExists(categoryId: string, version?: SiteVersion): Promise<boolean> {
  const list = await loadCategories(version);
  return list.some((c) => c.id === categoryId);
}

/** "Best Gospel Song 2026" → "best-gospel-song-2026". */
function categorySlug(name: string): string {
  return name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/g, "");
}

function suggestAlternatives(
  currentCategoryId: string,
  capacity: Record<string, number>,
  categoryList: AwardCategoryOption[],
): { id: string; name: string; remaining: number }[] {
  const current = categoryList.find((c) => c.id === currentCategoryId);
  if (!current) return [];
  const available = categoryList
    .filter((c) => c.id !== currentCategoryId && (capacity[c.id] || 0) < CATEGORY_CAP)
    .map((c) => ({ id: c.id, name: c.name, group: c.group, remaining: CATEGORY_CAP - (capacity[c.id] || 0) }));
  const sameGroup = available.filter((c) => c.group === current.group).sort((a, b) => b.remaining - a.remaining);
  const otherGroup = available.filter((c) => c.group !== current.group).sort((a, b) => b.remaining - a.remaining);
  return [...sameGroup, ...otherGroup].slice(0, 3).map(({ id, name, remaining }) => ({ id, name, remaining }));
}

const isProduction = process.env.NODE_ENV === "production";

const imageFileFilter = (_req: any, file: Express.Multer.File, cb: multer.FileFilterCallback) => {
  const allowed = [".jpg", ".jpeg", ".png", ".webp", ".gif"];
  const ext = path.extname(file.originalname).toLowerCase();
  cb(null, allowed.includes(ext));
};

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: imageFileFilter,
});

const uploadPublic = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 2 * 1024 * 1024 },
  fileFilter: imageFileFilter,
});

const MAX_UPLOAD_TABLE_ROWS = 500;
const ORPHAN_TTL_MS = 2 * 60 * 60 * 1000;
// Cleanup used to run every 30 minutes. It is a DELETE over three tables and it
// has nothing to do most of the time, so it now shares the hourly maintenance
// sweep and only actually runs every six hours.
const ORPHAN_CLEANUP_EVERY_MS = 6 * 60 * 60 * 1000;

declare module "express-session" {
  interface SessionData {
    isAdmin: boolean;
    csrfToken?: string;
  }
}

function requireAdmin(req: Request, res: Response, next: NextFunction) {
  if (!req.session.isAdmin) {
    return res.status(401).json({ message: "Unauthorized" });
  }
  next();
}

/** Constant-time string compare, so neither length nor content leaks. */
function timingSafeEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) {
    crypto.timingSafeEqual(bufA, bufA);
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

function requestIp(req: Request): string {
  return req.ip || req.socket.remoteAddress || "unknown";
}

/**
 * Writes an admin action to the audit log. Fire-and-forget: an audit write must
 * never fail the action it is describing, but failures are logged loudly.
 */
function audit(
  req: Request,
  action: string,
  entity: string,
  entityId: string | number | null,
  summary: string,
) {
  storage
    .logAdminAction({ action, entity, entityId, summary, ip: requestIp(req) })
    .catch((err) => console.error("[AUDIT] Failed to write audit entry:", err));
}

export async function registerRoutes(
  httpServer: Server,
  app: Express
): Promise<Server> {

  if (isProduction) {
    app.set("trust proxy", 1);
  }

  app.get("/sitemap.xml", async (_req, res) => {
    try {
      const today = new Date().toISOString().slice(0, 10);
      const base = "https://hopeawards.co.ke";
      const urls: string[] = [];
      const push = (loc: string, priority: string, changefreq: string) => {
        urls.push(
          `<url><loc>${loc}</loc><lastmod>${today}</lastmod><changefreq>${changefreq}</changefreq><priority>${priority}</priority></url>`
        );
      };
      push(`${base}/`, "1.0", "daily");
      push(`${base}/nominate`, "0.9", "weekly");
      push(`${base}/discover`, "0.8", "daily");
      push(`${base}/about`, "0.7", "monthly");
      push(`${base}/terms`, "0.5", "monthly");
      push(`${base}/privacy`, "0.5", "monthly");
      const edition = await getSiteVersion();
      for (const c of await loadCategories(edition)) {
        push(`${base}/category/${c.id}`, "0.8", "daily");
      }
      try {
        const catIds = await activeCategoryIds(edition);
        const artists = (await storage.getArtists()).filter((a) => catIds.has(a.category));
        for (const a of artists) {
          push(`${base}/artist/${a.id}`, "0.6", "daily");
        }
      } catch (e) {
        console.error("sitemap: failed to load artists", e);
      }
      const xml =
        `<?xml version="1.0" encoding="UTF-8"?>\n` +
        `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n` +
        urls.join("\n") +
        `\n</urlset>\n`;
      res
        .status(200)
        .set({
          "Content-Type": "application/xml; charset=utf-8",
          "Cache-Control": EDITION_CACHE_CONTROL,
        })
        .send(xml);
    } catch (err) {
      res.status(500).send("Sitemap unavailable");
    }
  });

  const sessionSecret = process.env.SESSION_SECRET;
  if (!sessionSecret) {
    console.error("WARNING: SESSION_SECRET not set. Sessions will not persist across restarts.");
  }

  const SessionStore = MemoryStore(session);

  app.use(
    session({
      store: new SessionStore({
        checkPeriod: 86400000,
      }),
      secret: sessionSecret || crypto.randomBytes(32).toString("hex"),
      resave: false,
      saveUninitialized: false,
      cookie: {
        secure: isProduction,
        httpOnly: true,
        sameSite: "lax",
        maxAge: 24 * 60 * 60 * 1000,
      },
    })
  );

  // USSD (*246*2345#) is a second front door to the same money rail: fans on
  // feature phones charge through the same gateway and the same KCB account.
  // Registered before the CSRF guard because MobileSasa authenticates with an
  // HMAC signature, not a cookie — and it never touches the MegaPay handlers
  // below, which stay frozen.
  registerUssdRoutes(app, storage);

  // CSRF: deny-by-default for every non-safe /api request. Only the public
  // forms and the server-to-server MegaPay / USSD callbacks are exempt (see ./csrf).
  app.use(requireCsrf);

  app.post("/api/admin/login", (req, res) => {
    const ip = requestIp(req);
    const state = getLoginState(ip);
    const now = Date.now();

    if (state.lockedUntil !== null && now < state.lockedUntil) {
      const retryAfterSec = Math.ceil((state.lockedUntil - now) / 1000);
      res.setHeader("Retry-After", String(retryAfterSec));
      return res.status(429).json({ message: "Too many failed attempts. Try again later." });
    }

    if (state.lockedUntil !== null && now >= state.lockedUntil) {
      state.count = 0;
      state.lockedUntil = null;
    }

    const { password, code } = (req.body ?? {}) as { password?: unknown; code?: unknown };
    const adminPassword = process.env.ADMIN_PASSWORD;

    if (!adminPassword) {
      return res.status(500).json({ message: "Admin password not configured" });
    }

    const totpSecret = twoFactorEnabled() ? String(process.env.ADMIN_TOTP_SECRET) : null;

    const fail = (message: string, status = 401) => {
      state.count += 1;
      if (state.count >= MAX_LOGIN_ATTEMPTS) {
        state.lockedUntil = now + LOCKOUT_DURATION_MS;
        recordAlert("critical", "admin.login_lockout", "Admin login locked out after repeated failed attempts", {
          ip,
          attempts: state.count,
          lockoutMinutes: LOCKOUT_DURATION_MS / 60000,
        });
      }
      const remaining = MAX_LOGIN_ATTEMPTS - state.count;
      if (remaining <= 0) {
        res.setHeader("Retry-After", String(Math.ceil(LOCKOUT_DURATION_MS / 1000)));
        return res.status(429).json({ message: "Too many failed attempts. Try again later." });
      }
      return res.status(status).json({
        message,
        attemptsRemaining: remaining,
        twoFactorRequired: !!totpSecret,
      });
    };

    const passwordOk = typeof password === "string" && timingSafeEquals(password, adminPassword);
    if (!passwordOk) {
      return fail("Wrong password");
    }

    if (totpSecret) {
      if (typeof code !== "string" || code.replace(/\s/g, "") === "") {
        // Not a credential failure: the admin simply hasn't entered a code yet.
        return res.status(401).json({
          message: "Enter the 6-digit code from your authenticator app.",
          twoFactorRequired: true,
        });
      }
      if (!verifyTotp(totpSecret, code)) {
        recordAlertThrottled("warning", "admin.totp_failed", "Admin login rejected: wrong two-factor code", { ip });
        return fail("Wrong authentication code.");
      }
    }

    state.count = 0;
    state.lockedUntil = null;
    // Regenerate the session on login (session-fixation defence) and hand the
    // caller the fresh CSRF token that goes with the new session id.
    return req.session.regenerate((err) => {
      if (err) {
        console.error("[ADMIN] Session regenerate failed:", err);
        return res.status(500).json({ message: "Could not start a secure session. Try again." });
      }
      req.session.isAdmin = true;
      const csrfToken = issueCsrfToken(req);
      audit(req, "login", "admin", null, totpSecret ? "Admin signed in with password + 2FA" : "Admin signed in with password");
      res.json({ success: true, csrfToken, twoFactorRequired: !!totpSecret });
    });
  });

  app.post("/api/admin/logout", (req, res) => {
    req.session.destroy(() => {
      res.json({ success: true });
    });
  });

  app.get("/api/admin/check", (req, res) => {
    res.json({
      isAdmin: !!req.session.isAdmin,
      twoFactorRequired: twoFactorEnabled(),
      csrfToken: issueCsrfToken(req),
    });
  });

  const noCache = (_req: Request, res: Response, next: NextFunction) => {
    res.set("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate");
    res.set("Pragma", "no-cache");
    res.set("Expires", "0");
    next();
  };

  // ── Public site edition (Version A / Version B) ───────────────────────────
  // Every public page reads this to decide which edition it is showing. The
  // switch itself is admin-only, CSRF-protected and audited.
  app.get("/api/site-mode", noCache, async (_req, res) => {
    res.json({ version: await getSiteVersion() });
  });

  app.post("/api/admin/site-version", requireAdmin, async (req, res) => {
    const requested = req.body?.version;
    if (requested !== "A" && requested !== "B") {
      return res.status(400).json({ message: "version must be \"A\" or \"B\"" });
    }
    try {
      const version = await setSiteVersion(requested);
      audit(
        req,
        version === "B" ? "site_version_b" : "site_version_a",
        "site_settings",
        1,
        version === "B"
          ? "Switched the public site to Version B (non-gospel music awards)"
          : "Switched the public site back to Version A (current edition)",
      );
      return res.json({ version });
    } catch (err) {
      console.error("[SITE VERSION] Could not save the edition:", err);
      return res.status(500).json({ message: "Could not switch the site edition. Try again." });
    }
  });

  app.get(api.artists.list.path, async (req, res) => {
    const category = req.query.category as string | undefined;
    const isAdmin = !!(req.session as any)?.isAdmin;
    const edition = await getSiteVersion();
    const cacheKey = `artists:${edition}:${category ?? "all"}`;

    if (!isAdmin) {
      const cached = apiCache.get<any[]>(cacheKey);
      if (cached) {
        res.set("Cache-Control", EDITION_CACHE_CONTROL);
        return res.json(cached);
      }
    }

    const catIds = await activeCategoryIds(edition);
    let results;
    if (category) {
      results = (await storage.getArtistsByCategory(category)).filter((a) => catIds.has(a.category));
    } else {
      results = (await storage.getArtists()).filter((a) => catIds.has(a.category));
    }
    const sorted = results.sort((a, b) => a.displayOrder - b.displayOrder);

    if (isAdmin) return res.json(sorted);

    const publicView = sorted.map(({ totalVotes: _v, posterReady: _pr, ...rest }) => rest);
    apiCache.set(cacheKey, publicView, TTL_API);
    res.set("Cache-Control", EDITION_CACHE_CONTROL);
    res.json(publicView);
  });

  app.post("/api/admin/shuffle-nominees", requireAdmin, async (req, res) => {
    await storage.shuffleNominees();
    apiCache.clear();
    audit(req, "shuffle", "artists", null, "Randomised nominee display order within every category");
    res.json({ message: "Nominees shuffled. Order randomised within each category." });
  });

  app.get("/api/admin/alerts", requireAdmin, noCache, (_req, res) => {
    res.json(getRecentAlerts(100));
  });

  app.get("/api/admin/audit", requireAdmin, noCache, async (req, res) => {
    const limit = Number(req.query.limit ?? 100);
    res.json(await storage.getAdminAuditLog(limit));
  });

  /**
   * Enrolment helper: hands an authenticated admin a fresh TOTP secret to scan.
   * Once ADMIN_TOTP_SECRET is set on the host, the secret is never returned again.
   */
  app.get("/api/admin/2fa", requireAdmin, noCache, (_req, res) => {
    if (twoFactorEnabled()) {
      return res.json({ enabled: true });
    }
    // Stable per process — see enrollmentSecret().
    const secret = enrollmentSecret();
    res.json({ enabled: false, secret, uri: otpauthUri(secret) });
  });

  app.get("/api/stats/total-votes", async (_req, res) => {
    // Public aggregate over the whole ledger. Cached in-process so a burst of
    // visitors (and the live-tally rail) cannot re-run the SUM per request.
    const cached = apiCache.get<{ total: number }>("stats:total-votes");
    if (cached) {
      res.set("Cache-Control", EDITION_CACHE_CONTROL);
      return res.json(cached);
    }
    const edition = await getSiteVersion();
    const payload = { total: await storage.getTotalVotesCast(edition) };
    apiCache.set("stats:total-votes", payload, TTL_API);
    res.set("Cache-Control", EDITION_CACHE_CONTROL);
    res.json(payload);
  });

  /**
   * Hall of Fame winners, sealed until the reveal moment.
   *
   * The reveal time is checked before storage, so before the reveal the route
   * answers "not yet" without touching Postgres. After it, the winner of each
   * category is the nominee with the highest ranking tally — and that tally is
   * never sent. The public may see who won, never by how many votes. Admins
   * keep their counts in the admin panel, which reads the unfiltered rows.
   */
  app.get("/api/hall-of-fame", async (_req, res) => {
    const edition = await getSiteVersion();
    if (edition === "B" || Date.now() < HALL_OF_FAME_REVEAL) {
      res.set("Cache-Control", "no-store");
      return res.json({ revealed: false, revealAt: HALL_OF_FAME_REVEAL });
    }

    const cached = apiCache.get<any>("hall-of-fame");
    if (cached) {
      res.set("Cache-Control", EDITION_CACHE_CONTROL);
      return res.json(cached);
    }

    const catIds = await activeCategoryIds(edition);
    const best = new Map<string, ArtistResponse>();
    for (const artist of (await storage.getArtists()).filter((a) => catIds.has(a.category))) {
      if (artist.totalVotes <= 0) continue;
      const current = best.get(artist.category);
      if (!current || artist.totalVotes > current.totalVotes) best.set(artist.category, artist);
    }
    const winners = Array.from(best.values()).map(
      ({ totalVotes: _v, posterReady: _pr, ...rest }) => rest,
    );
    const payload = { revealed: true, revealAt: HALL_OF_FAME_REVEAL, winners };
    apiCache.set("hall-of-fame", payload, TTL_API);
    res.set("Cache-Control", EDITION_CACHE_CONTROL);
    res.json(payload);
  });

  app.get("/api/admin/stats", requireAdmin, async (_req, res) => {
    const revenue = await storage.getTotalRevenue(await getSiteVersion());
    res.json(revenue);
  });

  // The manual-vote switch is a separate, persisted admin control. The add
  // route below reads the same row, so hiding the controls in the panel is not
  // the only protection: a stale tab or hand-made request is refused too.
  app.get("/api/admin/manual-votes", requireAdmin, noCache, async (_req, res) => {
    res.json(await getManualVoteSettings());
  });

  app.post("/api/admin/manual-votes/toggle", requireAdmin, async (req, res) => {
    if (typeof req.body?.enabled !== "boolean") {
      return res.status(400).json({ message: "enabled must be true or false" });
    }
    try {
      const state = await setManualVoteSettings(req.body.enabled);
      audit(
        req,
        req.body.enabled ? "manual_votes_enable" : "manual_votes_disable",
        "manual_votes",
        null,
        req.body.enabled ? "Enabled manual vote additions" : "Disabled manual vote additions",
      );
      return res.json(state);
    } catch (err) {
      console.error("[MANUAL VOTES] Could not save the switch:", err);
      return res.status(500).json({ message: "Could not save the manual-vote switch. Try again." });
    }
  });

  app.patch("/api/artists/:id/bio", requireAdmin, async (req, res) => {
    const id = parseInt(String(req.params.id), 10);
    const bio = typeof req.body.bio === "string" ? req.body.bio : "";
    if (isNaN(id)) return res.status(400).json({ message: "Invalid artist id" });
    const updated = await storage.updateArtistBio(id, bio);
    apiCache.del(`artist:${id}`);
    audit(req, "update_bio", "artist", id, `Set bio for ${updated.name} (${bio.length} characters)`);
    res.json(updated);
  });

  app.patch("/api/artists/:id/votes", requireAdmin, async (req, res) => {
    const id = Number(req.params.id);
    const add = Number(req.body?.add);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ message: "Invalid artist id" });
    }
    if (!Number.isInteger(add) || add <= 0) {
      return res.status(400).json({ message: "add must be a positive whole number — you can only add votes, not deduct." });
    }
    if (add > MAX_MANUAL_VOTES_PER_ADDITION) {
      return res.status(400).json({
        message: `Add at most ${MAX_MANUAL_VOTES_PER_ADDITION.toLocaleString()} votes at a time.`,
      });
    }

    // Checked on every addition, not just when the panel renders. Turning the
    // switch off must also stop a tab that still has the controls open.
    const manualVotes = await getManualVoteSettings();
    if (!manualVotes.enabled) {
      return res.status(409).json({
        message: "Manual vote adjustments are turned off. Turn them on in Admin → Votes first.",
      });
    }

    try {
      // Ranking only: this moves the nominee's position, while the public
      // paid-vote total is read from the `votes` ledger and stays untouched.
      const artist = await storage.addVotesToArtist(id, add);
      apiCache.clear();
      audit(
        req,
        "add_votes",
        "artist",
        id,
        `Manually added ${add} vote(s) to ${artist.name} for ranking; paid site total unchanged`,
      );
      recordAlertThrottled(
        "warning",
        "admin.manual_votes",
        "Votes were added to a nominee's ranking by hand",
        { artistId: id, artist: artist.name, votes: add, ip: requestIp(req) },
        60_000,
      );
      return res.json({ ...artist, adjustmentLogged: add, adjustmentCounted: "ranking" });
    } catch (err) {
      const message = err instanceof Error ? err.message : "Could not add the votes.";
      if (message === "Artist not found") {
        return res.status(404).json({ message });
      }
      console.error("[MANUAL VOTES] Could not add votes:", err);
      return res.status(500).json({ message: "Could not add the votes. Try again." });
    }
  });

  app.patch("/api/admin/artists/:id", requireAdmin, async (req, res) => {
    const id = parseInt(String(req.params.id), 10);
    if (isNaN(id)) return res.status(400).json({ message: "Invalid artist id" });
    const name = typeof req.body.name === "string" ? req.body.name.trim() : "";
    const imageUrl = typeof req.body.imageUrl === "string" ? req.body.imageUrl.trim() : "";
    const posterReady = typeof req.body.posterReady === "boolean" ? req.body.posterReady : undefined;
    if (!name) return res.status(400).json({ message: "Name is required" });
    if (!imageUrl) return res.status(400).json({ message: "Image URL is required" });
    try {
      const updated = await storage.updateArtist(id, { name, imageUrl, posterReady });
      apiCache.clear();
      audit(req, "update", "artist", id, `Updated nominee details for ${updated.name}`);
      return res.json(updated);
    } catch (err: any) {
      return res.status(404).json({ message: err.message || "Artist not found" });
    }
  });

  // Quick toggle in DELETE → MANAGE NOMINEES. This is the flag the Social tab's
  // poster-only filter reads; it never changes the nominee's photo or votes.
  app.patch("/api/admin/artists/:id/poster-ready", requireAdmin, async (req, res) => {
    const id = parseInt(String(req.params.id), 10);
    if (isNaN(id)) return res.status(400).json({ message: "Invalid artist id" });
    if (typeof req.body?.posterReady !== "boolean") {
      return res.status(400).json({ message: "posterReady must be true or false" });
    }
    try {
      const updated = await storage.setArtistPosterReady(id, req.body.posterReady);
      apiCache.clear();
      audit(
        req,
        "update_poster_ready",
        "artist",
        id,
        `${req.body.posterReady ? "Marked" : "Unmarked"} ${updated.name} as having an official poster`,
      );
      return res.json(updated);
    } catch (err: any) {
      return res.status(404).json({ message: err.message || "Artist not found" });
    }
  });

  app.get("/api/artists/search", requireAdmin, async (req, res) => {
    const q = (req.query.q as string || "").toLowerCase();
    const category = req.query.category as string | undefined;
    const catIds = await activeCategoryIds(await getSiteVersion());
    let results;
    if (category) {
      results = (await storage.getArtistsByCategory(category)).filter((a) => catIds.has(a.category));
    } else {
      results = (await storage.getArtists()).filter((a) => catIds.has(a.category));
    }
    if (q) {
      results = results.filter(a =>
        a.name.toLowerCase().includes(q) ||
        a.genre.toLowerCase().includes(q)
      );
    }
    res.json(results);
  });

  const NEW_NOMINEE_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

  /** Public nominee search: query text, award group, region/language tag, recency. */
  app.get("/api/discover", async (req, res) => {
    const q = String(req.query.q ?? "").trim().toLowerCase().slice(0, 60);
    const tag = String(req.query.tag ?? "").trim();
    const group = String(req.query.group ?? "").trim();
    const sort = req.query.sort === "newest" ? "newest" : q ? "name" : "curated";
    const limitRaw = Number(req.query.limit ?? 60);
    const limit = Number.isFinite(limitRaw) ? Math.min(Math.max(Math.trunc(limitRaw), 1), 120) : 60;

    if (tag && !DISCOVERY_TAGS.some((t) => t.id === tag)) {
      return res.status(400).json({ message: "Unknown filter" });
    }
    const edition = await getSiteVersion();
    const categoryList = await loadCategories(edition);
    const groupNames = new Set<string>(categoryList.map((c) => c.group as string));
    if (group && !groupNames.has(group)) {
      return res.status(400).json({ message: "Unknown award group" });
    }
    const editionCatIds = new Set(categoryList.map((c) => c.id));

    const poolKey = `artists:public:${edition}`;
    let pool = apiCache.get<ArtistResponse[]>(poolKey);
    if (!pool) {
      const all = await storage.getArtists();
      pool = all
        .filter((a) => editionCatIds.has(a.category))
        .map(({ totalVotes: _v, posterReady: _pr, ...rest }) => rest as ArtistResponse);
      apiCache.set(poolKey, pool, TTL_API);
    }

    const categoryById = new Map<string, AwardCategoryOption>(categoryList.map((c) => [c.id, c] as const));
    const allowedCategories = tag
      ? new Set<string>(categoriesWithTag(tag as DiscoveryTagId).filter((id) => editionCatIds.has(id)))
      : null;
    const now = Date.now();

    const matched = pool
      .map((artist) => ({
        ...artist,
        categoryName: categoryById.get(artist.category)?.name ?? artist.category,
        group: categoryById.get(artist.category)?.group ?? "",
        isNew: artist.createdAt ? now - new Date(artist.createdAt).getTime() < NEW_NOMINEE_WINDOW_MS : false,
      }))
      .filter((artist) => {
        if (allowedCategories && !allowedCategories.has(artist.category)) return false;
        if (group && artist.group !== group) return false;
        if (!q) return true;
        return (
          artist.name.toLowerCase().includes(q) ||
          (artist.genre ?? "").toLowerCase().includes(q) ||
          artist.categoryName.toLowerCase().includes(q)
        );
      });

    const byNewest = (a: { createdAt: any }, b: { createdAt: any }) =>
      new Date(b.createdAt ?? 0).getTime() - new Date(a.createdAt ?? 0).getTime();

    const results = [...matched];
    if (sort === "newest") results.sort(byNewest);
    else if (sort === "name") results.sort((a, b) => a.name.localeCompare(b.name));
    else
      results.sort(
        (a, b) => a.displayOrder - b.displayOrder || a.name.localeCompare(b.name),
      );

    res.set("Cache-Control", EDITION_CACHE_CONTROL);
    res.json({
      total: matched.length,
      results: results.slice(0, limit),
      newest: [...matched].sort(byNewest).slice(0, 8),
      newThisWeekCount: matched.filter((a) => a.isNew).length,
    });
  });

  app.get(api.artists.get.path, async (req, res) => {
    const id = Number(req.params.id);
    const isAdmin = !!(req.session as any)?.isAdmin;
    const cacheKey = `artist:${id}`;

    if (!isAdmin) {
      const cached = apiCache.get<any>(cacheKey);
      if (cached) {
        res.set("Cache-Control", EDITION_CACHE_CONTROL);
        return res.json(cached);
      }
    }

    const artist = await storage.getArtist(id);
    if (!artist) return res.status(404).json({ message: "Artist not found" });

    if (!isAdmin) {
      const catIds = await activeCategoryIds(await getSiteVersion());
      if (!catIds.has(artist.category)) return res.status(404).json({ message: "Artist not found" });
    }

    if (isAdmin) return res.json(artist);

    const { totalVotes: _v, posterReady: _pr, ...rest } = artist;
    apiCache.set(cacheKey, rest, TTL_API);
    res.set("Cache-Control", EDITION_CACHE_CONTROL);
    res.json(rest);
  });

  app.post(api.artists.create.path, requireAdmin, async (req, res) => {
    try {
      const input = api.artists.create.input.parse(req.body);
      if (!(await categoryExists(input.category))) {
        return res.status(400).json({ message: "Invalid category", field: "category" });
      }
      const approvedCount = await storage.countApprovedByCategory(input.category);
      if (approvedCount >= CATEGORY_CAP) {
        return res.status(409).json({
          message: `This category is already full (${CATEGORY_CAP}/${CATEGORY_CAP} nominees). Remove someone first or move this nominee to the waitlist.`,
          categoryFull: true,
        });
      }
      const artist = await storage.createArtist(input);
      apiCache.clear();
      audit(req, "create", "artist", artist.id, `Added ${artist.name} to ${input.category}`);
      res.status(201).json(artist);
    } catch (err) {
      if (err instanceof z.ZodError) {
        return res.status(400).json({
          message: err.errors[0].message,
          field: err.errors[0].path.join('.'),
        });
      }
      throw err;
    }
  });

  // ── Award categories ────────────────────────────────────────────────────
  // The public list the whole site renders, including any category an admin
  // added. Cached briefly so a burst of visitors does not hit the table.
  app.get("/api/categories", async (_req, res) => {
    const edition = await getSiteVersion();
    const cacheKey = `categories:${edition}`;
    const cached = apiCache.get<AwardCategoryOption[]>(cacheKey);
    if (cached) {
      res.set("Cache-Control", EDITION_CACHE_CONTROL);
      return res.json(cached);
    }
    const result = await loadCategories(edition);
    apiCache.set(cacheKey, result, TTL_API);
    res.set("Cache-Control", EDITION_CACHE_CONTROL);
    res.json(result);
  });

  app.post("/api/admin/categories", requireAdmin, async (req, res) => {
    const body = (req.body ?? {}) as { name?: unknown; group?: unknown };
    const edition = await getSiteVersion();
    const rawName = typeof body.name === "string" ? body.name.trim().replace(/\s+/g, " ") : "";
    // Version B names always end with "of the Year 2026".
    const name = edition === "B" ? versionBCategoryName(rawName) : rawName;
    const group =
      typeof body.group === "string" && body.group.trim() ? body.group.trim().replace(/\s+/g, " ") : "";

    if (name.length < 3 || name.length > 120) {
      return res.status(400).json({
        message: "Give the category a name between 3 and 120 characters.",
        field: "name",
      });
    }
    if (group.length < 2 || group.length > 60) {
      return res.status(400).json({
        message: "Give the award group a name between 2 and 60 characters.",
        field: "group",
      });
    }

    const id = categorySlug(name);
    if (id.length < 3) {
      return res.status(400).json({
        message: "That name needs at least one letter or number.",
        field: "name",
      });
    }

    const activeCats = await loadCategories(edition).catch(() => [] as AwardCategoryOption[]);
    const duplicateName = activeCats.find((c) => c.name.trim().toLowerCase() === name.toLowerCase());
    if (duplicateName) {
      return res.status(409).json({
        message: `"${duplicateName.name}" already exists in this edition. Pick a different name.`,
        field: "name",
      });
    }

    // Category ids are unique across both editions. If the slug is already used
    // by the other edition, keep the public URL working by suffixing this one.
    let uniqueId = id;
    let existing = await storage.getCategory(uniqueId).catch(() => undefined);
    if (existing) {
      const suffix = edition.toLowerCase();
      uniqueId = `${id}-${suffix}`;
      let counter = 2;
      while (await storage.getCategory(uniqueId).catch(() => undefined)) {
        uniqueId = `${id}-${suffix}${counter}`;
        counter += 1;
      }
    }

    try {
      const created = await storage.createCategory({ id: uniqueId, name, group, version: edition });
      apiCache.clear();
      audit(req, "create", "category", created.id, `Added award category ${created.name} (${created.group}) to Version ${edition}`);
      res.status(201).json(created);
    } catch (err: any) {
      // 23505 = unique violation: two admins saved the same name at once.
      if (err?.code === "23505") {
        return res.status(409).json({ message: "That category already exists.", field: "name" });
      }
      throw err;
    }
  });

  app.delete("/api/admin/categories/:id", requireAdmin, async (req, res) => {
    const id = String(req.params.id);
    const category = await storage.getCategory(id).catch(() => undefined);
    if (!category) {
      return res.status(404).json({ message: "Category not found" });
    }
    if (category.version !== (await getSiteVersion())) {
      return res.status(409).json({ message: "This category belongs to the other edition. Switch to that version to delete it." });
    }

    const counts = await storage.countNomineesInCategory(id);
    if (counts.artists > 0 || counts.requests > 0) {
      const parts: string[] = [];
      if (counts.artists > 0) parts.push(`${counts.artists} live nominee${counts.artists === 1 ? "" : "s"}`);
      if (counts.requests > 0) parts.push(`${counts.requests} nomination${counts.requests === 1 ? "" : "s"}`);
      return res.status(409).json({
        message: `“${category.name}” still holds ${parts.join(" and ")}. Move them to another category first.`,
      });
    }

    await storage.deleteCategory(id);
    apiCache.clear();
    audit(req, "delete", "category", id, `Deleted award category ${category.name}`);
    res.json({ success: true });
  });

  app.get("/api/categories/capacity", async (_req, res) => {
    const edition = await getSiteVersion();
    const cacheKey = `capacity:${edition}`;
    const cached = apiCache.get<any>(cacheKey);
    if (cached) {
      res.set("Cache-Control", EDITION_CACHE_CONTROL);
      return res.json(cached);
    }
    const counts = await storage.countAllApprovedByCategory();
    const result = (await loadCategories(edition)).map((c) => ({
      id: c.id,
      name: c.name,
      group: c.group,
      approved: counts[c.id] || 0,
      cap: CATEGORY_CAP,
      isFull: (counts[c.id] || 0) >= CATEGORY_CAP,
    }));
    apiCache.set(cacheKey, result, TTL_API);
    res.set("Cache-Control", EDITION_CACHE_CONTROL);
    res.json(result);
  });

  app.delete("/api/artists/:id", requireAdmin, async (req, res) => {
    const id = Number(req.params.id);
    const artist = await storage.getArtist(id);
    await storage.deleteArtist(id);
    apiCache.clear();
    audit(req, "delete", "artist", id, `Removed ${artist?.name ?? `artist #${id}`} from the competition`);
    res.json({ success: true });
  });

  const handleImageUpload = async (req: Request, res: Response) => {
    if (!req.file) {
      return res.status(400).json({ message: "No file uploaded" });
    }
    try {
      const fileBuffer = req.file.buffer;
      const detectedMime = detectImageMimeType(fileBuffer);
      if (!detectedMime) {
        return res.status(400).json({ message: "Uploaded file is not a valid image" });
      }
      const base64Data = fileBuffer.toString("base64");
      const ext = detectedMime.split("/")[1].replace("jpeg", "jpg");
      const filename = `${Date.now()}-${crypto.randomBytes(4).toString("hex")}.${ext}`;
      await storage.saveUploadedImage(filename, detectedMime, base64Data);
      res.json({ imageUrl: `/api/uploaded-images/${filename}` });
    } catch (err: any) {
      res.status(500).json({ message: err.message || "Upload failed" });
    }
  };

  const publicUploadRateLimit = async (req: Request, res: Response, next: NextFunction) => {
    const ip = req.ip || req.socket.remoteAddress || "unknown";
    if (!checkRateLimit(uploadAttempts, ip, MAX_PUBLIC_UPLOADS_PER_WINDOW, UPLOAD_WINDOW_MS)) {
      return res.status(429).json({ message: "Too many uploads. Please try again later." });
    }

    const token = Array.isArray(req.headers["x-upload-token"])
      ? req.headers["x-upload-token"][0]
      : req.headers["x-upload-token"];
    if (!token) {
      return res.status(403).json({ message: "Upload token required" });
    }
    const expiry = uploadTokens.get(token);
    if (!expiry || Date.now() > expiry) {
      uploadTokens.delete(token);
      return res.status(403).json({ message: "Invalid or expired upload token" });
    }
    uploadTokens.delete(token);

    try {
      const total = await storage.countUploadedImages();
      if (total >= MAX_UPLOAD_TABLE_ROWS) {
        return res.status(503).json({ message: "Upload service temporarily unavailable. Please try again later." });
      }
    } catch {
    }
    next();
  };

  const runOrphanCleanup = async () => {
    try {
      const deleted = await storage.deleteOrphanedUploads(ORPHAN_TTL_MS);
      if (deleted > 0) {
        console.log(`[upload-cleanup] Removed ${deleted} orphaned upload(s)`);
      }
    } catch (err) {
      console.error("[upload-cleanup] Cleanup error:", err);
    }

    // Retention: vote orders that were started and never paid for hold the fan's
    // phone number, so they are purged once they can no longer be reconciled.
    // The window is shared with the Privacy Policy (shared/site.ts).
    try {
      const purged = await storage.purgeAbandonedPendingPayments(
        PENDING_PAYMENT_RETENTION_DAYS * 24 * 60 * 60 * 1000,
      );
      if (purged > 0) {
        console.log(
          `[retention] Purged ${purged} abandoned pending payment record(s) older than ${PENDING_PAYMENT_RETENTION_DAYS} days`,
        );
        recordAlert(
          "info",
          "payment.pending_purged",
          `Purged ${purged} abandoned pending payment record(s) past the ${PENDING_PAYMENT_RETENTION_DAYS}-day retention window`,
          { purged, retentionDays: PENDING_PAYMENT_RETENTION_DAYS },
        );
      }
    } catch (err) {
      console.error("[retention] Pending-payment purge failed:", err);
    }
  };

  // Driven by the hourly maintenance sweep (see the background section at the
  // bottom of this file): one wake-up an hour instead of one every half hour.

  app.post("/api/upload-token", (req: Request, res: Response) => {
    const ip = req.ip || req.socket.remoteAddress || "unknown";
    if (!checkRateLimit(tokenIssuanceAttempts, ip, MAX_TOKEN_REQUESTS_PER_WINDOW, UPLOAD_WINDOW_MS)) {
      return res.status(429).json({ message: "Too many requests. Please try again later." });
    }
    const token = crypto.randomBytes(32).toString("hex");
    uploadTokens.set(token, Date.now() + UPLOAD_TOKEN_TTL_MS);
    res.json({ token });
  });

  app.post("/api/upload", requireAdmin, upload.single("image"), handleImageUpload);
  app.post("/api/upload-public", publicUploadRateLimit, uploadPublic.single("image"), handleImageUpload);

  app.get("/api/uploaded-images/:filename", async (req, res) => {
    try {
      const filename = req.params.filename;
      const cacheKey = `img:${filename}`;
      const cached = imgCache.get<{ buffer: Buffer; mimeType: string }>(cacheKey);

      let buffer: Buffer;
      let safeMime: string;

      if (cached) {
        buffer = cached.buffer;
        safeMime = cached.mimeType;
      } else {
        const image = await storage.getUploadedImage(filename);
        if (!image) return res.status(404).json({ message: "Image not found" });
        buffer = Buffer.from(image.data, "base64");
        safeMime = SAFE_IMAGE_MIME[image.mimeType] ?? "application/octet-stream";
        imgCache.set(cacheKey, { buffer, mimeType: safeMime }, TTL_IMG);
      }

      res.set("Content-Type", safeMime);
      res.set("X-Content-Type-Options", "nosniff");
      res.set("Content-Disposition", "inline");
      res.set("Cache-Control", "public, max-age=31536000, immutable");
      res.send(buffer);
    } catch {
      res.status(500).json({ message: "Failed to serve image" });
    }
  });

  // ── Liveness / readiness ────────────────────────────────────────────────
  // Uptime monitors and Render's health check need a URL that tells the truth.
  // The SPA catch-all answers *every* unknown path with the app shell, so
  // without this route `/api/health` returns 200 HTML even when Postgres is
  // gone. 200 = app + database reachable, 503 = degraded. Deliberately exposes
  // no timing information about the voting window.
  //
  // The database probe is cached for a minute. A monitor hitting this route
  // every 30 seconds used to run a query every 30 seconds, which on Neon keeps
  // the compute awake for the whole month; a one-minute-old answer is still a
  // truthful "the database answered" — use /api/health/live for a pure
  // process-level check that never touches Postgres.
  const HEALTH_PROBE_TTL_MS = 60_000;
  let healthProbe: { at: number; ok: boolean; categories: number; latencyMs: number } | null = null;

  async function probeDatabase() {
    if (healthProbe && Date.now() - healthProbe.at < HEALTH_PROBE_TTL_MS) return healthProbe;
    const startedAt = Date.now();
    try {
      const rows = await storage.listCategories();
      healthProbe = { at: Date.now(), ok: true, categories: rows.length, latencyMs: Date.now() - startedAt };
    } catch (err) {
      // Never cache a failure: the next check must actually try again.
      healthProbe = null;
      throw err;
    }
    return healthProbe;
  }

  app.get("/api/health", noCache, async (_req, res) => {
    try {
      const probe = await probeDatabase();
      res.status(200).json({
        status: "ok",
        database: "ok",
        categories: probe.categories,
        dbLatencyMs: probe.latencyMs,
        uptimeSeconds: Math.round(process.uptime()),
      });
    } catch (err) {
      console.error("[health] Database check failed:", err);
      res.status(503).json({
        status: "degraded",
        database: "unreachable",
        uptimeSeconds: Math.round(process.uptime()),
      });
    }
  });

  /**
   * Process-only liveness for uptime monitors and Render's health check. It can
   * never fail because Postgres is busy or asleep, and costs the database
   * nothing. Point external monitors here, not at /api/health.
   */
  app.get("/api/health/live", noCache, (_req, res) => {
    res.status(200).json({ status: "ok", uptimeSeconds: Math.round(process.uptime()) });
  });

  app.get("/api/payment-config", (_req, res) => {
    return res.json({ provider: "megapay" });
  });

  /**
   * The one and only place a paid order turns into votes.
   *
   * Idempotent by construction: `votes.payment_reference` is unique, and
   * `storage.createVote` runs the insert and the nominee's total in one
   * transaction, so a callback, a status poll and a retry arriving at the same
   * moment credit the order exactly once. Every caller must hold proof of
   * payment before calling — this function never asks the gateway.
   */
  async function creditPendingOrder(pending: PendingPayment, source: string) {
    const vote = await storage.createVote({
      artistId: pending.artistId,
      votesAdded: pending.votesAdded,
      amountKes: pending.amountKes,
      paymentReference: pending.reference,
      gatewayRequestId: pending.gatewayRequestId ?? null,
      voterPhone: pending.voterPhone ?? null,
    });
    await storage.deletePendingPayment(pending.reference).catch(() => {});
    // The prompt has been answered, so this number may start another payment.
    if (pending.voterPhone) voteVelocity.release(pending.voterPhone);
    apiCache.clear();
    // A reversal can land minutes after the vote was credited. One early
    // re-check keeps that window short without a permanent three-minute poll.
    voteReconcileJob.wake(60_000);
    const artist = await storage.getArtist(pending.artistId);
    console.log(
      `[VOTE CREDITED] source=${source}, ref=${pending.reference}, artist=${pending.artistId}, votes=${pending.votesAdded}, amount=${pending.amountKes}KES, total=${artist?.totalVotes ?? "?"}`,
    );
    return { vote, totalVotes: artist?.totalVotes ?? 0 };
  }

  /**
   * Asks MegaPay what actually happened to an order, so a lost callback can
   * never mean "fan paid, vote never counted". `ResultCode: 0` on its own only
   * means "request accepted", so proof of payment requires a completed
   * transaction status or an M-Pesa receipt.
   *
   * Results are cached for a few seconds because the vote dialog polls.
   */
  const gatewayStatusCache = new Map<string, { at: number; value: GatewayStatus }>();
  type GatewayStatus = {
    paid: boolean;
    failed: boolean;
    amountMismatch: boolean;
    reason: string;
    amount: number | null;
  };

  async function fetchGatewayStatus(
    order: {
      reference: string;
      gatewayRequestId: string | null;
      amountKes: number;
    },
    options: { fresh?: boolean } = {},
  ): Promise<GatewayStatus | null> {
    const apiKey = process.env.MEGAPAY_API_KEY;
    const email = process.env.MEGAPAY_EMAIL || "";
    if (!apiKey || !email || !order.gatewayRequestId) return null;

    // The cache serves the vote dialog's rapid polling. A security decision — is
    // this reversal real? — must never be made from a few-seconds-old answer.
    const cached = options.fresh ? undefined : gatewayStatusCache.get(order.reference);
    if (cached && Date.now() - cached.at < 4000) return cached.value;

    try {
      const response = await fetch("https://megapay.co.ke/backend/v1/transactionstatus", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          api_key: apiKey,
          email,
          transaction_request_id: order.gatewayRequestId,
        }),
      });
      const data: any = await response.json().catch(() => ({}));

      const statusText = String(data.TransactionStatus ?? data.transaction_status ?? "").toLowerCase();
      const code = String(data.TransactionCode ?? data.transaction_code ?? "");
      const amountRaw = Number(data.TransactionAmount ?? data.transaction_amount ?? data.Amount);
      const amount = Number.isFinite(amountRaw) && amountRaw > 0 ? amountRaw : null;

      // One rule for both the callback and this lookup: only a real receipt or a
      // completed status means the money settled.
      const settlement = classifySettlement(data);
      const paid = settlement === "paid";
      const failed = settlement === "failed";

      const value: GatewayStatus = {
        paid,
        failed,
        amountMismatch: paid && amount !== null && amount !== order.amountKes,
        reason:
          paymentFailureReason(code) ??
          (/cancel/.test(statusText)
            ? "The M-Pesa request was cancelled on your phone — you have not been charged."
            : failed
              ? "The M-Pesa payment did not go through — you have not been charged."
              : String(data.ResultDesc ?? data.errorMessage ?? "")),
        amount,
      };

      // Keep the map from growing for the life of the process.
      if (gatewayStatusCache.size > 500) gatewayStatusCache.clear();
      gatewayStatusCache.set(order.reference, { at: Date.now(), value });
      return value;
    } catch (err: any) {
      console.error(`[MEGAPAY STATUS] Lookup failed for ref ${order.reference}:`, err?.message || err);
      return null;
    }
  }

  // ─── FROZEN: the live M-Pesa payment path (additive changes only) ─────────
  // This is the rail fans are paying on and the one KCB settles to. Do not
  // rename, re-order, "tidy" or reimplement anything in the three routes below:
  // new providers get their own module and their own route prefix, and they
  // must not touch this flow. `tests/megapay-lock.test.ts` fails if the route
  // surface, the collection account, the charge call sites or the CSRF
  // exemptions change, so a regression here cannot reach production quietly.
  // Settlement guards may only ever be *tightened* (always ask the gateway, and
  // never credit less money than the order) — loosening one gives away votes.

  /**
   * The account number KCB must receive on paybill 522533 for every payment.
   * Overridable by env so the account can change without a code change.
   */
  const collectionAccount = () => collectionAccountNumber(process.env.MEGAPAY_ACCOUNT_NUMBER);

  app.post("/api/megapay/initialize", async (req, res) => {
    if ((await getSiteVersion()) === "B") {
      return res.status(403).json({
        message: "Voting is starting soon. Votes will be paid for through the same M-Pesa channels once voting opens.",
      });
    }
    const now = Date.now();

    if (now < VOTING_START) {
      return res.status(403).json({ message: `Voting has not started yet. Voting opens ${VOTING_OPEN_DATE} at 12:00 AM (midnight) EAT.` });
    }
    if (now > VOTING_END) {
      return res.status(403).json({ message: "Voting has closed. Thank you for participating in Hope Awards Kenya 2026." });
    }

    const parsed = parseVoteOrder(req.body);
    if (!parsed.ok) {
      return res.status(parsed.status).json({ message: parsed.message });
    }
    const { artistId, votesAdded, phone, amountKes } = parsed.order;

    const artist = await storage.getArtist(artistId);
    if (!artist) {
      return res.status(404).json({ message: "Nominee not found" });
    }

    const voterIp = requestIp(req);
    const velocity = voteVelocity.check({ phone, ip: voterIp, artistId, votesAdded, amountKes });
    if (!velocity.allowed) {
      return res.status(velocity.status).json({ message: velocity.message });
    }

    const megapayApiKey = process.env.MEGAPAY_API_KEY;
    const megapayEmail = process.env.MEGAPAY_EMAIL || "";
    if (!megapayApiKey || !megapayEmail) {
      console.error("[MEGAPAY] Payment gateway is missing credentials (MEGAPAY_API_KEY / MEGAPAY_EMAIL)");
      recordAlertThrottled(
        "critical",
        "payment.gateway_unconfigured",
        "MegaPay credentials are missing — fans cannot pay for votes",
        { ip: voterIp },
      );
      return res.status(500).json({ message: "Payment system not configured" });
    }

    const reference = `hopeawards-${artistId}-${Date.now()}-${crypto.randomBytes(4).toString("hex")}`;

    // Persist the order *before* charging: the callback can only record a vote
    // for a pending payment it can find, so a failed insert must fail the request
    // (an unrecorded order means the fan pays and gets nothing).
    try {
      await storage.createPendingPayment(reference, artistId, votesAdded, amountKes, phone);
    } catch (err) {
      console.error("[PENDING] Failed to save pending payment:", err);
      recordAlertThrottled(
        "critical",
        "payment.pending_insert_failed",
        "Could not record a pending vote order before charging the fan",
        { reference, artistId, votesAdded },
      );
      return res.status(500).json({ message: "Could not start the payment. Please try again." });
    }

    try {
      // Reserve this number BEFORE asking the gateway. A cold instance can take
      // ~50s to answer, which makes fans tap again; without the reservation both
      // requests would send a prompt and charge them twice.
      voteVelocity.markPromptSent(phone);

      const response = await fetch("https://megapay.co.ke/backend/v1/initiatestk", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          api_key: megapayApiKey,
          email: megapayEmail,
          amount: String(amountKes),
          msisdn: phone,
          // KCB paybill 522533 posts each payment to the account number carried
          // in this field, so it must be our real collection account — never
          // our order id. The order is matched again by the gateway's
          // transaction id, which is unique per payment (see the callback).
          reference: collectionAccount(),
        }),
      });

      const data = await response.json();

      console.log(
        `[MEGAPAY-RESPONSE] ref=${reference}, account=${collectionAccount()}, votes=${votesAdded}, amount=${amountKes}KES, msisdn=${maskPhone(phone)}, response=${JSON.stringify(data)}`,
      );

      // MegaPay returns { success: true, ResultCode: "0" } on success
      if (data.success !== true && data.ResultCode !== "0") {
        console.warn(`[MEGAPAY-ERROR] ref=${reference}, ResultCode=${data.ResultCode}, message=${data.message}`);
        await storage.deletePendingPayment(reference).catch(() => {});
        voteVelocity.release(phone);
        return res.status(400).json({ message: data.message || "Failed to initiate M-Pesa payment", megapayResponse: data });
      }

      // The prompt is now on the fan's screen; the number stays reserved until
      // it is answered (see markPromptSent above).

      // Store the gateway's transaction id so this order can still be confirmed
      // directly with MegaPay if its callback never reaches us.
      const gatewayRequestId = data.transaction_request_id || data.CheckoutRequestID;
      if (gatewayRequestId) {
        await storage
          .setPendingGatewayRequestId(reference, String(gatewayRequestId))
          .catch((err) => console.error("[PENDING] Could not store gateway request id:", err));
      }

      return res.json({
        checkout_id: gatewayRequestId,
        reference,
        status: "pending",
        message: "STK Push sent to your phone. Please enter your M-Pesa PIN to complete payment.",
      });
    } catch (err: any) {
      console.error("MegaPay init error:", err);
      await storage.deletePendingPayment(reference).catch(() => {});
      voteVelocity.release(phone);
      recordAlertThrottled(
        "critical",
        "payment.gateway_error",
        "MegaPay STK initiation failed — fans cannot complete vote payments",
        { reference, error: String(err?.message ?? err) },
      );
      return res.status(500).json({ message: "Payment initialization failed" });
    }
  });

  /**
   * Admin-only live test of the M-Pesa STK push.
   *
   * Sends a real prompt to the number the admin types, so the gateway
   * credentials and the reachability of MegaPay can be proven instead of
   * inferred. It deliberately creates **no** pending payment: the callback can
   * only record a vote for a pending order it can find, so a test payment can
   * never add to a nominee's public total. Successful test payments arrive with
   * a `hopetest-` reference and are logged by the callback, not counted.
   */
  const lastStkTestAt = new Map<string, number>();
  app.post("/api/admin/test-stk", requireAdmin, async (req, res) => {
    const ip = requestIp(req);
    const now = Date.now();

    if (now - (lastStkTestAt.get(ip) ?? 0) < 20_000) {
      return res.status(429).json({ message: "Wait a few seconds before sending another test prompt." });
    }

    const phone = normalizeVotePhone((req.body ?? {}).phone);
    if (!phone) {
      return res.status(400).json({ message: "Enter a valid Safaricom M-Pesa number, e.g. 0712 345 678." });
    }

    const megapayApiKey = process.env.MEGAPAY_API_KEY;
    const megapayEmail = process.env.MEGAPAY_EMAIL || "";
    if (!megapayApiKey || !megapayEmail) {
      return res.status(500).json({
        message: "MegaPay credentials are missing on the server (MEGAPAY_API_KEY / MEGAPAY_EMAIL).",
      });
    }

    lastStkTestAt.set(ip, now);
    const reference = `hopetest-${now}-${crypto.randomBytes(3).toString("hex")}`;
    const amountKes = VOTE_PRICE_KES;

    try {
      const response = await fetch("https://megapay.co.ke/backend/v1/initiatestk", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          api_key: megapayApiKey,
          email: megapayEmail,
          amount: String(amountKes),
          msisdn: phone,
          reference,
        }),
      });

      const data: any = await response.json().catch(() => ({}));
      const accepted = data.success === true || data.ResultCode === "0";

      console.log(
        `[STK TEST] ref=${reference}, amount=${amountKes}KES, msisdn=${maskPhone(phone)}, http=${response.status}, response=${JSON.stringify(data)}`,
      );
      audit(
        req,
        "payment.stk_test",
        "payment",
        reference,
        `Sent a live ${amountKes} KES STK test to ${maskPhone(phone)} — ${accepted ? "gateway accepted" : "gateway refused"}`,
      );

      return res.json({
        ok: accepted,
        reference,
        amountKes,
        phone: maskPhone(phone),
        httpStatus: response.status,
        gateway: data,
        message: accepted
          ? "MegaPay accepted the request. Check the phone for the M-Pesa prompt."
          : data.message || data.errorMessage || "MegaPay refused the request.",
      });
    } catch (err: any) {
      console.error("[STK TEST] MegaPay request failed:", err?.message || err);
      audit(
        req,
        "payment.stk_test",
        "payment",
        reference,
        `Live ${amountKes} KES STK test to ${maskPhone(phone)} could not reach MegaPay`,
      );
      return res.status(502).json({
        ok: false,
        reference,
        amountKes,
        phone: maskPhone(phone),
        message: `Could not reach MegaPay: ${err?.message || "network error"}`,
      });
    }
  });

  /**
   * The truth about one order, for the vote dialog that is waiting on it.
   *
   * Three outcomes, and only one of them says "you voted":
   *  - `recorded` — a row exists in `votes`, so the fan's votes are on the board.
   *  - `failed`   — M-Pesa cancelled/rejected it; no money moved, no vote owed.
   *  - `pending`  — no proof either way yet (the fan may not have entered their
   *                 PIN), so the client keeps waiting instead of congratulating.
   *
   * The callback is no longer the only way a vote can land: if the callback is
   * lost (the free instance asleep, a gateway retry that never came), this route
   * asks MegaPay for the transaction result and credits the order itself. So a
   * fan cannot be charged for a vote that never counts.
   */
  // `noCache`, like the admin reads: the vote dialog re-reads this route while
  // the success screen is open, and a cached answer would freeze the tally.
  app.get("/api/megapay/status/:reference", noCache, async (req, res) => {
    const reference = String(req.params.reference);

    // References are ours (hopeawards-…) or admin tests (hopetest-…); anything
    // else cannot be in the table, and unrecognised input is not echoed back.
    if (!/^[a-z0-9-]{8,100}$/i.test(reference)) {
      return res.status(404).json({ status: "unknown", message: "Payment not found" });
    }

    try {
      const existing = await storage.getVoteByReference(reference);
      if (existing) {
        // Vote counts stay private: this route confirms the fan's own order and
        // never reports the nominee's tally.
        return res.json({
          status: "recorded",
          vote: existing,
          votesAdded: existing.votesAdded,
        });
      }

      const pending = await storage.getPendingPayment(reference);
      if (!pending) {
        return res.status(404).json({ status: "unknown", message: "Payment not found" });
      }

      const gateway = await fetchGatewayStatus({
        reference: pending.reference,
        gatewayRequestId: pending.gatewayRequestId ?? null,
        amountKes: pending.amountKes,
      });

      if (gateway?.paid) {
        if (gateway.amountMismatch) {
          recordAlertThrottled(
            "critical",
            "payment.callback_amount_mismatch",
            "MegaPay reports a completed payment for a different amount — vote not recorded",
            { reference, claimedAmount: gateway.amount, expected: pending.amountKes },
          );
          return res.json({
            status: "pending",
            message: "MegaPay is still confirming this payment. Do not pay again — we are checking it.",
          });
        }

        if (Date.now() > VOTING_END) {
          recordAlertThrottled(
            "critical",
            "payment.late_after_close",
            "Payment completed after the enforced voting close — refund needed, no vote recorded",
            { reference, votes: pending.votesAdded, amountKes: pending.amountKes },
          );
          return res.json({
            status: "closed",
            message: "Voting has closed. If you were charged, contact us and we will refund you.",
          });
        }

        const credited = await creditPendingOrder(pending, "status-reconcile");
        console.log(`[MEGAPAY RECONCILE] Callback was missing — credited ref=${reference} from the gateway status`);
        return res.json({
          status: "recorded",
          reconciled: true,
          vote: credited.vote,
          votesAdded: credited.vote.votesAdded,
        });
      }

      if (gateway?.failed) {
        // Keep the order so repeated polls keep reporting the same failure (a
        // deleted order would answer 404 on the next poll and the voter would be
        // told to keep waiting). The background sweep clears it within minutes.
        if (pending.voterPhone) voteVelocity.release(pending.voterPhone);
        return res.json({
          status: "failed",
          message: gateway.reason || "The M-Pesa payment did not go through. You have not been charged.",
        });
      }

      return res.json({
        status: "pending",
        message: "Waiting for you to approve the M-Pesa prompt on your phone.",
      });
    } catch (err: any) {
      console.error("MegaPay status check error:", err);
      return res.status(500).json({ message: "Status check failed" });
    }
  });

  /**
   * Callback bodies carry the fan's MSISDN. Mask phone-like fields before the
   * body reaches the logs or the alert buffer (which the admin panel renders),
   * keeping the field names so a payload can still be debugged.
   */
  function redactCallbackBody(body: unknown): Record<string, unknown> {
    if (!body || typeof body !== "object") return {};
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(body as Record<string, unknown>)) {
      if (/msisdn|phone/i.test(key) && (typeof value === "string" || typeof value === "number")) {
        out[key] = maskPhone(String(value));
      } else if (value && typeof value === "object") {
        out[key] = "(nested)";
      } else {
        out[key] = value;
      }
    }
    return out;
  }

  /**
   * Source authentication for the MegaPay callback. Anyone who can reach this
   * URL could otherwise claim a payment succeeded, so we require either the
   * shared secret (header `x-megapay-signature` / `?secret=`) or a request from
   * an approved IP in MEGAPAY_CALLBACK_IPS. When neither is configured we still
   * accept — so voting keeps working — but alert loudly that it is unverified.
   */
  const callbackSecret = () => process.env.MEGAPAY_CALLBACK_SECRET?.trim() || "";
  const callbackIps = () =>
    (process.env.MEGAPAY_CALLBACK_IPS || "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);

  function callbackSourceAllowed(req: Request): boolean {
    const expectedSecret = callbackSecret();
    const allowedIps = callbackIps();
    if (!expectedSecret && allowedIps.length === 0) return true;

    const ip = requestIp(req);
    const provided = String(
      req.headers["x-megapay-signature"] ?? req.headers["x-callback-token"] ?? req.query.secret ?? "",
    );
    if (expectedSecret && provided && timingSafeEquals(expectedSecret, provided)) return true;
    if (allowedIps.includes(ip)) return true;
    return false;
  }

  app.post("/api/megapay/callback", async (req, res) => {
    // MegaPay callback for STK Push payment results
    // MegaPay may send reference as 'reference', 'transaction_request_id', or nested in other fields
    const callbackIp = requestIp(req);

    if (!callbackSourceAllowed(req)) {
      recordAlertThrottled(
        "critical",
        "payment.callback_unauthenticated",
        "Rejected a MegaPay callback that presented neither the shared secret nor an approved IP",
        { ip: callbackIp, body: redactCallbackBody(req.body) },
        30_000,
      );
      return res.status(403).json({ status: "forbidden" });
    }

    if (!callbackSecret() && callbackIps().length === 0) {
      recordAlertThrottled(
        "warning",
        "payment.callback_unverified",
        "MegaPay callbacks are not authenticated — set MEGAPAY_CALLBACK_SECRET or MEGAPAY_CALLBACK_IPS",
        { ip: callbackIp },
        6 * 60 * 60_000,
      );
    }

    console.log(`[MEGAPAY CALLBACK RECEIVED] ip=${callbackIp} body=${JSON.stringify(redactCallbackBody(req.body))}`);
    
    // MegaPay PascalCase: TransactionReference, ResponseCode, etc.
    const reference = req.body.reference 
      || req.body.TransactionReference
      || req.body.transaction_reference
      || req.body.transaction_request_id 
      || req.body.data?.reference 
      || req.body.data?.TransactionReference
      || req.body.data?.transaction_request_id;
    const status = req.body.status || req.body.ResultCode || req.body.ResponseCode;
    const result_code = req.body.result_code ?? req.body.ResultCode ?? req.body.ResponseCode;
    const result_desc = req.body.result_desc || req.body.ResponseDescription || req.body.message;

    if (!reference) {
      console.warn(`[MEGAPAY CALLBACK] No reference found in callback body:`, JSON.stringify(redactCallbackBody(req.body)));
      recordAlertThrottled(
        "warning",
        "payment.callback_unparseable",
        "A callback arrived with no recognisable payment reference",
        { ip: callbackIp, body: redactCallbackBody(req.body) },
      );
      // Return 200 to MegaPay so it doesn't retry
      return res.status(200).json({ status: "ok" });
    }

    console.log(`[MEGAPAY CALLBACK] ref=${reference}, status=${status}, result_code=${result_code}, desc=${result_desc}`);

    // Admin live test (POST /api/admin/test-stk): real money may have moved, but
    // a test never creates a vote and must never raise the "no matching pending
    // order" alarm that a forged callback would.
    if (reference.startsWith("hopetest-")) {
      console.log(`[STK TEST CALLBACK] ref=${reference}, status=${status}, result_code=${result_code}, desc=${result_desc}`);
      return res.status(200).json({ status: "test_ok" });
    }

    // One settlement rule for both routes: `ResultCode: 0` means the STK request
    // was accepted, not that the fan paid. Only a real receipt or a completed
    // status earns a vote.
    const settlement = classifySettlement(req.body);

    // MegaPay echoes back the reference we sent, and for a real order that is
    // now the collection account number rather than our order id. Resolve the
    // order through the gateway's own transaction id before touching anything.
    const gatewayId = String(
      req.body.transaction_request_id ??
        req.body.CheckoutRequestID ??
        req.body.CheckoutRequestId ??
        req.body.data?.transaction_request_id ??
        req.body.data?.CheckoutRequestID ??
        "",
    );
    let orderReference = reference;
    if (gatewayId) {
      const voteByGateway = await storage
        .getVoteByGatewayRequestId(gatewayId)
        .catch(() => undefined);
      if (voteByGateway) {
        orderReference = voteByGateway.paymentReference;
      } else {
        const pendingByGateway = await storage
          .getPendingPaymentByGatewayRequestId(gatewayId)
          .catch(() => undefined);
        if (pendingByGateway) orderReference = pendingByGateway.reference;
      }
    }

    const alreadyCredited = await storage.getVoteByReference(orderReference);
    if (alreadyCredited) {
      // A payment that settles and is then reversed must lose its vote: the fan
      // saw "vote added", and Safaricom took the money back a minute later.
      if (settlement === "failed") {
        // Only MegaPay may say a *credited* payment was reversed. This endpoint is
        // unauthenticated, so a body-only "failed" must never delete a vote —
        // anyone who knows a reference could otherwise wipe one.
        const reversal = alreadyCredited.gatewayRequestId
          ? await fetchGatewayStatus(
              {
                reference: orderReference,
                gatewayRequestId: alreadyCredited.gatewayRequestId,
                amountKes: alreadyCredited.amountKes,
              },
              { fresh: true },
            )
          : null;

        if (!reversal?.failed) {
          recordAlertThrottled(
            "warning",
            "payment.forged_reversal",
            "A callback claimed a reversal that MegaPay does not confirm — the vote was kept",
            { reference: orderReference, ip: callbackIp },
          );
          return res.status(200).json({ status: "already_recorded" });
        }

        const voided = await storage.voidVoteByReference(orderReference).catch((err) => {
          console.error(`[MEGAPAY CALLBACK] Could not void reversed vote ${orderReference}:`, err);
          return undefined;
        });
        if (voided) {
          apiCache.clear();
          recordAlert(
            "critical",
            "payment.reversed_after_credit",
            "MegaPay reported a payment as failed after its vote was recorded — the vote was removed",
            {
              reference: orderReference,
              artistId: voided.artistId,
              votes: voided.votesAdded,
              amountKes: voided.amountKes,
              ip: callbackIp,
            },
          );
          console.log(`[MEGAPAY CALLBACK] Vote voided after reversal: ref=${reference}, votes=${voided.votesAdded}`);
        }
        return res.status(200).json({ status: voided ? "reversed" : "already_recorded" });
      }
      return res.status(200).json({ status: "already_recorded" });
    }

    if (settlement === "failed") {
      // The prompt is dead; let the fan try again immediately.
      const failedPending = await storage.getPendingPayment(orderReference).catch(() => undefined);
      if (failedPending?.voterPhone) voteVelocity.release(failedPending.voterPhone);
      console.log(`[MEGAPAY CALLBACK] Payment did not settle: ref=${reference}, desc=${result_desc}`);
      recordAlertThrottled(
        "warning",
        "payment.callback_failed",
        "MegaPay reported a payment that did not go through — no vote recorded",
        { reference, ip: callbackIp },
      );
      return res.status(200).json({ status: "failed" });
    }

    if (settlement === "pending") {
      // "Success. Request accepted for processing" is not payment. The status
      // route confirms with MegaPay and credits when the money actually lands.
      console.log(`[MEGAPAY CALLBACK] Accepted but not settled: ref=${reference} — awaiting confirmation`);
      return res.status(200).json({ status: "awaiting_settlement" });
    }

    if (settlement === "paid") {
      try {
        // The pending order is authoritative for artist, votes and amount —
        // never the reference string or the callback body.
        const pending = await storage.getPendingPayment(orderReference);
        if (!pending) {
          recordAlertThrottled(
            "warning",
            "payment.callback_unknown_reference",
            "Callback claimed a successful payment with no matching pending order",
            { reference, ip: callbackIp },
          );
          return res.status(200).json({ status: "no_pending" });
        }

        // If MegaPay echoes an amount, it must match what we charged.
        const claimedAmount = Number(
          req.body.amount ?? req.body.Amount ?? req.body.TransAmount ?? req.body.transaction_amount,
        );
        if (Number.isFinite(claimedAmount) && claimedAmount > 0 && claimedAmount !== pending.amountKes) {
          recordAlertThrottled(
            "critical",
            "payment.callback_amount_mismatch",
            "Callback amount does not match the pending order — vote not recorded",
            { reference, claimedAmount, expected: pending.amountKes, ip: callbackIp },
          );
          return res.status(200).json({ status: "amount_mismatch" });
        }

        const claimedPhone = normalizeVotePhone(
          req.body.Msisdn ?? req.body.msisdn ?? req.body.phone ?? "",
        );
        if (claimedPhone && pending.voterPhone && claimedPhone !== pending.voterPhone) {
          recordAlertThrottled(
            "warning",
            "payment.callback_phone_mismatch",
            "Callback paying number differs from the number that started the order",
            { reference, ip: callbackIp, expected: maskPhone(pending.voterPhone), got: maskPhone(claimedPhone) },
          );
        }

        if (Date.now() > VOTING_END) {
          recordAlertThrottled(
            "critical",
            "payment.late_after_close",
            "Payment completed after the enforced voting close — refund needed, no vote recorded",
            { reference, votes: pending.votesAdded, amountKes: pending.amountKes },
          );
          return res.status(200).json({ status: "rejected" });
        }

        // Never trust the callback body on its own. The callback can be reached
        // by anyone (it is exempt from CSRF, and MegaPay may not send a secret),
        // so a forged body with a made-up receipt must not buy votes. Only the
        // gateway can confirm the money arrived, and an order without a gateway
        // id cannot be confirmed at all — leave it for a human.
        if (!pending.gatewayRequestId) {
          recordAlertThrottled(
            "warning",
            "payment.callback_unverifiable_order",
            "A callback tried to credit an order with no gateway transaction id — left for review",
            { reference, ip: callbackIp },
          );
          return res.status(200).json({ status: "awaiting_settlement" });
        }

        const gateway = await fetchGatewayStatus({
          reference,
          gatewayRequestId: pending.gatewayRequestId,
          amountKes: pending.amountKes,
        });
        if (gateway?.failed) {
          return res.status(200).json({ status: "failed" });
        }
        if (!gateway?.paid) {
          console.log(
            `[MEGAPAY CALLBACK] Body claimed success but MegaPay has not settled ${reference} — waiting`,
          );
          return res.status(200).json({ status: "awaiting_settlement" });
        }

        // A callback body can claim any amount, so the figure that counts is the
        // one the *gateway* reports. Underpayment is the abuse that matters — a
        // fan sending KES 10 for a KES 1,000 pack must not receive 100 votes.
        // Overpayment is allowed through: it is a fan's mistake, not vote theft,
        // and blocking it would leave a paying fan with nothing.
        if (gateway.amount !== null && gateway.amount < pending.amountKes) {
          recordAlertThrottled(
            "critical",
            "payment.callback_amount_short",
            "MegaPay settled less than the order amount — vote not recorded",
            { reference, gatewayAmount: gateway.amount, expected: pending.amountKes, ip: callbackIp },
          );
          return res.status(200).json({ status: "amount_mismatch" });
        }

        // The order's phone is authoritative. The callback body is unauthenticated,
        // so the mismatch (already alerted above) must not overwrite what we stored.
        // Same credit path as the status route, so the two can race without ever
        // crediting the order twice.
        const credited = await creditPendingOrder(pending, "callback");
        console.log(`[MEGAPAY CALLBACK] Vote recorded: ref=${reference}, artist=${pending.artistId}, votes=${credited.vote.votesAdded}, amount=${pending.amountKes}KES, phone=${maskPhone(String(credited.vote.voterPhone ?? ""))}`);
      } catch (err: any) {
        console.error(`[MEGAPAY CALLBACK CRITICAL] Vote creation failed for ref ${reference}:`, err);
        return res.status(500).json({ status: "error" });
      }
    }

    res.status(200).json({ status: "ok" });
  });

  app.post("/api/requests", async (req, res) => {
    try {
      const input = insertRequestSchema.parse(req.body);
      if (!(await categoryExists(input.category))) {
        return res.status(400).json({ message: "Invalid category", field: "category" });
      }
      const phoneDigits = (input.submitterPhone || "").replace(/\D/g, "");
      if (phoneDigits.length < 7 || phoneDigits.length > 15) {
        return res.status(400).json({
          message: "Please enter a valid phone number (7–15 digits, numbers only).",
          field: "submitterPhone",
        });
      }
      input.submitterPhone = phoneDigits;
      const approvedCount = await storage.countApprovedByCategory(input.category);
      const isFull = approvedCount >= CATEGORY_CAP;

      if (isFull) {
        const capacity = await storage.countAllApprovedByCategory();
        const suggested = suggestAlternatives(input.category, capacity, await loadCategories());
        const request = await storage.createRequest(input, "waitlist");
        return res.status(202).json({
          request,
          waitlisted: true,
          message: `This category is already full (${CATEGORY_CAP} nominees). You've been added to the waitlist — the admin will reach out if a spot opens up.`,
          suggested,
        });
      }

      const request = await storage.createRequest(input, "pending");
      res.status(201).json({ request, waitlisted: false });
    } catch (err) {
      if (err instanceof z.ZodError) {
        return res.status(400).json({
          message: err.errors[0].message,
          field: err.errors[0].path.join('.'),
        });
      }
      throw err;
    }
  });

  app.get("/api/requests/:id/public", noCache, async (req, res) => {
    const id = parseInt(String(req.params.id), 10);
    if (Number.isNaN(id)) return res.status(400).json({ message: "Invalid id" });
    const r = await storage.getRequest(id);
    if (!r || r.status !== "approved") return res.status(404).json({ message: "Not found" });
    // An approved request is published as an artist row. Returning its id lets
    // the nominee link open the vote dialog directly instead of dropping the
    // fan on a share page and making them hunt for the artist in the gallery.
    const artist = await storage.findArtistByNameCategory(r.name, r.category);
    res.json({
      id: r.id,
      name: r.name,
      imageUrl: r.imageUrl,
      category: r.category,
      status: r.status,
      artistId: artist?.id ?? null,
    });
  });

  app.get("/api/requests", requireAdmin, async (req, res) => {
    const status = req.query.status as string | undefined;
    const catIds = await activeCategoryIds(await getSiteVersion());
    const results = (await storage.getRequests(status)).filter((r) => catIds.has(r.category));
    res.json(results);
  });

  app.get("/api/requests/export.csv", requireAdmin, async (_req, res) => {
    const edition = await getSiteVersion();
    const catIds = await activeCategoryIds(edition);
    const allRows = await storage.getRequests();
    const rows = allRows.filter(r => r.status === "approved" && catIds.has(r.category));
    const categoryNames = new Map((await loadCategories(edition)).map((c) => [c.id, c.name] as const));
    const catName = (id: string) => categoryNames.get(id) || id;
    const esc = (v: any) => {
      const s = sanitizeCsvCell(v);
      return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const header = ["id","name","category","status","phone","whatsapp_link","submitted_at"];
    const lines = [header.join(",")];
    for (const r of rows) {
      const phoneDigits = (r.submitterPhone || "").replace(/\D/g, "");
      const intl = phoneDigits.replace(/^0/, "254");
      const wa = phoneDigits ? `https://wa.me/${intl}` : "";
      lines.push([
        r.id,
        r.name,
        catName(r.category),
        r.status,
        r.submitterPhone || "",
        wa,
        r.createdAt ? new Date(r.createdAt).toISOString() : "",
      ].map(esc).join(","));
    }
    const csv = lines.join("\r\n") + "\r\n";
    const today = new Date().toISOString().slice(0, 10);
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="hope-awards-nominees-${today}.csv"`);
    res.setHeader("Cache-Control", "no-store");
    res.send(csv);
  });

  app.get("/api/my-votes", async (req, res) => {
    // Normalise the same way the vote itself was normalised. Comparing raw
    // digits meant a fan typing "0712…" (what the form suggests first) matched
    // nothing, because every stored vote is "254712…".
    const phone = normalizeVotePhone(String(req.query.phone ?? ""));
    if (!phone) {
      return res.json([]);
    }
    const voteRecords = await storage.getVotesByPhone(phone);
    if (!voteRecords.length) return res.json([]);

    const artistIds = [...new Set(voteRecords.map((v) => v.artistId))];
    const artistMap = new Map<number, ArtistResponse>();
    await Promise.all(
      artistIds.map(async (id) => {
        const a = await storage.getArtist(id);
        if (a) artistMap.set(id, a);
      })
    );

    const result = voteRecords
      .sort((a, b) => new Date(b.createdAt!).getTime() - new Date(a.createdAt!).getTime())
      .map((v) => {
        const artist = artistMap.get(v.artistId);
        return {
          id: v.id,
          artistId: v.artistId,
          artistName: artist?.name ?? "Unknown",
          artistCategory: artist?.category ?? "",
          votesAdded: v.votesAdded,
          amountKes: v.amountKes,
          createdAt: v.createdAt,
        };
      });

    return res.json(result);
  });

  app.get("/api/my-status", requireAdmin, noCache, async (req, res) => {
    const phone = (req.query.phone as string || "").trim();
    if (!phone || phone.length < 6) {
      return res.json([]);
    }
    const catIds = await activeCategoryIds(await getSiteVersion());
    const myReqs = (await storage.getRequestsByPhone(phone)).filter((r) => catIds.has(r.category));
    const result = await Promise.all(
      myReqs.map(async (r) => {
        let artistId: number | null = null;
        if (r.status === "approved") {
          const artist = await storage.findArtistByNameCategory(r.name, r.category);
          if (artist) artistId = artist.id;
        }
        return {
          requestId: r.id,
          name: r.name,
          category: r.category,
          status: r.status,
          createdAt: r.createdAt,
          artistId,
        };
      })
    );
    res.json(result);
  });

  app.patch("/api/requests/:id", requireAdmin, async (req, res) => {
    const { status, category } = req.body;
    const id = Number(req.params.id);

    if (status === undefined && category === undefined) {
      return res.status(400).json({ message: "Provide status and/or category to update" });
    }

    if (status !== undefined && !["approved", "rejected", "pending", "waitlist"].includes(status)) {
      return res.status(400).json({ message: "Invalid status" });
    }

    if (category !== undefined) {
      if (!(await categoryExists(String(category)))) {
        return res.status(400).json({ message: "Invalid category" });
      }
      // Fetch current request so we can (a) honor the cap correctly, (b) move the artist row if approved.
      const existing = await storage.getRequest(id);
      if (!existing) {
        return res.status(404).json({ message: "Request not found" });
      }
      const currentlyApproved = existing.status === "approved";
      const willBeApproved = status === "approved" || (status === undefined && currentlyApproved);
      if (willBeApproved) {
        const approvedCount = await storage.countApprovedByCategory(category);
        if (approvedCount >= CATEGORY_CAP) {
          return res.status(409).json({
            message: `Cannot move — destination category is already full (${CATEGORY_CAP}/${CATEGORY_CAP}). Pick a different category, or set status to waitlist/pending first.`,
            categoryFull: true,
          });
        }
      }
      await storage.updateRequestCategory(id, category);
      audit(req, "move_category", "request", id, `Moved nomination ${existing.name} from ${existing.category} to ${category}`);
      // If this nominee is already a published artist (approved), keep the public gallery in sync
      // by moving the artist row to the new category too.
      if (currentlyApproved && existing.category !== category) {
        const artist = await storage.findArtistByNameCategory(existing.name, existing.category);
        if (artist) {
          await storage.updateArtistCategory(artist.id, category);
        }
      }
    }

    let updated;
    if (status !== undefined) {
      const before = await storage.getRequest(id);
      updated = await storage.updateRequestStatus(id, status);
      if (updated && before && before.status !== status) {
        audit(req, `nomination_${status}`, "request", id, `Nomination ${updated.name} went from ${before.status} to ${status}`);

        // The nominee's own voting link goes out the moment they go live. Not
        // awaited: Meta can take seconds and approving must never wait on
        // WhatsApp. The attempt is recorded either way, so a failure is visible
        // in the dashboard instead of lost. While automation is paused we do
        // not even try; the sweep will pick the nominee up after a resume.
        if (status === "approved") {
          if (await isWhatsAppAutomationPaused()) {
            console.log(`[WHATSAPP] Automation paused — nomination ${updated.id} will wait for a resume.`);
          } else {
            void notifyNominee(storage, {
              requestId: updated.id,
              name: updated.name,
              category: updated.category,
              submitterPhone: updated.submitterPhone,
            }).catch((err) => console.error("[WHATSAPP] Nominee link failed:", err));
          }
        }
      }
    } else {
      updated = await storage.getRequest(id);
    }

    if (!updated) {
      return res.status(404).json({ message: "Request not found" });
    }
    res.json(updated);
  });

  // ─── Admin: nominee voting links on WhatsApp ──────────────────────────────
  // The link is the product here; Cloud API, the one-tap `wa.me` fallback and
  // the bulk action are only delivery. All three go through the same builder in
  // `server/whatsapp.ts`, so a nominee can never be sent two different links.
  app.get("/api/admin/nominee-links", requireAdmin, noCache, async (_req, res) => {
    const edition = await getSiteVersion();
    const [allApproved, artists, notifications, categoryList] = await Promise.all([
      storage.getRequests("approved"),
      storage.getArtists(),
      storage.listNomineeNotifications(500),
      loadCategories(edition),
    ]);
    const editionCatIds = new Set(categoryList.map((c) => c.id));
    const approved = allApproved.filter((r) => editionCatIds.has(r.category));

    // Newest first, so the first row seen for a request is its latest attempt.
    const latest = new Map<number, NomineeNotification>();
    for (const n of notifications) {
      if (!latest.has(n.requestId)) latest.set(n.requestId, n);
    }

    const now = Date.now();
    const categoryNames = new Map(categoryList.map((c) => [c.id, c.name]));
    const items = approved.map((r) => {
      const artist = artists.find((a) => a.name === r.name && a.category === r.category);
      const categoryName = categoryNames.get(r.category) ?? r.category;
      const phone = normalizeVotePhone(r.submitterPhone) || null;
      const ussdCode = artist ? ussdNomineeCode(artist.id) : null;
      const message = buildNomineeMessage({ name: r.name, categoryName, requestId: r.id, ussdCode, now });
      const sent = latest.get(r.id);
      return {
        requestId: r.id,
        name: r.name,
        category: r.category,
        categoryName,
        phone,
        ussdCode,
        link: nomineeVotingLink(r.id),
        message,
        waLink: waLinkFor(phone, message),
        notification: sent ? { status: sent.status, at: sent.createdAt, error: sent.error } : null,
      };
    });

    // Baileys is loaded lazily: the socket library is heavy and tests drive this
    // app without ever needing it.
    const { isWhatsAppConnected } = await import("./whatsapp-baileys");
    const connected = isWhatsAppConnected();

    res.json({
      configured: connected || Boolean(whatsappConfig()),
      connected,
      votingOpen: votingState(now) === "open",
      items,
    });
  });

  app.post("/api/admin/nominee-links/:requestId/send", requireAdmin, async (req, res) => {
    if (await isWhatsAppAutomationPaused()) {
      return res.status(409).json({ message: "WhatsApp automation is paused. Resume it in the WhatsApp card before sending." });
    }

    const requestId = Number(req.params.requestId);
    const request = Number.isInteger(requestId) ? await storage.getRequest(requestId) : undefined;
    if (!request || request.status !== "approved") {
      return res.status(404).json({ message: "Only a published nominee has a voting link to send" });
    }

    const notice = await notifyNominee(storage, {
      requestId: request.id,
      name: request.name,
      category: request.category,
      submitterPhone: request.submitterPhone,
    });

    if (notice.status === "sent") {
      audit(req, "nominee_link_sent", "request", request.id, `Sent the voting link to ${request.name} on WhatsApp`);
    }
    res.json(notice);
  });

  app.post("/api/admin/nominee-links/send-all", requireAdmin, async (req, res) => {
    if (await isWhatsAppAutomationPaused()) {
      return res.status(409).json({ message: "WhatsApp automation is paused. Resume it in the WhatsApp card before sending." });
    }

    // The hourly gate is shared with the automatic sweep. Without this, the
    // admin button was a way to bypass the rate limit entirely.
    const state = await getWhatsAppAutomationState();
    if (state.lastRunAt && Date.now() - state.lastRunAt < WHATSAPP_RUN_INTERVAL_MS) {
      const retryAfterSeconds = Math.ceil((WHATSAPP_RUN_INTERVAL_MS - (Date.now() - state.lastRunAt)) / 1000);
      return res.status(429).json({
        message: `The next WhatsApp batch is available in ${Math.ceil(retryAfterSeconds / 60)} minute(s).`,
        retryAfterSeconds,
      });
    }

    const { isWhatsAppConnected, runNomineeLinkSweep, whatsAppStatus } = await import("./whatsapp-baileys");
    const connected = isWhatsAppConnected();
    if (!connected && !whatsappConfig()) {
      return res.status(409).json({
        message:
          "No WhatsApp number is linked yet. Open Admin → WhatsApp automation and link the awards number — after that every nominee's message goes out by itself.",
      });
    }

    if (connected) {
      if (whatsAppStatus().sweepRunning) {
        return res.status(409).json({ message: "A WhatsApp batch is already running." });
      }
      // The sweep owns the atomic claim, disconnect detection and ledger.
      void runNomineeLinkSweep(storage)
        .then((result) => {
          if (result.sent > 0 || result.failed > 0) {
            audit(
              req,
              "nominee_links_bulk",
              "request",
              null,
              `Bulk WhatsApp links: ${result.sent} sent, ${result.failed} failed, ${result.remaining} remaining`,
            );
          }
        })
        .catch((err) => console.error("[WHATSAPP] Bulk batch failed:", err));
      return res.status(202).json({
        started: true,
        batchSize: WHATSAPP_BATCH_SIZE,
        gapSeconds: Math.round(WHATSAPP_MESSAGE_GAP_MS / 1000),
      });
    }

    // Cloud API fallback: same hourly slot and the same slow trickle.
    const [approved, notifications] = await Promise.all([
      storage.getRequests("approved"),
      storage.listNomineeNotifications(500),
    ]);
    const alreadySent = new Set(notifications.filter((n) => n.status === "sent").map((n) => n.requestId));
    const queue = approved.filter((r) => !alreadySent.has(r.id)).slice(0, WHATSAPP_BATCH_SIZE);
    if (queue.length === 0) {
      return res.status(202).json({ started: true, batchSize: 0, gapSeconds: 0, remaining: 0 });
    }
    if (!(await claimWhatsAppBatch())) {
      return res.status(429).json({ message: "A WhatsApp batch was just started. Try again later." });
    }

    void (async () => {
      const counts = { sent: 0, failed: 0, skipped: 0, notConfigured: 0 };
      for (const [index, request] of queue.entries()) {
        if (index > 0) await wait(WHATSAPP_MESSAGE_GAP_MS);
        if (await isWhatsAppAutomationPaused()) break;
        const notice = await notifyNominee(storage, {
          requestId: request.id,
          name: request.name,
          category: request.category,
          submitterPhone: request.submitterPhone,
        });
        if (notice.status === "sent") counts.sent += 1;
        else if (notice.status === "failed") counts.failed += 1;
        else if (notice.status === "skipped") counts.skipped += 1;
        else counts.notConfigured += 1;
      }

      if (queue.length > 0) {
        audit(
          req,
          "nominee_links_bulk",
          "request",
          null,
          `Bulk WhatsApp links: ${counts.sent} sent, ${counts.failed} failed, ${counts.skipped} skipped of ${queue.length} nominee(s)`,
        );
      }
    })().catch((err) => console.error("[WHATSAPP] Bulk batch failed:", err));

    return res.status(202).json({
      started: true,
      batchSize: queue.length,
      gapSeconds: Math.round(WHATSAPP_MESSAGE_GAP_MS / 1000),
      remaining: Math.max(0, approved.length - alreadySent.size - queue.length),
    });
  });

  // ─── Admin: WhatsApp automation (link the number, watch it send) ──────────
  // Baileys keeps the WhatsApp Web session; linking happens once, from here.
  // Everything after that is automatic, which is the point.
  app.get("/api/admin/whatsapp", requireAdmin, noCache, async (_req, res) => {
    const { whatsAppStatus } = await import("./whatsapp-baileys");
    const status = whatsAppStatus();
    const automation = await getWhatsAppAutomationState();
    res.json({
      ...status,
      paused: automation.paused,
      autoStarted: automation.autoStarted,
      lastRunAt: automation.lastRunAt,
      configured: status.connected || Boolean(whatsappConfig()),
    });
  });

  app.post("/api/admin/whatsapp/connect", requireAdmin, async (req, res) => {
    const phone = typeof req.body?.phone === "string" ? req.body.phone.trim() : "";
    try {
      const { connectWhatsApp, whatsAppStatus } = await import("./whatsapp-baileys");
      const status = await connectWhatsApp(phone ? { phone } : {});
      audit(
        req,
        "whatsapp_connect",
        "whatsapp",
        status.phone,
        phone ? `Requested a pairing code for ${phone}` : "Started a WhatsApp Web session",
      );
      res.json({ ...status, configured: status.connected || Boolean(whatsappConfig()) });
    } catch (err) {
      res.status(400).json({ message: err instanceof Error ? err.message : "Could not start WhatsApp." });
    }
  });

  app.post("/api/admin/whatsapp/logout", requireAdmin, async (req, res) => {
    const { logoutWhatsApp, whatsAppStatus } = await import("./whatsapp-baileys");
    try {
      await logoutWhatsApp();
      audit(req, "whatsapp_logout", "whatsapp", null, "Unlinked the WhatsApp number");
      res.json({ ...whatsAppStatus(), configured: Boolean(whatsappConfig()) });
    } catch (err) {
      res.status(409).json({ message: err instanceof Error ? err.message : "Could not unlink WhatsApp." });
    }
  });

  app.post("/api/admin/whatsapp/pause", requireAdmin, async (req, res) => {
    if (typeof req.body?.paused !== "boolean") {
      return res.status(400).json({ message: "paused must be true or false" });
    }
    const state = await setWhatsAppAutomationPaused(req.body.paused);
    const { whatsAppStatus } = await import("./whatsapp-baileys");
    const status = whatsAppStatus();
    audit(
      req,
      req.body.paused ? "whatsapp_pause" : "whatsapp_resume",
      "whatsapp",
      null,
      req.body.paused ? "Paused WhatsApp automation" : "Resumed WhatsApp automation",
    );
    res.json({
      ...status,
      paused: state.paused,
      autoStarted: state.autoStarted,
      lastRunAt: state.lastRunAt,
      configured: status.connected || Boolean(whatsappConfig()),
    });
  });

  app.post("/api/admin/whatsapp/sweep", requireAdmin, async (req, res) => {
    const { runNomineeLinkSweep, isWhatsAppConnected, whatsAppStatus } = await import("./whatsapp-baileys");
    if (await isWhatsAppAutomationPaused()) {
      return res.status(409).json({ message: "WhatsApp automation is paused. Resume it before sending." });
    }
    if (!isWhatsAppConnected()) {
      return res.status(409).json({ message: "The WhatsApp number is not connected." });
    }
    if (whatsAppStatus().sweepRunning) {
      return res.status(409).json({ message: "A WhatsApp batch is already running." });
    }
    const state = await getWhatsAppAutomationState();
    if (state.lastRunAt && Date.now() - state.lastRunAt < WHATSAPP_RUN_INTERVAL_MS) {
      const retryAfterSeconds = Math.ceil((WHATSAPP_RUN_INTERVAL_MS - (Date.now() - state.lastRunAt)) / 1000);
      return res.status(429).json({
        message: `The next WhatsApp batch is available in ${Math.ceil(retryAfterSeconds / 60)} minute(s).`,
        retryAfterSeconds,
      });
    }
    void runNomineeLinkSweep(storage)
      .then((result) => {
        if (result.sent > 0 || result.failed > 0) {
          audit(
            req,
            "whatsapp_sweep",
            "whatsapp",
            null,
            `WhatsApp batch: ${result.sent} sent, ${result.failed} failed, ${result.remaining} remaining`,
          );
        }
      })
      .catch((err) => console.error("[WHATSAPP] Batch failed:", err));
    res.status(202).json({
      started: true,
      batchSize: WHATSAPP_BATCH_SIZE,
      gapSeconds: Math.round(WHATSAPP_MESSAGE_GAP_MS / 1000),
    });
  });

  // ─── Admin: social poster automation through Zernio ───────────────────────
  // The queue is deliberately boring: one poster, one API call, across every
  // connected platform. The admin can pause it, inspect the next caption, or
  // publish one immediately; the production timer handles the rest.
  app.get("/api/admin/social", requireAdmin, noCache, async (_req, res) => {
    res.json(await getSocialStatus());
  });

  app.post("/api/admin/social/toggle", requireAdmin, async (req, res) => {
    if (typeof req.body?.enabled !== "boolean") {
      return res.status(400).json({ message: "enabled must be true or false" });
    }
    if (req.body.enabled) {
      if (!zernioConfigured()) {
        return res.status(409).json({ message: "Add ZERNIO_API_KEY in Settings → Environment first." });
      }
      try {
        const accounts = await getSocialAccounts();
        if (accounts.length === 0) {
          return res.status(409).json({ message: "Connect at least one social account before enabling auto-posting." });
        }
      } catch (err) {
        return res.status(502).json({
          message: err instanceof Error ? err.message : "Could not check the Zernio accounts.",
        });
      }
    }

    const state = await setSocialAutomationEnabled(req.body.enabled);
    audit(
      req,
      req.body.enabled ? "social_enable" : "social_pause",
      "social",
      null,
      req.body.enabled ? "Enabled social poster auto-posting" : "Paused social poster auto-posting",
    );
    res.json(state);
  });

  app.post("/api/admin/social/only-with-posters", requireAdmin, async (req, res) => {
    if (typeof req.body?.onlyWithPosters !== "boolean") {
      return res.status(400).json({ message: "onlyWithPosters must be true or false" });
    }
    const state = await setSocialOnlyWithPosters(req.body.onlyWithPosters);
    audit(
      req,
      "social_poster_filter",
      "social",
      null,
      req.body.onlyWithPosters
        ? "Social queue restricted to nominees with an official poster"
        : "Social queue allowed every approved nominee",
    );
    res.json(state);
  });

  app.post("/api/admin/social/post", requireAdmin, async (req, res) => {
    if (!socialPostingAllowedInThisProcess()) {
      return res.status(409).json({
        message: "Social publishing runs on the production server. Open the live admin panel to publish a poster.",
      });
    }
    if (!zernioConfigured()) {
      return res.status(409).json({ message: "Add ZERNIO_API_KEY in Settings → Environment first." });
    }
    const result = await runSocialQueue({ force: true });
    if (result.claimed) {
      audit(
        req,
        "social_post",
        "artist",
        result.artistId ?? null,
        `Social poster: ${result.artistName ?? "nominee"} — ${result.status ?? "posted"} on ${result.posted} platform(s)`,
      );
    }
    if (!result.claimed && result.reason === "no_accounts") {
      return res.status(409).json({ message: "Connect at least one of Facebook, TikTok or YouTube first." });
    }
    if (!result.claimed && result.reason === "nothing_due") {
      const status = await getSocialStatus();
      return res.status(409).json({
        message:
          status.onlyWithPosters && status.posterReadyCount === 0
            ? "No nominees are marked as having an official poster yet. Mark them in DELETE → MANAGE NOMINEES, or turn off the poster-only filter in Social."
            : "Every eligible poster in the queue has already been posted.",
      });
    }
    res.json(result);
  });

  app.get("/api/admin/social/connect/:platform", requireAdmin, noCache, async (req, res) => {
    const platform = String(req.params.platform) as SocialPlatform;
    if (!(SOCIAL_PLATFORMS as readonly string[]).includes(platform)) {
      return res.status(400).json({ message: "Choose Facebook, TikTok or YouTube." });
    }
    if (!zernioConfigured()) {
      return res.status(409).json({ message: "Add ZERNIO_API_KEY in Settings → Environment first." });
    }
    try {
      const authUrl = await socialConnectUrl(platform);
      audit(req, "social_connect_started", "social", platform, `Started connecting ${platform} to Zernio`);
      res.json({ authUrl });
    } catch (err) {
      res.status(502).json({
        message: err instanceof Error ? err.message : "Could not start the Zernio connection.",
      });
    }
  });

  // ─── Admin: view and force-recover stuck pending payments ─────────────────
  app.get("/api/admin/pending-payments", requireAdmin, async (_req, res) => {
    const catIds = await activeCategoryIds(await getSiteVersion());
    const [pending, artists] = await Promise.all([
      storage.getAllPendingPayments(),
      storage.getArtists(),
    ]);
    const allowedArtistIds = new Set(artists.filter((a) => catIds.has(a.category)).map((a) => a.id));
    res.json(pending.filter((p) => allowedArtistIds.has(p.artistId)));
  });

  app.post("/api/admin/pending-payments/:reference/recover", requireAdmin, async (req, res) => {
    const reference = String(req.params.reference);
    const megapayApiKey = process.env.MEGAPAY_API_KEY;
    if (!megapayApiKey) return res.status(500).json({ message: "Payment system not configured" });

    const existing = await storage.getVoteByReference(reference);
    if (existing) {
      await storage.deletePendingPayment(reference);
      return res.json({ status: "already_recorded", vote: existing });
    }

    const pending = await storage.getPendingPayment(reference);
    if (!pending) return res.status(404).json({ message: "Pending payment not found" });

    // Never force a vote from the admin panel without the gateway's word: a
    // failed payment would otherwise be credited by hand.
    if (!pending.gatewayRequestId) {
      return res.status(409).json({
        message:
          "This order predates payment verification, so it cannot be confirmed automatically. Check the M-Pesa statement; if the money did arrive, add the votes from the Votes tab.",
      });
    }

    const gateway = await fetchGatewayStatus({
      reference,
      gatewayRequestId: pending.gatewayRequestId,
      amountKes: pending.amountKes,
    });

    if (gateway?.failed) {
      await storage.deletePendingPayment(reference).catch(() => {});
      recordAlert(
        "warning",
        "admin.recovery_refused",
        "A stuck payment was cleared because MegaPay reports it failed",
        { reference, artistId: pending.artistId, amountKes: pending.amountKes, ip: requestIp(req) },
      );
      return res.status(409).json({ message: gateway.reason || "MegaPay reports this payment failed — no vote recorded." });
    }

    if (gateway?.amountMismatch) {
      return res.status(409).json({
        message: `MegaPay reports a completed payment of ${gateway.amount} KES, but this order was for ${pending.amountKes} KES. Check the M-Pesa statement before adding votes by hand.`,
      });
    }

    if (!gateway?.paid) {
      return res.status(409).json({
        message: "MegaPay has not confirmed this payment yet. Nothing to recover.",
      });
    }

    try {
      const vote = await storage.createVoteForce({
        artistId: pending.artistId,
        votesAdded: pending.votesAdded,
        amountKes: pending.amountKes,
        paymentReference: reference,
        gatewayRequestId: pending.gatewayRequestId,
        voterPhone: pending.voterPhone,
      });
      await storage.deletePendingPayment(reference);
      apiCache.clear();
      audit(
        req,
        "recover_payment",
        "pending_payment",
        reference,
        `Force-recorded a vote for ${pending.votesAdded} vote(s) on artist #${pending.artistId} after a stuck payment`,
      );
      recordAlertThrottled(
        "warning",
        "admin.manual_recovery",
        "A payment was force-recovered by hand — confirm the M-Pesa statement matches",
        { reference, artistId: pending.artistId, votes: pending.votesAdded, amountKes: pending.amountKes, ip: requestIp(req) },
        60_000,
      );
      console.log(`[ADMIN-RECOVER] Force-recovered: ref=${reference}, artist=${pending.artistId}, votes=${pending.votesAdded}`);
      return res.json({ status: "recovered", vote });
    } catch (err: any) {
      return res.status(500).json({ message: err.message || "Recovery failed" });
    }
  });

  app.delete("/api/admin/pending-payments/:reference", requireAdmin, async (req, res) => {
    const reference = String(req.params.reference);
    await storage.deletePendingPayment(reference);
    audit(req, "dismiss_payment", "pending_payment", reference, "Dismissed a pending payment record");
    res.json({ status: "deleted" });
  });

  /** The last two weeks of credited votes, so a reversal can be undone by hand. */
  app.get("/api/admin/recent-votes", requireAdmin, noCache, async (_req, res) => {
    // Forty rows is all the panel shows: ask the database for forty (newest
    // first, indexed) instead of loading two weeks of the ledger on every poll.
    const catIds = await activeCategoryIds(await getSiteVersion());
    const recent = await storage.getVotesSince(14 * 24 * 60 * 60 * 1000, 40);
    const artistsById = new Map((await storage.getArtists()).map((a) => [a.id, a]));
    const rows = recent.filter((vote) => {
      const artist = artistsById.get(vote.artistId);
      return !!artist && catIds.has(artist.category);
    }).map((vote) => ({
        reference: vote.paymentReference,
        artistId: vote.artistId,
        artistName: artistsById.get(vote.artistId)?.name ?? `Artist #${vote.artistId}`,
        category: artistsById.get(vote.artistId)?.category ?? "",
        votesAdded: vote.votesAdded,
        amountKes: vote.amountKes,
        createdAt: vote.createdAt,
      }));
    res.json(rows);
  });

  /**
   * Takes back a vote whose payment did not survive (Safaricom reversal). Only
   * works on a real credited vote, so it can never invent or shave arbitrary
   * numbers — it deletes the ledger row and gives the votes back.
   */
  app.post("/api/admin/votes/:reference/void", requireAdmin, async (req, res) => {
    const reference = String(req.params.reference);
    const voided = await storage.voidVoteByReference(reference);
    if (!voided) {
      return res.status(404).json({ message: "No recorded vote for that reference" });
    }
    apiCache.clear();
    audit(
      req,
      "void_vote",
      "vote",
      reference,
      `Removed ${voided.votesAdded} vote(s) from artist #${voided.artistId} after a reversed payment`,
    );
    recordAlert(
      "warning",
      "admin.void_vote",
      "An admin removed a vote credited to a payment that was reversed",
      { reference, artistId: voided.artistId, votes: voided.votesAdded, ip: requestIp(req) },
    );
    console.log(`[ADMIN-VOID] ref=${reference}, artist=${voided.artistId}, votes=${voided.votesAdded}`);
    res.json({ status: "voided", vote: voided });
  });

  // ─── Background recovery: catch abandoned payments ────────────────────────
  //
  // A callback is a convenience, never the source of truth. If MegaPay's webhook
  // is refused (they start sending from an address the allowlist does not know),
  // lost, or late, this pass asks the gateway about the order itself and credits
  // the votes anyway.
  //
  // The cadence is ADAPTIVE (server/job-runner.ts), not a fixed minute: starting
  // a payment wakes this loop and it re-checks every minute until that order is
  // credited or abandoned; with nothing open it is dormant and runs nothing at
  // all. A fixed one-minute poll is what kept a Neon compute permanently awake
  // (a query every minute never lets the 5-minute scale-to-zero timer fire), so
  // the safety net below runs hourly instead and everything in between is driven
  // by real orders.
  const RECOVERY_MIN_AGE_MS = 60_000;
  /** A deleted order can no longer be credited, so "failed" is only final here. */
  const FAILED_ORDER_RETENTION_MS = 5 * 60_000;
  /** Fresh orders are checked by the fast loop; older ones by the hourly sweep. */
  const RECOVERY_ACTIVE_WINDOW_MS = 2 * 60 * 60_000;
  /** Bounds the gateway calls one pass can make, however many orders are open. */
  const RECOVERY_BATCH = 25;
  const STALE_RECOVERY_BATCH = 25;

  /**
   * Per-order backoff for the gateway lookup. A prompt nobody answers must not
   * be asked about 120 times; the first checks stay quick (a real payment is
   * credited within a minute), later ones taper to once every five minutes.
   */
  const recoveryAttempts = new Map<string, { count: number; lastAt: number }>();
  /** The fast loop and the hourly sweep can meet; only one pass at a time. */
  let recoveryPassRunning = false;

  function recoveryGateOpen(reference: string, now: number): boolean {
    const seen = recoveryAttempts.get(reference);
    if (!seen) return true;
    const backoff = Math.min(5 * 60_000, 30_000 * 2 ** Math.min(seen.count - 1, 4));
    return now - seen.lastAt >= backoff;
  }

  /**
   * Asks MegaPay about one bounded page of open orders and credits whatever
   * actually settled. This is the only path that turns a lost callback into
   * votes — it is never disabled, only paced.
   */
  async function runPendingRecovery(opts: {
    olderThanMs: number;
    newerThanMs?: number;
    limit: number;
  }): Promise<{ open: number; checked: number }> {
    if (!process.env.MEGAPAY_API_KEY) return { open: 0, checked: 0 };
    if (recoveryPassRunning) return { open: 0, checked: 0 };
    recoveryPassRunning = true;

    try {
      // Oldest first (a queue, not a stack), one indexed page instead of the
      // whole table. The optional age window stops a long tail of abandoned
      // orders from crowding out fresh ones — those are handled by the hourly
      // sweep.
      const pending = await storage.listPendingPaymentsForRecovery(opts);
      if (pending.length === 0) return { open: 0, checked: 0 };

      return await checkPendingPage(pending);
    } finally {
      recoveryPassRunning = false;
    }
  }

  /** The actual per-order work of one recovery page. */
  async function checkPendingPage(
    pending: PendingPayment[],
  ): Promise<{ open: number; checked: number }> {
    let checked = 0;
    for (const p of pending) {
      const now = Date.now();
      if (!recoveryGateOpen(p.reference, now)) continue;
      recoveryAttempts.set(p.reference, {
        count: (recoveryAttempts.get(p.reference)?.count ?? 0) + 1,
        lastAt: now,
      });
      checked += 1;

      try {
        const existing = await storage.getVoteByReference(p.reference);
        if (existing) {
          // Credited by a callback between passes; the order row is just litter.
          await storage.deletePendingPayment(p.reference).catch(() => {});
          recoveryAttempts.delete(p.reference);
          continue;
        }

        // A fan who paid and closed the tab must still get their votes: ask the
        // gateway directly rather than waiting for a callback that was lost.
        const gateway = await fetchGatewayStatus({
          reference: p.reference,
          gatewayRequestId: p.gatewayRequestId ?? null,
          amountKes: p.amountKes,
        });

        if (gateway?.failed) {
          // Safaricom can report a prompt failed while the handset is still
          // processing it. Deleting the order then would make a later real
          // payment uncashable, so "failed" is only final after five minutes.
          const age = Date.now() - new Date(p.createdAt ?? 0).getTime();
          if (age < FAILED_ORDER_RETENTION_MS) continue;
          await storage.deletePendingPayment(p.reference).catch(() => {});
          recoveryAttempts.delete(p.reference);
          console.log(`[RECOVERY] Cleared a failed order: ref=${p.reference}`);
          continue;
        }

        if (gateway?.paid && !gateway.amountMismatch && Date.now() <= VOTING_END) {
          const credited = await creditPendingOrder(p, "background-reconcile");
          recoveryAttempts.delete(p.reference);
          console.log(
            `[RECOVERY] Credited a paid order whose callback never arrived: ref=${p.reference}, votes=${credited.vote.votesAdded}`,
          );
          continue;
        }

        console.log(
          `[RECOVERY] Old pending payment: ref=${p.reference}, artist=${p.artistId}, gateway=${gateway?.paid ? "paid-mismatch" : "unconfirmed"}, created=${p.createdAt}`,
        );
      } catch (err) {
        // One bad order must not stop the pass; the pass itself reports whether
        // more work remains.
        console.error(`[RECOVERY] Error processing pending payment ${p.reference}:`, err);
      }
    }

    if (recoveryAttempts.size > 2000) {
      const cutoff = Date.now() - 24 * 60 * 60_000;
      for (const [reference, seen] of recoveryAttempts) {
        if (seen.lastAt < cutoff) recoveryAttempts.delete(reference);
      }
    }

    if (checked > 0) console.log(`[RECOVERY] Checked ${checked} of ${pending.length} open order(s) with MegaPay.`);
    return { open: pending.length, checked };
  }

  /** Fast loop: fresh orders only. Woken when a payment is started. */
  async function recoverPendingPayments(): Promise<JobResult> {
    const { open } = await runPendingRecovery({
      olderThanMs: RECOVERY_MIN_AGE_MS,
      newerThanMs: RECOVERY_ACTIVE_WINDOW_MS,
      limit: RECOVERY_BATCH,
    });
    // Keep the one-minute cadence while any order is still open; go dormant once
    // the queue is empty (the hourly sweep is the safety net).
    return { work: open > 0 };
  }

  // ─── Background: undo votes whose payments were reversed ─────────────────
  // A payment can settle, credit a vote, and then be reversed by Safaricom a
  // minute later (which is exactly what a screenshot of "vote added" followed by
  // an M-Pesa reversal looks like). Re-check recently credited votes against the
  // gateway and take the vote back if the money did not stay.
  // A vote is re-checked for its whole first hour, but no more than once every
  // 10 minutes. A permanent "already verified" set (the previous shape) answered
  // "paid" once and never looked again, so a reversal that landed after that
  // answer — the reported 10 KES case, reversed a minute after "vote added" —
  // was invisible unless MegaPay happened to send a callback.
  //
  // Only runs while votes are actually landing (creditPendingOrder wakes it), so
  // a quiet night does not poll the ledger for an hour that has no votes in it.
  const REVERIFY_WINDOW_MS = 60 * 60 * 1000;
  const REVERIFY_COOLDOWN_MS = 10 * 60 * 1000;
  /** Bounded so one pass cannot fan out into hundreds of gateway calls. */
  const REVERIFY_BATCH = 100;
  const lastVerifiedAt = new Map<string, number>();
  let reconcileRunning = false;

  async function reconcileRecentVotes(): Promise<JobResult> {
    if (!process.env.MEGAPAY_API_KEY) return { work: false };
    // A maintenance sweep can land on top of the fast loop; the work is
    // idempotent, but there is no reason to ask the gateway twice.
    if (reconcileRunning) return { work: true };
    reconcileRunning = true;
    try {
      const recent = await storage.listVotesNeedingReverification({
        withinMs: REVERIFY_WINDOW_MS,
        limit: REVERIFY_BATCH,
      });

      for (const vote of recent) {
        if (!vote.gatewayRequestId) continue;
        const now = Date.now();
        const last = lastVerifiedAt.get(vote.paymentReference);
        if (last !== undefined && now - last < REVERIFY_COOLDOWN_MS) continue;
        const status = await fetchGatewayStatus({
          reference: vote.paymentReference,
          gatewayRequestId: vote.gatewayRequestId,
          amountKes: vote.amountKes,
        });
        // No answer is not an answer: try again on the next pass.
        if (!status) continue;
        if (status.failed) {
          lastVerifiedAt.delete(vote.paymentReference);
          const voided = await storage.voidVoteByReference(vote.paymentReference).catch(() => undefined);
          if (voided) {
            apiCache.clear();
            recordAlert(
              "critical",
              "payment.reversed_after_credit",
              "A vote was removed because MegaPay reports its payment was reversed",
              { reference: vote.paymentReference, artistId: vote.artistId, votes: vote.votesAdded, amountKes: vote.amountKes },
            );
            console.log(`[RECONCILE] Reversed payment — vote voided: ref=${vote.paymentReference}, votes=${vote.votesAdded}`);
          }
        } else if (status.paid) {
          lastVerifiedAt.set(vote.paymentReference, now);
        }
      }

      // Prune only what has aged out of the window instead of clearing the whole
      // map (a full clear let every old vote be re-checked immediately).
      const cutoff = Date.now() - REVERIFY_WINDOW_MS;
      if (lastVerifiedAt.size > 500) {
        for (const [reference, at] of lastVerifiedAt) {
          if (at < cutoff) lastVerifiedAt.delete(reference);
        }
      }

      return { work: recent.length > 0 };
    } finally {
      reconcileRunning = false;
    }
  }

  // ─── The one hourly sweep ────────────────────────────────────────────────
  // Everything that used to have its own timer now shares a single wake-up, so
  // the database sees one short burst of work an hour instead of a query every
  // minute / three minutes / five minutes / fifteen minutes. Nothing here is
  // time-critical: the payment fast loop above handles live orders, and social
  // posts are four hours apart.
  let lastOrphanCleanupAt = 0;

  async function runMaintenanceSweep(): Promise<void> {
    // 1. Payment safety net: every open order, including ones an earlier process
    //    created and this one never saw. Lost callbacks are still recovered.
    try {
      const { open, checked } = await runPendingRecovery({
        olderThanMs: RECOVERY_MIN_AGE_MS,
        limit: STALE_RECOVERY_BATCH,
      });
      if (open > 0) {
        console.log(`[maintenance] Payment safety net: ${open} open order(s), ${checked} checked with MegaPay.`);
      }
    } catch (err) {
      console.error("[maintenance] Payment safety net failed:", err);
    }

    // 2. Reversal re-check for votes credited shortly before a restart, when the
    //    in-process wake-up never ran.
    try {
      await reconcileRecentVotes();
    } catch (err) {
      console.error("[maintenance] Reversal re-check failed:", err);
    }

    // 3. Social poster queue (its own four-hour slot is enforced inside).
    await runSocialQueueOnce();

    // 4. WhatsApp link sweep (the hourly slot is claimed inside the sweep).
    try {
      const { runNomineeLinkSweepIfConnected } = await import("./whatsapp-baileys");
      await runNomineeLinkSweepIfConnected();
    } catch (err) {
      console.error("[maintenance] WhatsApp sweep failed:", err);
    }

    // 5. Upload cleanup + abandoned-order retention (six-hourly; one statement
    //    per table now that the orphan check is a single DELETE).
    if (Date.now() - lastOrphanCleanupAt >= ORPHAN_CLEANUP_EVERY_MS) {
      lastOrphanCleanupAt = Date.now();
      await runOrphanCleanup();
    }
  }

  // Start the loops. The boot passes run once each (finding orders and votes a
  // restart left behind) and then the jobs go dormant until there is real work.
  paymentRecoveryJob.setHandler(recoverPendingPayments);
  voteReconcileJob.setHandler(reconcileRecentVotes);
  maintenanceJob.setHandler(runMaintenanceSweep);
  paymentRecoveryJob.start(60_000);
  voteReconcileJob.start(60_000);
  maintenanceJob.start(90_000);

  return httpServer;
}
