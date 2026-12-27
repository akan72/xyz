// Checks the built site in dist/. Run after `npm run build`: npm test
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { describe, test } from "node:test";
import { parse } from "node-html-parser";
import { markdownToHtml } from "satteri";
import { lastUpdated } from "../site/lib/last-updated.ts";
import { markdownImages } from "../site/lib/markdown-images.ts";

const SITE_URL = "https://alexkan.xyz";
// Where a page's Markdown copy lives, as in tools/site-files
const markdownPath = (path: string) => (path.endsWith("/") ? `${path}index.md` : `${path}.md`);
const pagePath = (file: string) => (file === "index.html" ? "/" : "/" + file.replace(/\.html$/, ""));
const frontmatter = (file: string) => readFileSync(file, "utf8").split(/^---$/m)[1] ?? "";

const dist = (name: string) => readFileSync(`dist/${name}`, "utf8");
assert.ok(existsSync("dist/index.html"), "build the site first: npm run build");

const htmlFiles = readdirSync("dist", { recursive: true, encoding: "utf8" })
    .filter((f) => f.endsWith(".html") && f !== "terminal-embed.html").sort();
const doc = (file: string) => parse(dist(file));
const indexable = htmlFiles.filter((f) => !doc(f).querySelector('meta[name="robots"][content*="noindex"]'));

describe("agent readiness", () => {
    test("the build exposes content guidance without the removed API and MCP discovery files", () => {
        for (const file of ["docs.html", "docs.md", "openapi.json", "agent-catalog.json"]) {
            assert.ok(!existsSync(`dist/${file}`), file);
        }
        assert.equal(doc("index.html").querySelector('link[rel="service-desc"]'), null);
        assert.ok(!dist("llms.txt").includes("openapi.json"));
        assert.ok(!dist("agent-instructions.md").includes("Streamable HTTP"));
    });

    // Agent-facing prose lives on /about and /privacy, not the homepage
    test("index.html has no added paragraph text", () => {
        assert.equal(doc("index.html").querySelectorAll("main p").length, 0);
    });

    for (const file of ["about.html", "privacy.html"]) {
        test(`${file} has substantive static content and sequential headings`, () => {
            const page = doc(file);
            page.querySelectorAll("script, style, [hidden], [aria-hidden=true]").forEach(el => el.remove());
            const paragraphs = page.querySelectorAll("main p").map(el => el.text.replace(/\s+/g, " ").trim()).join(" ");
            assert.ok(paragraphs.length >= 500, `${file}: ${paragraphs.length} characters`);
            assert.equal(page.querySelectorAll("h1").length, 1);
            let previous = 0;
            for (const heading of page.querySelectorAll("h1, h2, h3, h4, h5, h6")) {
                const level = Number(heading.tagName.slice(1));
                assert.ok(level <= previous + 1, heading.text);
                previous = level;
            }
            assert.ok(dist(markdownPath(pagePath(file)).slice(1)).length >= 500);
        });
    }

    test("the homepage names Alex Kan and links his verified profiles in structured metadata", () => {
        const page = doc("index.html");
        assert.match(page.querySelector('meta[name="description"]')!.getAttribute("content")!, /Alex Kan/);
        const graph = JSON.parse(page.querySelector('script[type="application/ld+json"]')!.text)["@graph"];
        const person = graph.find((el: { "@type": string }) => el["@type"] === "ProfilePage").mainEntity;
        assert.equal(person.name, "Alex Kan");
        assert.equal(person.alternateName, "alexkan");
        assert.deepEqual(person.sameAs, ["https://github.com/akan72", "https://www.linkedin.com/in/alexanderkan/"]);
    });

    test("llms.txt uses file lists and every discovery link resolves to a built file", () => {
        const text = dist("llms.txt");
        const externalWriting = doc("writing.html").querySelectorAll(".case-studies a").map((a) => a.getAttribute("href")!);
        assert.ok(text.startsWith("# alexkan.xyz\n\n> "));
        assert.ok(text.includes("## When to use this"));
        for (const section of text.split(/^## .+\n/m).slice(1)) {
            const lines = section.split("\n").filter(line => line.trim());
            assert.ok(lines.length);
            for (const line of lines) {
                assert.match(line, /^- \[.+\]\(https:\/\/[^)]+\)(: .+)?$/);
                const url = new URL(line.match(/\]\(([^)]+)\)/)![1]);
                if (url.origin === SITE_URL) assert.ok(existsSync(`dist${url.pathname}`), url.href);
                else assert.ok(externalWriting.includes(url.href), url.href);
            }
        }
        const guide = dist("agent-instructions.md");
        assert.ok(guide.includes("## When to use this"));
        assert.ok(guide.includes("Accept: text/markdown"));
        assert.ok(guide.includes("Cite the canonical HTML page"));
        for (const path of ["about", "contact", "privacy"]) {
            assert.ok(text.includes(`https://alexkan.xyz/${path}.md`));
            assert.ok(dist("llms-full.txt").includes(`Source: https://alexkan.xyz/${path}`));
        }
    });
});

