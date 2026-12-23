import { useQuery } from "@tanstack/react-query";
import { motion } from "framer-motion";
import { Trophy, Crown, Star, ArrowLeft, Sparkles, Lock } from "lucide-react";
import { Link } from "wouter";
import type { ArtistResponse } from "@shared/routes";
import { HALL_OF_FAME_REVEAL_TEXT } from "@shared/dates";
import { useCategories } from "@/hooks/use-categories";
import logoImg from "/images/logo.png";
import { AWARDS_DATE_TIME } from "@shared/dates";
import { useSiteVersion } from "@/hooks/use-site-version";
import { VOTING_SOON_HEADLINE, VOTING_SOON_TEXT } from "@shared/edition";

const groupColors: Record<string, string> = {
  "Main Awards":                    "from-yellow-500 to-amber-600",
  "Media & Entertainment":          "from-purple-500 to-violet-600",
  "Performance & Creative":         "from-cyan-400 to-teal-600",
  "Production & Behind the Scenes": "from-blue-400 to-indigo-600",
  "Creative & Fashion":             "from-pink-400 to-rose-500",
  "Special Music":                  "from-green-400 to-emerald-600",
  "Regional & Cultural":            "from-orange-400 to-red-500",
  "Special Recognition":            "from-amber-400 to-yellow-600",
};

/**
 * The server seals the winners until the reveal moment and never sends a vote
 * count, before or after it. The page only has to show whichever state it gets.
 */
interface HallOfFameResponse {
  revealed: boolean;
  revealAt: number;
  winners?: ArtistResponse[];
}

