import { Page, Route } from '@playwright/test';
import * as fs from 'node:fs';
import * as path from 'node:path';

const ASSETS = path.join(__dirname, '..', '..', 'src/resources/inscription-assets');

/**
 * Serves /resources/inscription-assets/ the way ordpool.space does, for suites
 * that run against the Angular dev server. The inscription previews load their
 * stylesheets and module scripts from there inside a sandboxed iframe, whose
 * origin is `null`: every one of these requests is cross-origin, and the
 * browser runs a module script only when the answer carries
 * Access-Control-Allow-Origin. Cloudflare Pages sends it, the dev server does
 * not. Only for headless runs: in a headed browser the requests of a sandboxed
 * `srcdoc` iframe do not reach `page.route`, there the server itself has to
 * send the header. The files come from the directory the build ships.
 */
export async function serveInscriptionAssets(page: Page): Promise<void> {
  await page.route(/\/resources\/inscription-assets\/[^/?]+$/, (route: Route) => {
    const file = path.join(ASSETS, path.basename(new URL(route.request().url()).pathname));
    return route.fulfill({
      status: 200,
      contentType: file.endsWith('.css') ? 'text/css' : 'application/javascript',
      headers: { 'access-control-allow-origin': '*' },
      body: fs.readFileSync(file),
    });
  });
}
