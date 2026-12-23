import { useState, useEffect } from "react";
import { VOTING_START, VOTING_END, VOTING_PUBLIC_END, AWARDS_DATE } from "@shared/dates";
import { useSiteVersion } from "@/hooks/use-site-version";

export { VOTING_START, VOTING_END, VOTING_PUBLIC_END, AWARDS_DATE };

export type VotingPhase = "pre" | "open" | "closed";

export function getVotingPhase(): VotingPhase {
  const now = Date.now();
  if (now < VOTING_START) return "pre";
  if (now <= VOTING_END)  return "open";
  return "closed";
}

export function useVotingStatus() {
  const { version, isVersionB } = useSiteVersion();
  const [phase, setPhase] = useState<VotingPhase>(getVotingPhase);

  useEffect(() => {
    const timer = setInterval(() => setPhase(getVotingPhase()), 1000);
    return () => clearInterval(timer);
  }, []);

  // Version B is the new, non-gospel edition: nominations are open and voting
  // is "starting soon", so the site is always in the nomination phase there.
  const effectivePhase: VotingPhase = isVersionB ? "pre" : phase;

  return {
    version,
    isVersionB,
    phase: effectivePhase,
    votingOpen:    effectivePhase === "open",
    votingPre:     effectivePhase === "pre",
    votingClosed:  effectivePhase === "closed",
  };
}