describe("section subtext", () => {
    for (const [page, heading, copy] of [
        ["work", "main > h1", "My work"],
        ["writing", "main > h1", "Some of my technical writing"],
        ["writing", ".case-studies > h2", "Interviews that I’ve done"],
        ["contact", "main > h1", "How to reach me!"],
        ["projects", "main > h1", "Selected personal projects from over the years with demos"],
    ]) {
        test(`${page}: ${heading} is followed by subtext in HTML and the Markdown copy includes it`, () => {
            assert.equal(doc(`${page}.html`).querySelector(`${heading} + p`)?.text, copy);
            assert.ok(dist(`${page}.md`).split("\n").includes(copy));
        });
    }
});

describe("/contact email reveal", () => {
    test("lists contact methods in order in HTML and Markdown", () => {
        const items = doc("contact.html").querySelectorAll("main li");
        assert.deepEqual(items.map((item) => item.querySelector("a, [data-email-reveal]")?.text), [
            "Twitter", "LinkedIn", "GitHub", "Reveal Email Address", "PGP",
        ]);
        const { html } = markdownToHtml(dist("contact.md"));
        assert.deepEqual(parse(html).querySelectorAll("li").map((item) => item.text.trim()), [
            "Twitter", "LinkedIn", "GitHub", "Email — enable JavaScript to reveal the address.", "PGP",
        ]);
    });

    test("offers a reveal button and keeps the decoded mail link out of initial markup", () => {
        const row = doc("contact.html").querySelector("[data-email-contact]")!;
        assert.equal(row.querySelector("button[data-email-reveal]")?.text, "Reveal Email Address");
        assert.equal(row.querySelector('a[href^="mailto:"]'), null);
        assert.equal(Buffer.from(row.getAttribute("data-email-code")!, "base64").toString(), "me@alexkan.xyz");
        assert.ok(row.querySelector("noscript")?.text.includes("enable JavaScript"));
    });

    test("the build preserves obfuscation in HTML, JavaScript, machine-readable copies and commit patches", () => {
        const files = ["contact.html", "contact.md", "llms-full.txt", ...readdirSync("dist/_astro")
            .filter(file => file.endsWith(".js")).map(file => `_astro/${file}`),
            ...readdirSync("dist/repo/xyz").map(file => `repo/xyz/${file}`)];
        for (const file of files) assert.ok(!dist(file).includes("me@alexkan.xyz"), `${file} exposes the address`);
    });
});

