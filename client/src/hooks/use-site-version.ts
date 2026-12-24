import { useQuery } from "@tanstack/react-query";
import { parseSiteVersion, type SiteVersion } from "@shared/edition";

declare global {
  interface Window {
    /** Set by the server in index.html so the first paint knows the edition. */
    __SITE_VERSION__?: string;
  }
}

function initialVersion(): SiteVersion | undefined {
  if (typeof window === "undefined") return undefined;
  return window.__SITE_VERSION__ === "B" || window.__SITE_VERSION__ === "A"
    ? window.__SITE_VERSION__
    : undefined;
}

/**
 * Which edition of the site is live: "A" is the current (3rd Edition) awards,
 * "B" is the non-gospel music awards edition the admin switches to.
 */
export function useSiteVersion() {
  const injected = initialVersion();
  const query = useQuery<{ version: SiteVersion }>({
    queryKey: ["/api/site-mode"],
    queryFn: async () => {
      const res = await fetch("/api/site-mode", { credentials: "include" });
      if (!res.ok) throw new Error("Could not load the site edition");
      return (await res.json()) as { version: SiteVersion };
    },
    ...(injected ? { initialData: { version: injected } } : {}),
    staleTime: injected === "B" ? 0 : 30_000,
  });

  const version: SiteVersion = parseSiteVersion(query.data?.version ?? injected);
  return { version, isVersionB: version === "B", isLoading: query.isLoading };
}

/**
 * The edition the server wrote into this page's HTML. Use it for page-level
 * labels that must render without the live site-mode request (for example the
 * legal pages rendered on their own in tests).
 */
export function usePageSiteVersion(): SiteVersion {
  return parseSiteVersion(initialVersion());
}
