# Vite and React Router build the screens, not Next.js

Since the move to Cloudflare ([ADR-0007](0007-cloudflare-worker-d1.md)) Next.js only wrote five static pages and switched between them; its server, API routes and image or font tools were unused. We replaced it with Vite (the build) and React Router (which screen is open, Back and Forward), because they do just those two jobs and the code that uses them fits in a few short files. Nothing people see was meant to change.

- **Every screen still has its own HTML file.** `npm run build` builds the app, then `src/prerender.tsx` writes `out/<screen>.html` with the menu and loading skeleton already in it (Settings loads nothing, so its file holds the finished screen). Opening `/expenses` directly works without a Cloudflare fallback rule, an unknown address is still a 404, and a slow phone sees the skeleton instead of a blank page.
- **React Router's data router** (`createBrowserRouter`), because `useBlocker` only works there. It stops Back, Forward and links while numbers are unsaved (`src/lib/unsaved-guard.ts`). It does not cover refresh or closing the tab, so each screen keeps its `beforeunload` handler.
- **Scrolling:** the browser restores it on Back and Forward, but only as far down as the skeleton reaches, so a long Daily Sheet can land higher. Next.js did the same. `src/routes.tsx` only scrolls up when a newly opened screen would start above the visible part, as Next.js did. The skeleton has `overflow-anchor: none`, or a refresh in English would land lower when its text switches from Chinese.

## Considered Options

- Keep Next.js: rejected, most of it was unused and its page-change internals had to be worked around for the unsaved-numbers warning (about 180 lines, now about 45).
- One `index.html` for all addresses (`not_found_handling: "single-page-application"`): rejected, first load would be blank until the JavaScript arrives, and wrong addresses would open the app.
- React Router's framework mode, which can write the HTML files itself: rejected, it adds its own build plugin, conventions and packages to replace an 11-line script.

## Consequences

- All screens are one JavaScript file: a little less to download on the first visit than before, and nothing more when changing screens.
- React Router 8 needs Node 22.22 or newer. `.nvmrc` says 22, which resolves to a newer version in CI.
- Vite stays on major version 7 while vitest 3 needs it.