describe("every page", () => {
    test("covers the site's pages, with only 404 left out of the index", () => {
        for (const page of ["404.html", "contact.html", "index.html", "projects.html", "work.html", "writing.html"]) assert.ok(htmlFiles.includes(page), page);
        assert.deepEqual(htmlFiles.filter((f) => !indexable.includes(f)), ["404.html"]);
    });

    for (const file of htmlFiles) {
        test(`${file} sets the theme before paint, inlines its CSS, and shares the header`, () => {
            const page = doc(file);
            const head = page.querySelector("head")!;
            // theme.ts is the first script, inline and blocking
            const first = head.querySelector("script")!;
            assert.ok(!first.getAttribute("src") && !first.getAttribute("type") && first.text.includes("data-theme-toggle"));
            // Astro inlines the CSS: no stylesheet requests
            assert.equal(head.querySelectorAll('link[rel="stylesheet"]').length, 0);
            assert.ok(head.querySelectorAll("style").some((s) => s.text.includes("scrollbar-gutter")));
            const headers = page.querySelectorAll("header");
            assert.equal(headers.length, 1);
            const links = headers[0].querySelectorAll("a").map((a) => [a.text, a.getAttribute("href")]);
            assert.deepEqual(links, [["Main", "/"], ["Work", "/work"], ["Projects", "/projects"], ["Writing", "/writing"], ["Contact", "/contact"]]);
            const current = headers[0].querySelectorAll('[aria-current="page"]').map((a) => a.getAttribute("href"));
            // The page's own link is marked (a post marks Writing); 404 has none
            const path = pagePath(file);
            assert.deepEqual(current, links.map(([, href]) => href).filter((href) => href === path || (href !== "/" && path.startsWith(`${href}/`))));
        });

        test(`${file} uses the XYZ logo favicon that follows the theme`, () => {
            const icons = doc(file).querySelectorAll('head link[rel="icon"]');
            assert.deepEqual(icons.map((l) => l.getAttribute("href")), ["/assets/favicon.ico", "/assets/favicon-light.svg"]);
            const svg = icons[1];
            assert.equal(svg.getAttribute("data-light-href"), "/assets/favicon-light.svg");
            assert.equal(svg.getAttribute("data-dark-href"), "/assets/favicon-dark.svg");
            for (const href of icons.map((l) => l.getAttribute("href")!).concat(svg.getAttribute("data-dark-href")!)) assert.ok(existsSync(`dist${href}`), href);
            // Browsers and crawlers fetch /favicon.ico on their own: same icon
            assert.ok(readFileSync("dist/favicon.ico").equals(readFileSync("dist/assets/favicon.ico")));
        });
    }

    test("only the homepage shows the month of the latest commit, at the end of <main>", () => {
        for (const file of htmlFiles) {
            const footers = doc(file).querySelectorAll("footer");
            if (file !== "index.html") {
                assert.equal(footers.length, 0, file);
                continue;
            }
            assert.equal(footers.length, 1);
            assert.equal(footers[0].parentNode?.tagName, "MAIN");
            assert.equal(footers[0].text.trim(), `Last updated ${lastUpdated()}`);
        }
        // index.md dates the page in its Source line instead
        assert.ok(!dist("index.md").includes("Last updated"));
    });
});

test("the terminal mounts from its page script on /terminal and /projects, and the embed has no site shell", () => {
    const page = doc("terminal.html");
    assert.equal(page.querySelector(".terminal-figure button")?.text, "Start the terminal");
    assert.equal(page.querySelector(".keyboard-hint"), null);
    assert.equal(page.querySelector("iframe"), null);
    assert.ok(page.querySelector(".terminal-figure")?.hasAttribute("data-autostart"));
    assert.equal(page.querySelector(".terminal-figure")?.getAttribute("data-autostart"), "immediate");
    const projects = doc("projects.html").querySelector(".terminal-figure");
    assert.equal(projects?.querySelector("button")?.text, "Start the terminal");
    assert.equal(projects?.getAttribute("data-autostart"), "nearby");
    for (const file of htmlFiles.filter(file => file !== "terminal.html")) {
        assert.doesNotMatch(dist(file), /\/terminal-(?:embed|assets\/)/, file);
    }
    const embed = doc("terminal-embed.html");
    const count = "terminal-assets/state/count.json";
    const expected = existsSync(`dist/${count}`) ? dist(count).trim() : undefined;
    for (const figure of [page.querySelector(".terminal-figure"), projects, embed.querySelector(".terminal-figure")]) {
        assert.equal(figure?.getAttribute("data-state-parts"), expected);
    }
    assert.equal(embed.querySelector("header"), null);
    assert.equal(embed.querySelectorAll("script").length, 1);
    assert.equal(embed.querySelector('meta[name="robots"]')?.getAttribute("content"), "noindex");
    assert.equal(embed.querySelector('[role="status"]')?.text, "Loading the terminal…");
    assert.ok(!existsSync("dist/terminal-embed.md"));
});