export default function HallOfFame() {
  const { data, isLoading } = useQuery<HallOfFameResponse>({
    queryKey: ["/api/hall-of-fame"],
    // The reveal happens without a reload: one cheap date check a minute.
    refetchInterval: 60_000,
  });
  const { categories } = useCategories();
  const { isVersionB } = useSiteVersion();

  // Version B is the new, non-gospel edition: voting has not opened yet, so
  // there are no winners to show. Explain that instead of the sealed 2026 page.
  if (isVersionB) {
    return (
      <div className="min-h-screen bg-grid-pattern flex items-center justify-center px-4">
        <div className="max-w-lg w-full text-center bg-card border border-white/10 rounded-3xl p-10" data-testid="hof-version-b">
          <Trophy className="w-12 h-12 text-yellow-400 mx-auto mb-5" />
          <p className="text-yellow-400 font-bold text-xs uppercase tracking-widest mb-3">Hall of Fame</p>
          <h1 className="font-display text-4xl text-white mb-4">{VOTING_SOON_HEADLINE}</h1>
          <p className="text-muted-foreground leading-relaxed mb-8">{VOTING_SOON_TEXT}</p>
          <div className="flex flex-col sm:flex-row gap-3 justify-center">
            <Link href="/nominate">
              <span className="inline-flex items-center gap-2 px-6 py-3 bg-primary text-black font-display rounded-xl cursor-pointer hover:bg-primary/90 transition-all">
                NOMINATE AN ARTIST <ArrowLeft className="w-4 h-4 rotate-180" />
              </span>
            </Link>
            <Link href="/">
              <span className="px-6 py-3 bg-white/10 border border-white/20 rounded-xl text-white font-display cursor-pointer transition-colors">
                BACK TO HOME
              </span>
            </Link>
          </div>
        </div>
      </div>
    );
  }

  const revealed = data?.revealed === true;
  const winnerByCategory = new Map((data?.winners ?? []).map((w) => [w.category, w] as const));
  const groups = Array.from(new Set(categories.map((c) => c.group)));

  return (
    <div className="min-h-screen bg-grid-pattern">
      {/* ── Hero ── */}
      <section className="relative pt-16 pb-20 overflow-hidden border-b border-white/5">
        <div className="absolute inset-0 bg-gradient-to-b from-yellow-900/20 via-background/80 to-background pointer-events-none" />
        <div className="absolute inset-0 overflow-hidden pointer-events-none">
          {[...Array(20)].map((_, i) => (
            <motion.div
              key={i}
              className="absolute w-1 h-1 rounded-full bg-yellow-400/60"
              style={{ left: `${(i * 17 + 5) % 100}%`, top: `${(i * 23 + 10) % 100}%` }}
              animate={{ y: [-10, 10, -10], opacity: [0.3, 1, 0.3] }}
              transition={{ duration: 2 + (i % 3), repeat: Infinity, delay: i * 0.15 }}
            />
          ))}
        </div>

        <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 relative z-10 text-center">
          <Link href="/">
            <button className="inline-flex items-center gap-2 text-muted-foreground hover:text-white transition-colors mb-8 text-sm">
              <ArrowLeft className="w-4 h-4" /> Back to Home
            </button>
          </Link>

          <motion.div
            initial={{ scale: 0.8, opacity: 0 }}
            animate={{ scale: 1, opacity: 1 }}
            transition={{ duration: 0.6 }}
          >
            <div className="flex items-center justify-center gap-3 mb-4">
              <Star className="w-8 h-8 text-yellow-400 fill-yellow-400" />
              <img src={logoImg} alt="Hope Awards Kenya" className="w-20 h-20 object-contain drop-shadow-2xl" />
              <Star className="w-8 h-8 text-yellow-400 fill-yellow-400" />
            </div>

            <div className="inline-flex items-center gap-2 px-4 py-2 rounded-full border border-yellow-500/40 bg-yellow-500/10 mb-6">
              <Trophy className="w-4 h-4 text-yellow-400" />
              <span className="text-yellow-400 font-bold text-xs uppercase tracking-widest">3rd Edition · 2026</span>
            </div>

            <h1 className="font-display text-5xl md:text-7xl text-white leading-none mb-4">
              HALL OF{" "}
              <span className="text-transparent bg-clip-text bg-gradient-to-r from-yellow-400 via-amber-300 to-yellow-500">
                FAME
              </span>
            </h1>
            <p className="text-muted-foreground text-lg max-w-xl mx-auto leading-relaxed">
              {revealed ? (
                <>
                  These are the winners of the <strong className="text-white">Hope Awards Kenya 2026</strong> — 3rd Edition.
                  They rose above the rest, earned their votes, and will never be forgotten.
                </>
              ) : (
                <>
                  The winners of the <strong className="text-white">Hope Awards Kenya 2026</strong> — 3rd Edition —
                  are revealed on {HALL_OF_FAME_REVEAL_TEXT}.
                </>
              )}
            </p>
          </motion.div>
        </div>
      </section>

      {/* ── Winners ── */}
      <section className="py-20">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          {isLoading ? (
            <div className="text-center py-20">
              <div className="inline-flex items-center gap-3 text-muted-foreground">
                <Sparkles className="w-5 h-5 animate-spin" />
                Loading winners…
              </div>
            </div>
          ) : !revealed ? (
            <div className="max-w-xl mx-auto text-center px-4" data-testid="hof-sealed">
              <div className="w-20 h-20 mx-auto mb-6 rounded-full bg-yellow-500/10 border border-yellow-500/30 flex items-center justify-center">
                <Lock className="w-9 h-9 text-yellow-400" />
              </div>
              <h2 className="font-display text-3xl text-white mb-3">WINNERS UNDER SEAL</h2>
              <p className="text-muted-foreground leading-relaxed mb-3">
                The winners are revealed on <span className="text-yellow-400 font-semibold">{HALL_OF_FAME_REVEAL_TEXT}</span>.
                This page opens by itself at that moment.
              </p>
              <p className="text-muted-foreground/60 text-sm">
                Vote counts are private. Only the winners will be shown.
              </p>
            </div>
          ) : (
            groups.map((group, gi) => {
              const cats = categories.filter((c) => c.group === group && winnerByCategory.has(c.id));
              if (cats.length === 0) return null;
              const gradient = groupColors[group as string] || "from-gray-400 to-gray-600";

              return (
                <motion.div
                  key={group as string}
                  initial={{ opacity: 0, y: 30 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ delay: gi * 0.08 }}
                  className="mb-16"
                >
                  <div className="flex items-center gap-3 mb-8">
                    <div className={`h-px flex-1 bg-gradient-to-r ${gradient} opacity-30`} />
                    <div className={`px-5 py-2 rounded-full bg-gradient-to-r ${gradient} shadow-lg`}>
                      <span className="font-display text-sm text-white uppercase tracking-widest">{group as string}</span>
                    </div>
                    <div className={`h-px flex-1 bg-gradient-to-l ${gradient} opacity-30`} />
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-6">
                    {cats.map((cat, wi) => {
                      const winner = winnerByCategory.get(cat.id)!;
                      return (
                        <motion.div
                          key={cat.id}
                          initial={{ opacity: 0, scale: 0.93 }}
                          animate={{ opacity: 1, scale: 1 }}
                          transition={{ delay: gi * 0.08 + wi * 0.05 }}
                          data-testid={`hof-card-${cat.id}`}
                        >
                          <Link href={`/artist/${winner.id}`}>
                            <div className="group relative bg-card border border-yellow-500/20 hover:border-yellow-500/50 rounded-2xl overflow-hidden transition-all duration-300 cursor-pointer">
                              {/* Crown ribbon */}
                              <div className="absolute top-3 left-3 z-20 flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-yellow-500/20 border border-yellow-500/40 backdrop-blur-sm">
                                <Crown className="w-3.5 h-3.5 text-yellow-400 fill-yellow-400" />
                                <span className="text-yellow-400 font-bold text-[10px] uppercase tracking-widest">Winner</span>
                              </div>

                              {/* Photo */}
                              <div className="relative h-64 overflow-hidden">
                                <div className="absolute inset-0 bg-gradient-to-t from-card via-card/20 to-transparent z-10" />
                                <img
                                  src={winner.imageUrl}
                                  alt={winner.name}
                                  className="w-full h-full object-cover object-top group-hover:scale-105 transition-transform duration-500"
                                  onError={(e) => {
                                    (e.target as HTMLImageElement).src = "https://images.unsplash.com/photo-1493225457124-a3eb161ffa5f?w=800";
                                  }}
                                />
                              </div>

                              {/* Info */}
                              <div className="p-5">
                                <h3 className="font-display text-xl text-white group-hover:text-yellow-400 transition-colors line-clamp-1 mb-1">
                                  {winner.name}
                                </h3>
                                <p className="text-xs text-yellow-500/80 uppercase tracking-widest font-bold line-clamp-1">
                                  {cat.name.replace(/\s+2026\s*$/, "")}
                                </p>
                              </div>

                              <div className="h-1 w-full bg-gradient-to-r from-yellow-600 via-amber-400 to-yellow-600 opacity-60 group-hover:opacity-100 transition-opacity" />
                            </div>
                          </Link>
                        </motion.div>
                      );
                    })}
                  </div>
                </motion.div>
              );
            })
          )}
        </div>
      </section>

      {/* ── Footer tribute ── */}
      <section className="py-20 border-t border-white/5">
        <div className="max-w-2xl mx-auto px-4 text-center">
          <motion.div
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: 0.5 }}
          >
            <Trophy className="w-12 h-12 text-yellow-400 mx-auto mb-4" />
            <h2 className="font-display text-3xl text-white mb-3">THEY WILL NEVER BE FORGOTTEN</h2>
            <p className="text-muted-foreground leading-relaxed mb-2">
              Hope Awards Kenya 2026 — 3rd Edition. <span className="text-white font-semibold">Glorius Gospel Centre Church, Kitengela</span> — awards date {AWARDS_DATE_TIME}.
            </p>
            <p className="text-muted-foreground/60 text-sm">
              Thank you to every fan who voted, every artist who participated, and everyone who made this possible.
            </p>
            <div className="mt-8">
              <Link href="/">
                <button className="px-8 py-3 bg-primary text-black font-display text-base rounded-xl hover:brightness-110 transition-all">
                  ← BACK TO HOME
                </button>
              </Link>
            </div>
          </motion.div>
        </div>
      </section>
    </div>
  );
}
