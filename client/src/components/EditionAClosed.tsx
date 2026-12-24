import { Link } from "wouter";
import { ArrowRight, Trophy } from "lucide-react";

/**
 * Version A (the 3rd Edition) is finished. Its nominees are no longer listed
 * anywhere on the public site — the Hall of Fame is the only place they show.
 * Every page that used to list or open a nominee renders this instead.
 */
export function EditionAClosed() {
  return (
    <div className="min-h-screen bg-grid-pattern flex items-center justify-center px-4">
      <div
        className="max-w-lg w-full text-center bg-card border border-white/10 rounded-3xl p-10"
        data-testid="edition-a-closed"
      >
        <Trophy className="w-12 h-12 text-yellow-400 mx-auto mb-5" />
        <p className="text-yellow-400 font-bold text-xs uppercase tracking-widest mb-3">Hall of Fame</p>
        <h1 className="font-display text-4xl text-white mb-4">The 3rd Edition has ended</h1>
        <p className="text-muted-foreground leading-relaxed mb-8">
          Nominees are no longer listed on this page. The winners of the 3rd Edition are in the Hall of Fame.
        </p>
        <div className="flex flex-col sm:flex-row gap-3 justify-center">
          <Link href="/hall-of-fame">
            <span className="inline-flex items-center justify-center gap-2 px-6 py-3 bg-primary text-black font-display rounded-xl cursor-pointer hover:bg-primary/90 transition-all">
              VIEW THE HALL OF FAME <ArrowRight className="w-4 h-4" />
            </span>
          </Link>
          <Link href="/">
            <span className="inline-flex items-center justify-center px-6 py-3 bg-white/10 border border-white/20 text-white font-display rounded-xl cursor-pointer transition-colors">
              BACK TO HOME
            </span>
          </Link>
        </div>
      </div>
    </div>
  );
}