describe("machine-readable files", () => {
    const sitemap = dist("sitemap.xml");
    const llms = dist("llms.txt");

    test("the sitemap includes the two canonical Mingus pages", () => {
        assert.deepEqual(sitemap.match(/<loc>https:\/\/alexkan\.xyz\/mingus[^<]*<\/loc>/g), [
            `<loc>${SITE_URL}/mingus/</loc>`,
            `<loc>${SITE_URL}/mingus/sql</loc>`,
        ]);
    });

    for (const file of indexable) {
        const path = pagePath(file);
        test(`${path} is in the sitemap and llms.txt, with a Markdown copy its <head> points to`, () => {
            assert.ok(sitemap.includes(`<loc>${SITE_URL}${path}</loc>`));
            assert.ok(llms.includes(`](${SITE_URL}${markdownPath(path)}): `));
            assert.ok(dist(markdownPath(path).slice(1)).startsWith("# "));
            const page = doc(file);
            assert.equal(page.querySelector('link[rel="canonical"]')?.getAttribute("href"), SITE_URL + path);
            assert.equal(page.querySelector('link[rel="alternate"][type="text/markdown"]')?.getAttribute("href"), markdownPath(path));
            assert.equal(page.querySelector('link[rel="describedby"]')?.getAttribute("href"), "/llms.txt");
            assert.ok(dist("_headers").includes(`${markdownPath(path)}\n  Link: <${SITE_URL}${path}>; rel="canonical"`));
        });
    }

    test("the 404 page is left out", () => {
        assert.ok(!existsSync("dist/404.md"));
        assert.ok(!sitemap.includes("/404"));
        assert.ok(!llms.includes("/404"));
        assert.equal(doc("404.html").querySelector('link[rel="canonical"]'), null);
    });
});

describe("/projects", () => {
    const main = doc("projects.html").querySelector("main")!;
    const items = main.querySelectorAll("li");

    test("lists every project in site/content/projects/", () => {
        assert.equal(items.length, readdirSync("site/content/projects").filter((f) => f.endsWith(".md")).length);
    });

    test("every project shows its years, a description and its stack", () => {
        for (const li of items) {
            const name = li.querySelector("a, .name")!.text;
            assert.match(li.querySelector(".years")?.text ?? "", /^\((\d{4})(-(\d{4}|Present))?\)$/, name);
            assert.equal(li.querySelectorAll("p:not([class])").length, 1, name);
            assert.ok(li.querySelector(".meta")?.text.trim(), `${name}: missing its stack line`);
        }
    });

    test("pangea is coming soon, with no link to the game", () => {
        const li = items.find((li) => li.querySelector(".name")?.text === "pangea")!;
        assert.equal(li.querySelector(".soon")?.text, "Coming Soon ™️");
        assert.equal(li.querySelectorAll("a").length, 0);
        assert.ok(li.querySelector('iframe[src="https://pangea.akan72.workers.dev/embed"]'));
    });

    test("links in descriptions open in a new tab", () => {
        const link = main.querySelector('a[href="https://opensea.io/collection/cigawrettepacks"]');
        assert.equal(link?.getAttribute("target"), "_blank");
    });

    test("the live istheldown figure and its loaders are on the page", () => {
        const html = dist("projects.html");
        for (const id of ["subway-vis-caption", "subway-vis", "subway-map"]) assert.ok(main.querySelector(`#${id}`), id);
        assert.ok(!html.includes("wss://istheldown.com/ws?systems=subway&alerts=subway"));
        assert.ok(html.includes('<script src="/assets/subway-vis.js" defer></script>'));
        assert.ok(!html.includes('href="https://cdn.jsdelivr.net/npm/hydra-synth@1.4.0/dist/hydra-synth.js"'));
    });

    // sql.html answers with a redirect to sql, an extra round trip before DuckDB starts
    test("the mingus SQL tab frames /mingus/sql directly", () => {
        assert.equal(main.querySelector("#mingus-panel-sql")?.getAttribute("data-src"), "https://alexkan.xyz/mingus/sql?embed");
        assert.ok(!dist("projects.html").includes("sql.html"));
    });

    test("the xyz repo figure opens at the Cloudflare migration, with a patch for every commit", () => {
        const { commits } = JSON.parse(dist("repo/xyz/history.json")) as { commits: { sha: string }[] };
        const figure = main.querySelector(".repo-figure");
        const slider = figure?.querySelector(".commit-slider");
        assert.equal(slider?.getAttribute("max"), String(commits.length - 1));
        assert.equal(commits[Number(slider?.getAttribute("value"))].sha.slice(0, 7), "157e55a");
        assert.equal(figure?.querySelector(".commit code")?.text, "157e55a");
        assert.ok(figure?.querySelector("file-tree-container"), "the tree is rendered at build time");
        assert.ok(figure?.querySelector('.tree > input[type="search"][aria-label]'));
        for (const { sha } of commits) assert.ok(existsSync(`dist/repo/xyz/${sha}.patch`), sha);
    });

    test("the Vestaboard sample is named as a whole, not on individual chips", () => {
        const board = main.querySelector('.vesta-preview .board[role="img"]')!;
        assert.ok(board.getAttribute("aria-label")?.includes("BTC"));
        assert.equal(board.querySelectorAll(".tile.chip[aria-label]").length, 0);
    });

    test("embeds and offscreen media are configured for fast loading", () => {
        const page = doc("projects.html");
        assert.ok(page.querySelector('link[rel="preconnect"][href="https://pangea.akan72.workers.dev"]'));
        const mapPanel = main.querySelector("#mingus-panel-map");
        assert.ok(mapPanel?.querySelector(".loading"));
        assert.equal(mapPanel?.getAttribute("data-src"), "https://alexkan.xyz/mingus/?embed");
        assert.equal(mapPanel?.querySelector("iframe"), null);
        assert.equal(main.querySelector("#cig")?.getAttribute("loading"), "lazy");
        const video = main.querySelector("video.recording");
        assert.equal(video?.getAttribute("preload"), "none");
        assert.ok(video?.hasAttribute("data-autoplay-visible"));
        assert.equal(video?.hasAttribute("autoplay"), false);
    });
});

