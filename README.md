# xyz

Personal website [`alexkan.xyz`](https://alexkan.xyz/) built in Rust on
[Cloudflare Workers](https://developers.cloudflare.com/workers/) via
[`workers-rs`](https://github.com/cloudflare/workers-rs).
[Static Assets](https://developers.cloudflare.com/workers/static-assets/)
serves the HTML/images from the edge; an
[R2](https://developers.cloudflare.com/r2/) binding backs the dynamic
`/image` endpoint.

## Layout

- `site/` — the [Astro](https://astro.build/) project that builds `dist/`
  (in `site/` because `src/` is the Worker):
  - `site/pages/` — one `.astro` file per page (`projects.astro` →
    `/projects`), including `404.astro`.
  - `site/layouts/Page.astro` — every page's `<head>`, the shared header
    (`site/components/SiteHeader.astro`) and the scripts every page loads.
    `site/components/ThemeScript.astro` sets the light/dark theme before the
    page paints. The favicon is the screensaver's XYZ logo; `data-light-href`
    and `data-dark-href` on the SVG icon link in `site/layouts/Page.astro`
    pick the light or dark version to match the page's theme.
  - `site/styles/site.css` — styles every page shares: fonts, colors, the
    page column, page transitions. Each page and component keeps its own
    styles in a scoped `<style>` block; Astro inlines a page's CSS into it.
  - `site/content/projects/` — one Markdown file per project on `/projects`;
    the schema is in `site/content.config.ts`.
  - `site/content/writing/` — one Markdown file per post, listed on
    `/writing` (`site/pages/writing.astro`) and rendered by
    `site/pages/writing/[slug].astro` with `site/layouts/Post.astro`.
  - `site/content/case-studies/` — one Markdown file per case study, listed
    under "Case Studies" on `/writing`.
  - `site/scripts/page-navigation.ts` — changes pages without a reload: the
    header stays put and the outgoing page fades out. Used instead of Astro's
    `<ClientRouter />`, which measured 75-360 ms slower per page change and
    blocks clicks during the fade
    ([#35](https://github.com/akan72/xyz/pull/35)). `<main>` sits in a
    `.page-shell` that `site/layouts/Page.astro` renders: the script used to
    add it by moving `<main>`, which reloaded the mingus iframe on every visit.
  - `site/scripts/screensaver.ts` — idle screensaver: the
    `public/assets/xyz-logo/` mark bounces around after 5s without input. Set
    `ENABLED = false` at the top of the file to turn it off.
  - `site/integrations/site-files.ts` — after the pages build, runs
    `tools/site-files/` on them.
- `tools/site-files/` — a Rust program that writes the files made from the
  built pages: a Markdown copy of each one (`/projects.md`, `/index.md`),
  `llms.txt`, `llms-full.txt`, `sitemap.xml` (each page dated by its last git
  commit, plus `/mingus/`, which the mingus Worker serves), `_headers`, and
  each post's PDF. `verify-endpoints`, beside it, checks a running Worker.
- `public/` — images, `favicon.ico`, `robots.txt`, `_redirects` (old URLs,
  like `/ideology` → `/writing/gm`), `_headers` (HSTS, and a year's
  `immutable` cache for the hashed bundles in `/_astro/`), and other static
  files, copied into `dist/` unchanged.
- `site/scripts/` — the browser scripts, in TypeScript. Astro bundles them, except
  three it can't: `theme.ts` and `subway-transition.ts` run inline before the
  page paints, and `subway-vis.ts` keeps its URL, `/assets/subway-vis.js`.
  `site/lib/strip-types.ts` turns those into JavaScript.
- `docs/screensaver/` — design log for the screensaver: screenshots and
  recordings from each iteration. Not deployed.
- `src/lib.rs` — the Worker code. Redirects `www.alexkan.xyz` to the bare
  domain and the asset layer's `/about/` and `/about.html` variants to
  `/about`, all with a 301. Handles `GET /image` (random cig HTML) and
  `GET /cig/{id}` (R2 fetch + stream), adds link-preview tags to pages, and
  serves a page's Markdown copy to requests sent with
  `Accept: text/markdown`. Unmatched paths get `404.html`.
- `workers/vesta/` — the Rust Worker that fetches prices for the Vesta board on
  a schedule. `shared/` is the display it publishes and `src/vesta.rs` reads.
- `src/link_preview.rs` — adds Open Graph / Twitter tags to every HTML page,
  with `https://alexkan.xyz` URLs in production (previews keep their own host).
- `astro.config.ts` — Astro's settings: `site/` in, `dist/` out, one
  `.html` file per page.
- `wrangler.toml` — build command (Astro, then `worker-build`), assets directory, R2 binding, custom
  domain routes, and the `[previews]` block with the bindings PR previews get.
- `scripts/preview-url.sh`, `scripts/delete-preview.sh` — read a PR
  preview's URL and delete it, for the workflows in `.github/workflows/`.
- `Cargo.toml` — `workers-rs` deps; compiled to WASM by `worker-build`.

## Adding a page

Add an `.astro` file to `site/pages/` that wraps its content in the shared
layout, and add it to the header in `site/components/SiteHeader.astro` and
the `routes` in `site/scripts/page-navigation.ts`:

    ---
    import Page from "../layouts/Page.astro";
    ---
    <Page title="Notes | alexkan.xyz" description="Things I've noticed.">
        <h2>Notes</h2>
        ...
    </Page>

    <style>
        /* this page's styles, scoped to it */
    </style>

The build adds it to `llms.txt`, `llms-full.txt`, `sitemap.xml` and its own
Markdown copy, dated by its last git commit. It fails if the title or
description is missing or its URL contains a dot. Pages passed `noindex`
instead of a description (like `404.astro`) are left out.

## Adding a project

Add a Markdown file to `site/content/projects/`, e.g.
`site/content/projects/notes.md`, with the details as frontmatter and a
sentence or two about it as the body:

    ---
    name: notes
    url: https://github.com/akan72/notes
    years:
      kind: since        # (2024-Present); or kind: range with start and end,
      start: 2024        # (2020-2023); or kind: single with year, (2025)
    stack:
      - Rust
      - Cloudflare Workers, R2
    order: 6             # position in the list, smallest first
    ---

    What it does. Links like [this one](https://example.com) open in a new tab.

`media: subway-vis` puts the live istheldown figure under the description.
`media: mingus-3d` frames the mingus map, with a second tab that frames its SQL
playground (`site/components/MingusEmbed.astro`). Both share one square box.
`site/scripts/mingus-tabs.ts` adds the SQL frame, still hidden, when the tab is
first hovered or focused, so DuckDB starts before the click. It never loads with
the page, since DuckDB and the tables are about 14 MB. The frame points at
`/mingus/sql`, not `sql.html`, which redirects there.
`media: pangea-board` frames a Pangea board, random-move bots on the Earth map,
from `pangea.akan72.workers.dev/embed` (`site/components/PangeaEmbed.astro`).
Nothing on it links to the game, which isn't out yet.
`comingSoon: true` in place of `url` shows the name without a link and
"Coming Soon ™️" after the years.
`media: vesta-demo` embeds Vesta's generated offline board preview and text view,
followed by a muted recording of a real board (`public/assets/vesta-board.mp4`).
See [docs/vesta/README.md](docs/vesta/README.md) for regeneration instructions
and the plan for securely serving refreshed market prices in a future update.
`media: repo-history` shows this repo at any commit: a slider picks the commit,
and the file tree sits beside what it changed (`site/components/RepoFigure.astro`,
drawn with Pierre's [`@pierre/trees`](https://github.com/pierrecomputer/pierre)
and [`@pierre/diffs`](https://diffs.com)). The build reads the history from git
(`site/lib/repo-git.ts`) and writes it, with each commit's patch, to
`/repo/xyz/` (`site/pages/repo/xyz/`), so it needs the full clone.
`astro build` fails if an entry doesn't match the schema in
`site/content.config.ts` (an https URL or `comingSoon: true`, a known kind of years with the start
before the end, a non-empty stack), or if two projects share an `order`.

## Writing

Add a `.md` file to `site/content/writing/`. Its filename is
its URL: `site/content/writing/my-post.md` is `/writing/my-post`.

    ---
    title: My post
    description: One sentence, for search results and llms.txt.
    date: 2026-10-07
    draft: true          # remove to publish
    ---

    Opening paragraph. The title and date render above it.

While `draft: true`, the post shows in `npm run dev` (with a Draft marker)
and the build leaves it out entirely. Published posts are listed on
`/writing`, newest first, and get a Markdown copy, an `llms.txt` entry under
"Writing" and a sitemap entry, like every page.

Each post has an "Export as PDF" link. The build typesets the post to
`/writing/my-post.pdf` with [Typst](https://typst.app/) (`tools/site-files/src/pdf/`, a
Rust program with its own `Cargo.lock`; `template.typ` is the look). PDFs are
only ever made at build time, so no request can start one, and they are served
as static assets without invoking the Worker (`run_worker_first` in
`wrangler.toml`). The first build compiles Typst, which takes several minutes;
later ones reuse it, and CI caches the finished program. HTML the program can't typeset, like an interactive
figure, fails the build: teach `tools/site-files/src/pdf/markup.rs` about it.
Animated images show their last frame. `npm run dev` doesn't make PDFs, so the
link is a 404 there.

A post that needs a component, such as an interactive figure, needs MDX: add
Astro's `@astrojs/mdx` integration back and `mdx` to the pattern in
`site/content.config.ts`.

Case studies published elsewhere are listed under "Case Studies" on
`/writing`, newest first, each linking out to the original. Add one as a
Markdown file in `site/content/case-studies/` with only frontmatter:

    ---
    title: Dagster for Crypto Data
    publisher: Dagster
    url: https://dagster.io/customers/artemis-case-study
    date: 2024-07-29
    ---

Writing is in the header. The `/writing` list changes pages like the others;
posts load as full pages, so any scripts in them (like an interactive
figure's) run.

## Agent readiness

Agent readiness must not change how the visible pages look. The homepage and
`/contact` carry agents' context in their meta description and JSON-LD only;
`/about` and `/privacy`, which no visible page links to, each contain at least
500 characters of paragraph text in raw HTML. Markdown copies, `llms.txt`,
`llms-full.txt` and sitemap derive from each page's content.
`public/agent-instructions.md` explains when and how agents should use the
site, linked from `llms.txt` in the [published format](https://llmstxt.org/).

Read requests for missing pages or files get HTTP 404 with an explanatory
Markdown body when `Accept: text/markdown` is preferred. Both error
representations include `Vary: Accept`. All paths enter the Worker for this
negotiation; static file bodies and headers still come from ASSETS. This
adds Worker invocations for static files compared with the previous routing.

To verify every page, generated file, asset, and error response against the
actual local Worker (after `npm run build`):

```sh
wrangler r2 object put cigawrette-packs/cig-collection/1.jpg --file public/assets/cig.jpg --local
wrangler dev --local
# In another terminal:
cargo run --release --manifest-path tools/site-files/Cargo.toml --bin verify-endpoints -- http://127.0.0.1:8787 --cig-id=1
```

CI runs these HTTP checks without Cloudflare credentials before deployment.
After deployment, build `dist/` from the deployed commit and run:

```sh
cargo run --release --manifest-path tools/site-files/Cargo.toml --bin verify-endpoints -- https://alexkan.xyz --cig-id=1
curl -sS -L -i -H 'Accept: text/markdown' https://alexkan.xyz/__ora-404-probe-1kjbbxuq
```

The missing URL must finish with HTTP 404, `Content-Type: text/markdown`,
and explanatory Markdown linking to the site guide or sitemap. Status
alone does not verify negotiation. Search placement needs search-console
access to submit the sitemap and request indexing after deployment. Public
profile links and independent mentions should point to `https://alexkan.xyz/`;
rankings and editorial links cannot be guaranteed by a code change.

## Tests

    npm ci
    npm run check   # type-check site/ against the content collections
    npm run build   # build dist/; fails on a bad page or project
    npm test        # unit tests, then checks on the built dist/
    python3 -m unittest discover -s scripts   # Worker Preview workflow tests

## Local dev

Prerequisites:

    rustup target add wasm32-unknown-unknown
    cargo install worker-build
    npm ci   # includes the pinned wrangler; run it with npx wrangler

Run against the real R2 bucket:

    wrangler dev --remote

The build (and `dist/`) reruns when `src/`, `public/` or `site/` change.
For faster page edits without the Worker, run `npm run dev`. It starts on
http://localhost:4321, or the next free port if that's taken (it's allowed to
run alongside another dev server; Astro prints the URL).

Open http://localhost:8787

## Deploy

Pushes to `master` deploy via GitHub Actions
(`.github/workflows/deploy.yml`). The deploy job never builds: it ships the
`dist/` and `build/` that the endpoint checks ran against, with
`wrangler.prebuilt.toml` (`wrangler.toml` without `[build]`, written by
`scripts/no-build-config.sh`), so no Astro, Cargo or other dependency code
runs next to the Cloudflare token. wrangler is an exact devDependency, and
`.npmrc` turns off dependency install scripts. To deploy manually:

    wrangler deploy

The preview workflow deploys each eligible PR as a
[Worker Preview](https://developers.cloudflare.com/workers/previews/)
of the `xyz` Worker with `wrangler preview --name pr-<N>` and comments its URL
(`https://pr-<N>-xyz.<subdomain>.workers.dev`) on the PR. Previews use
`wrangler.toml` too: they never get its custom-domain routes, and they
inherit none of its bindings, so its `[previews]` block declares them again
(`scripts/test_previews.py` checks it). A preview only gets a URL while
Preview URLs are on for the Worker (`preview_urls = true`, which production
deploys apply). `.github/workflows/pr-preview.yml` deploys the preview after
CI passes on a same-repo PR targeting the default branch.
`.github/workflows/pr-preview-cleanup.yml` deletes it when the PR closes.
Both use the default branch's copies of the workflow, `wrangler.toml` and
the scripts. The preview workflow downloads and deploys the artifact from
the PR's credential-free CI run.

First-time setup:

1. Set `bucket_name` under `[[r2_buckets]]` in `wrangler.toml` to the
   production bucket and under `[[previews.r2_buckets]]` to a separate
   preview bucket with the required assets. Preview Worker code runs with
   the preview bindings and can write to its bucket.
2. `wrangler login` (or set `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`).
3. Create a GitHub environment named `cloudflare` whose deployment branches
   are limited to `master`, and add `CLOUDFLARE_API_TOKEN`,
   `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_EMAIL` as environment secrets.
   Remove all three repo-level copies before merging because PR workflows
   can read them. Set `CLOUDFLARE_EMAIL` to the email of the Cloudflare
   account that owns the token. Every credentialed step requires that value
   so GitHub can mask the email Wrangler prints in public Actions logs.
4. Add your custom domain to Clodufalre.

## Generate Favicons

Renders the favicons and `apple-touch-icon.png` from
`public/assets/xyz-logo/xyz-currentcolor.svg`:

    uv run scripts/favicon.py

## Link Previews

Every HTML page gets link-preview tags (iMessage, Slack, Discord, etc.)
from the Worker: `og:title` from the page's `<title>`, `og:description`
from its `<meta name="description">`, and the default card
`public/assets/og.jpg`. New pages need nothing extra.

To override a default on one page, declare that tag in the page's
`<Fragment slot="head">`; root-relative paths are fine:

    <meta property="og:image" content="/assets/other-card.jpg">

Regenerate the default card (uses macOS system Georgia):

    uv run --with pillow python scripts/og.py          # add --dark for the dark card

## Inspiration

- [Tom Schmidt's Website](https://github.com/tomhschmidt/PersonalWebsite)
- [Artur Sapek's Website](https://github.com/artursapek/isometric-cubes/blob/main/artcx/src/main.rs)
- [0xichigo's Website](https://github.com/0xIchigo/0xIchigo-Website/tree/main)
