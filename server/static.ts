import express, { type Express } from "express";
import fs from "fs";
import path from "path";
import { getOgOverrideForUrl, applyOgOverride, applyEditionShell } from "./og-tags";
import { getSiteVersion } from "./site-mode";

export function serveStatic(app: Express) {
  const distPath = path.resolve(__dirname, "public");
  if (!fs.existsSync(distPath)) {
    throw new Error(
      `Could not find the build directory: ${distPath}, make sure to build the client first`,
    );
  }

  /**
   * Cache policy, because the default (`max-age=0` for everything) makes every
   * repeat visit re-validate the whole bundle — noticeable on the cheap Android
   * handsets most of this audience uses.
   *
   * Vite fingerprints everything under /assets, so those bytes can never change
   * under a given URL: cache them for a year. Everything else (the app shell,
   * images in /images) keeps a short lifetime and must revalidate, so a new
   * deploy is picked up instead of being shadowed by a stale shell.
   */
  app.use(
    express.static(distPath, {
      // Let the shell handler below answer `/` too, so the edition script is
      // injected there as well as on client-side routes. Assets still come
      // straight from this middleware.
      index: false,
      setHeaders: (res, filePath) => {
        if (filePath.includes(`${path.sep}assets${path.sep}`)) {
          res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
        } else {
          res.setHeader("Cache-Control", "no-cache");
        }
      },
    }),
  );

  // fall through to index.html if the file doesn't exist
  app.use("/{*path}", async (req, res) => {
    try {
      const indexPath = path.resolve(distPath, "index.html");
      let html = await fs.promises.readFile(indexPath, "utf-8");
      // The active edition decides the page title, meta tags and link preview
      // text, so read it before the shell is touched.
      const edition = await getSiteVersion();
      html = applyEditionShell(html, edition);
      const og = await getOgOverrideForUrl(req.originalUrl, edition);
      if (og) html = applyOgOverride(html, og);
      // Tell the app which edition is live before the first paint, so a Version
      // B visitor never sees the Version A page flash (and vice versa).
      html = html.replace(
        "</head>",
        `<script>window.__SITE_VERSION__=${JSON.stringify(edition)}</script></head>`,
      );
      // Always revalidate the shell: it names the current asset hashes.
      res
        .status(200)
        .set({ "Content-Type": "text/html", "Cache-Control": "no-cache" })
        .end(html);
    } catch {
      res.sendFile(path.resolve(distPath, "index.html"));
    }
  });
}