describe("caching headers", () => {
    test("_headers caches static assets, favicon, and commit patches", () => {
        const headers = dist("_headers");
        assert.match(headers, /^\/assets\/\*\n  Cache-Control: public, max-age=86400, stale-while-revalidate=604800$/m);
        assert.match(headers, /^\/favicon\.ico\n  Cache-Control: public, max-age=86400, stale-while-revalidate=604800$/m);
        assert.match(headers, /^\/repo\/xyz\/\*\.patch\n  Cache-Control: public, max-age=31536000, immutable$/m);
        assert.ok(!headers.includes("/repo/xyz/history.json"));
    });
});

describe("/writing", () => {
    const sources = readdirSync("site/content/writing").filter((f) => /\.md$/.test(f));
    const published = sources.filter((f) => !/^draft:\s*true\s*$/m.test(frontmatter(`site/content/writing/${f}`)));

    test("builds a page and a Markdown copy for every published post, and none for drafts", () => {
        for (const file of sources) {
            const slug = file.replace(/\.md$/, "");
            const built = existsSync(`dist/writing/${slug}.html`);
            assert.equal(built, published.includes(file), `${file}: ${built ? "built" : "not built"}`);
            assert.equal(existsSync(`dist/writing/${slug}.md`), built);
        }
    });

    test("every published post links to its PDF, which is left out of the Markdown", () => {
        for (const file of published) {
            const slug = `writing/${file.replace(/\.md$/, "")}`;
            const link = doc(`${slug}.html`).querySelector("article a[download]");
            assert.equal(link?.text, "Export as PDF", file);
            assert.equal(link?.getAttribute("href"), `/${slug}.pdf`, file);
            assert.equal(readFileSync(`dist/${slug}.pdf`).subarray(0, 5).toString(), "%PDF-", file);
            assert.ok(!dist(`${slug}.md`).includes("Export as PDF"), file);
            assert.ok(dist("_headers").includes(`/${slug}.pdf\n  Link: <${SITE_URL}/${slug}>; rel="canonical"`), file);
        }
    });

    test("every published post has a complete Markdown copy that agents can find", () => {
        // Letters and digits only, so Markdown's own characters don't count
        const words = (text: string): string[] => text.match(/[\p{L}\p{N}]+/gu) ?? [];
        for (const file of published) {
            const slug = `writing/${file.replace(/\.md$/, "")}`;
            const page = doc(`${slug}.html`);
            const copy = dist(`${slug}.md`);
            const article = page.querySelector("article")!;
            article.querySelectorAll("h1, script, style, [data-post-contents], a[download]").forEach((el) => el.remove());
            const inCopy = words(copy);
            let at = 0;
            // Each piece of text in turn, so a word that is missing or out of order fails
            for (const word of words(article.structuredText)) {
                const next = inCopy.indexOf(word, at);
                assert.notEqual(next, -1, `${slug}.md is missing "${word}"`);
                at = next + 1;
            }
            for (const table of article.querySelectorAll("table")) {
                const rows = table.querySelectorAll("tr").map((row) => row.querySelectorAll("th, td").map((cell) => words(cell.text).join(" ")));
                const lines = copy.split("\n").filter((line) => /^\s*\|/.test(line)).map((line) => words(line).join(" "));
                for (const row of rows) assert.ok(lines.includes(row.join(" ")), `${slug}.md has no row ${row.join(" | ")}`);
            }
            assert.equal(copy.match(/!\[/g)?.length ?? 0, article.querySelectorAll("img").length, `${slug}.md images`);
            assert.equal(page.querySelector('link[rel="alternate"][type="text/markdown"]')?.getAttribute("href"), `/${slug}.md`);
            assert.ok(dist("llms.txt").includes(`](${SITE_URL}/${slug}.md)`), `llms.txt has no ${slug}`);
            assert.ok(dist("llms-full.txt").includes(copy.replace(/\nAll pages: .*/, "")), `llms-full.txt has no ${slug}`);
        }
        for (const link of doc("writing.html").querySelectorAll(".case-studies a")) {
            assert.ok(dist("llms.txt").includes(`](${link.getAttribute("href")})`), `llms.txt has no ${link.text}`);
        }
    });

    test("the index links every published post", () => {
        const links = doc("writing.html").querySelectorAll("main li a").filter((a) => !a.closest(".case-studies")).map((a) => a.getAttribute("href"));
        assert.deepEqual(links.sort(), published.map((f) => `/writing/${f.replace(/\.md$/, "")}`).sort());
    });

    test("the desktop and compact contents link to the post's headings without duplicating them in Markdown", () => {
        for (const file of published) {
            const slug = `writing/${file.replace(/\.md$/, "")}`;
            const page = doc(`${slug}.html`);
            const headings = page.querySelectorAll("article h2, article h3");
            const menus = page.querySelectorAll("[data-post-contents]");
            assert.equal(menus.length, headings.length ? 2 : 0, file);
            if (headings.length) {
                const compact = page.querySelector("details[data-post-contents]");
                assert.ok(compact, file);
                assert.ok(!compact.hasAttribute("open"), file);
            }
            for (const menu of menus) {
                const links = menu.querySelectorAll('nav[aria-label="Contents"] a');
                assert.deepEqual(links.map((link) => [decodeURIComponent(link.getAttribute("href") ?? ""), link.text]), headings.map((heading) => {
                    const id = heading.getAttribute("id");
                    assert.ok(id, heading.text);
                    return [`#${id}`, heading.text];
                }), file);
            }
            const markdown = dist(`${slug}.md`);
            assert.ok(!markdown.includes(`](${SITE_URL}/${slug}#`), file);
            assert.ok(!dist("llms-full.txt").includes(`](${SITE_URL}/${slug}#`), file);
        }
    });

    test("Case Studies links every case study where it was published, newest first", () => {
        const studies = readdirSync("site/content/case-studies").filter((f) => f.endsWith(".md")).map((f) => {
            const fm = frontmatter(`site/content/case-studies/${f}`);
            return { url: fm.match(/^url:\s*(\S+)$/m)![1], date: fm.match(/^date:\s*(\S+)$/m)![1] };
        }).sort((a, b) => b.date.localeCompare(a.date));
        const section = doc("writing.html").querySelector("main .case-studies")!;
        assert.equal(section.querySelector("h2")!.text, "Case Studies");
        assert.deepEqual(section.querySelectorAll("li a").map((a) => a.getAttribute("href")), studies.map((s) => s.url));
        assert.deepEqual(section.querySelectorAll("li time").map((t) => t.getAttribute("datetime")), studies.map((s) => s.date));
    });

    test("the Software Factory post shares its cover as a published article", () => {
        const page = doc("writing/workin-at-the-software-factory.html");
        const imagePath = page.querySelector("article img")!.getAttribute("src")!;
        assert.ok(existsSync(`dist${imagePath}`), imagePath);
        const image = SITE_URL + imagePath;
        const date = page.querySelector("time")!.getAttribute("datetime");
        assert.equal(page.querySelector('meta[property="og:type"]')?.getAttribute("content"), "article");
        assert.equal(page.querySelector('meta[property="article:published_time"]')?.getAttribute("content"), date);
        assert.equal(page.querySelector('meta[property="og:image"]')?.getAttribute("content"), image);
        assert.equal(page.querySelector('meta[name="twitter:image"]')?.getAttribute("content"), image);
        const data = JSON.parse(page.querySelector('script[type="application/ld+json"]')!.text);
        assert.equal(data["@type"], "BlogPosting");
        assert.equal(data.image, image);
        assert.equal(data.datePublished, date);
    });

    test("posts without a cover leave the image to the Worker's default card", () => {
        const page = doc("writing/gm.html");
        assert.equal(page.querySelector('meta[property="og:type"]')?.getAttribute("content"), "article");
        assert.equal(page.querySelector('meta[property="og:image"], meta[name="twitter:image"]'), null);
        assert.equal(JSON.parse(page.querySelector('script[type="application/ld+json"]')!.text).image, undefined);
    });

    test("long post images below the cover are lazy-loaded", () => {
        const images = doc("writing/workin-at-the-software-factory.html").querySelectorAll("article img");
        assert.ok(images.length > 1);
        for (const img of images) {
            assert.equal(img.getAttribute("decoding"), "async");
            const isCover = img.getAttribute("src")?.endsWith("/cover.jpg");
            assert.equal(img.getAttribute("loading"), isCover ? undefined : "lazy");
        }
    });

    test("the Software Factory post uses sized WebP images and keeps its JPEG cover", () => {
        const slug = "writing/workin-at-the-software-factory";
        const markdown = dist(`${slug}.md`);
        const images = doc(`${slug}.html`).querySelectorAll("article img");
        for (const [index, img] of images.entries()) {
            const src = img.getAttribute("src")!;
            assert.match(src, index === 0 ? /\/cover\.jpg$/ : /\.webp$/);
            assert.ok(existsSync(`dist${src}`), src);
            assert.ok(markdown.includes(`](${SITE_URL}${src})`), src);
            assert.match(img.getAttribute("width") ?? "", /^[1-9]\d*$/, src);
            assert.match(img.getAttribute("height") ?? "", /^[1-9]\d*$/, src);
        }
        const animation = images.find((img) => img.getAttribute("src")?.endsWith("/art-vs-artrange-v6.webp"));
        assert.equal(animation?.getAttribute("width"), "1200");
        assert.equal(animation?.getAttribute("height"), "460");
    });

    test("the Markdown image plugin skips missing files and external URLs when sizing", async () => {
        const { html } = await markdownToHtml(
            "![Missing](/missing.png) ![Remote](//example.test/image.png)",
            { hastPlugins: [markdownImages] },
        );
        const images = parse(html).querySelectorAll("img");
        assert.equal(images.length, 2);
        for (const img of images) {
            assert.equal(img.getAttribute("width"), undefined);
            assert.equal(img.getAttribute("height"), undefined);
            assert.equal(img.getAttribute("loading"), "lazy");
        }
    });
});

describe("redirects", () => {
    test("/ideology moved into the gm post", () => {
        const rules = dist("_redirects");
        assert.match(rules, /^\/ideology \/writing\/gm 301$/m);
        assert.match(rules, /^\/ideology\.md \/writing\/gm\.md 301$/m);
        assert.ok(existsSync("dist/writing/gm.html"));
        assert.ok(!existsSync("dist/ideology.html"));
    });
});
