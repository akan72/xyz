//! Checks every page, file and error response over HTTP, against a built local
//! Worker or its deployment. Run from the repository's root, after a build:
//!
//!     cargo run --release --manifest-path tools/site-files/Cargo.toml --bin verify-endpoints -- http://127.0.0.1:8787 --cig-id=1

use std::{
    collections::HashMap,
    fs,
    path::Path,
    process::{Command, ExitCode},
};

use anyhow::{Context, Result, bail, ensure};
use scraper::{Html, Selector};
use site_files::agent_files::{Page, html_files, markdown_path, read_page};
use url::Url;

const SITE: &str = "https://alexkan.xyz";
const HTML: &str = "text/html";
const MARKDOWN: &str = "text/markdown";
const ANY: &str = "*/*";
const ASSET_CACHE: &str = "public, max-age=86400, stale-while-revalidate=604800";

struct Site {
    origin: String,
    cig_id: Option<String>,
    pages: Vec<Page>,
    /// Every file in dist/, as its path there
    files: Vec<String>,
}

struct Reply {
    status: u16,
    /// Where any redirects led
    url: String,
    /// Names in lower case
    headers: Vec<(String, String)>,
    body: Vec<u8>,
}

impl Reply {
    fn header(&self, name: &str) -> &str {
        let found = self.headers.iter().find(|(header, _)| header == name);
        found.map_or("", |(_, value)| value)
    }

    fn media_type(&self) -> &str {
        self.header("content-type")
            .split(';')
            .next()
            .unwrap_or_default()
    }

    fn text(&self) -> Result<&str> {
        Ok(std::str::from_utf8(&self.body)?)
    }

    fn is(&self, status: u16, media_type: &str) -> Result<()> {
        equal(&self.status, &status)?;
        equal(self.media_type(), media_type)
    }

    fn varies_on_accept(&self) -> Result<()> {
        let varies = self
            .headers
            .iter()
            .filter(|(name, _)| name == "vary")
            .flat_map(|(_, value)| value.split(','))
            .any(|name| name.trim().eq_ignore_ascii_case("accept"));
        ensure!(varies, "no Vary: Accept");
        Ok(())
    }

    fn path(&self) -> Result<String> {
        Ok(Url::parse(&self.url)?.path().to_owned())
    }
}

fn equal<T: PartialEq + std::fmt::Debug + ?Sized>(actual: &T, expected: &T) -> Result<()> {
    ensure!(actual == expected, "got {actual:?}, expected {expected:?}");
    Ok(())
}

fn selector(css: &str) -> Selector {
    Selector::parse(css).expect("a valid selector")
}

fn attr(doc: &Html, css: &str, name: &str) -> Option<String> {
    doc.select(&selector(css))
        .next()?
        .attr(name)
        .map(str::to_owned)
}

fn dist(file: &str) -> Result<Vec<u8>> {
    let path = Path::new("dist").join(file.trim_start_matches('/'));
    fs::read(&path).with_context(|| path.display().to_string())
}

impl Site {
    fn send(
        &self,
        method: &str,
        path: &str,
        headers: &[(&str, &str)],
        follow: bool,
    ) -> Result<Reply> {
        // The headers go to stderr, then the final URL; the body to stdout
        let mut curl = Command::new("curl");
        curl.args(["--silent", "--show-error", "--globoff", "--max-time", "15"]);
        curl.args([
            "--dump-header",
            "/dev/stderr",
            "--write-out",
            "%{stderr}%{url_effective}",
        ]);
        if follow {
            curl.args(["--location", "--max-redirs", "10"]);
        }
        if method == "HEAD" {
            // Would print the headers in place of a body too
            curl.args(["--head", "--output", "/dev/null"]);
        } else {
            curl.args(["--request", method]);
        }
        for (name, value) in headers {
            curl.args(["--header", &format!("{name}: {value}")]);
        }
        let output = curl
            .arg(format!("{}{path}", self.origin))
            .output()
            .context("curl")?;
        let info = String::from_utf8(output.stderr)?;
        ensure!(output.status.success(), "{method} {path}: {info}");

        // One block per redirect, then the last response's, then the URL
        let mut blocks = info.rsplit("\r\n\r\n");
        let url = blocks.next().unwrap_or_default().to_owned();
        let mut lines = blocks.next().context("no response headers")?.lines();
        let status = lines
            .next()
            .and_then(|line| line.split(' ').nth(1))
            .context("no status")?
            .parse()?;
        let headers = lines
            .filter_map(|line| line.split_once(':'))
            .map(|(name, value)| (name.to_ascii_lowercase(), value.trim().to_owned()))
            .collect();
        Ok(Reply {
            status,
            url,
            headers,
            body: output.stdout,
        })
    }

    fn get(&self, path: &str, accept: &str) -> Result<Reply> {
        self.send("GET", path, &[("Accept", accept)], true)
    }
}

fn terminal_frame(site: &Site) -> Result<()> {
    let explorer = site.get("/terminal-explore", ANY)?;
    equal(&explorer.status, &200)?;
    let sandbox: Vec<_> = explorer
        .header("content-security-policy")
        .split(';')
        .map(str::trim)
        .collect();
    for rule in [
        "default-src 'none'",
        "sandbox allow-scripts",
        "frame-ancestors 'self'",
        "worker-src blob:",
        "connect-src 'none'",
    ] {
        ensure!(sandbox.contains(&rule), "the explorer has no {rule}");
    }
    equal(explorer.header("referrer-policy"), "no-referrer")?;
    let reply = site.get("/terminal-embed", ANY)?;
    equal(&reply.status, &200)?;
    let policy: Vec<_> = reply
        .header("content-security-policy")
        .split(';')
        .map(str::trim)
        .collect();
    for directive in [
        "default-src 'none'",
        "sandbox allow-scripts",
        "frame-ancestors 'self'",
        "worker-src blob:",
    ] {
        ensure!(policy.contains(&directive), "the policy has no {directive}");
    }
    let connect: Vec<_> = policy
        .iter()
        .copied()
        .filter(|directive| directive.starts_with("connect-src "))
        .collect();
    equal(
        &connect,
        &vec![format!("connect-src {}/terminal-assets/", site.origin).as_str()],
    )?;
    equal(reply.header("referrer-policy"), "no-referrer")?;

    let version = String::from_utf8(dist("terminal-assets/version.txt")?)?
        .trim()
        .to_owned();
    ensure!(
        version.len() == 64
            && version
                .bytes()
                .all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')),
        "{version:?}"
    );
    let embed = Html::parse_document(reply.text()?);
    let parent = Html::parse_document(site.get("/terminal", ANY)?.text()?);
    for doc in [&embed, &parent] {
        equal(
            &attr(doc, ".terminal-figure", "data-asset-version"),
            &Some(version.clone()),
        )?;
    }
    let preload = format!("/terminal-assets/v86.wasm?v={version}");
    equal(
        &attr(&embed, "link[rel=\"preload\"]", "href"),
        &Some(preload),
    )?;
    let module =
        attr(&embed, "script[type=\"module\"]", "src").context("the frame has no script")?;
    ensure!(module.starts_with("/_astro/"), "{module}");
    let script = site.send("GET", &module, &[("Accept", ANY), ("Origin", "null")], true)?;
    equal(script.header("access-control-allow-origin"), "*")
}

fn terminal_assets(site: &Site) -> Result<()> {
    let version = String::from_utf8(dist("terminal-assets/version.txt")?)?
        .trim()
        .to_owned();
    for file in [
        "packs/fs-0.bin",
        "packs/nvim-0.bin",
        "packs/index.json",
        "v86.wasm",
        "SymbolsNerdFontMono-Regular.ttf",
        "state/count.json",
        "state/part-000",
    ] {
        let file = format!("terminal-assets/{file}");
        ensure!(
            site.files.contains(&file),
            "no {file}: build the terminal assets first"
        );
        let path = format!("/{file}?v={version}");
        let reply = site.send("HEAD", &path, &[("Accept", ANY), ("Origin", "null")], true)?;
        equal(&reply.status, &200).context(path)?;
        equal(reply.header("access-control-allow-origin"), "*")?;
        equal(reply.header("cache-control"), ASSET_CACHE)?;
        equal(reply.header("x-content-type-options"), "nosniff")?;
    }
    Ok(())
}

fn missing_terminal_asset(site: &Site) -> Result<()> {
    let reply = site.get("/terminal-assets/packs/nonexistent.bin", MARKDOWN)?;
    reply.is(404, HTML)?;
    ensure!(reply.text()?.contains("Not found"), "not the 404 page");
    Ok(())
}

fn html_pages(site: &Site) -> Result<()> {
    for page in &site.pages {
        let check = || -> Result<()> {
            let reply = site.get(&page.path, HTML)?;
            reply.is(200, HTML)?;
            reply.varies_on_accept()?;
            let doc = Html::parse_document(reply.text()?);
            equal(
                &attr(&doc, "link[rel=\"canonical\"]", "href"),
                &Some(page.url.clone()),
            )?;
            let copy = attr(
                &doc,
                "link[rel=\"alternate\"][type=\"text/markdown\"]",
                "href",
            );
            equal(&copy, &Some(markdown_path(&page.path)))?;
            equal(
                &attr(&doc, "link[rel=\"describedby\"]", "href"),
                &Some("/llms.txt".into()),
            )?;
            ensure!(
                reply.text()?.contains("property=\"og:title\""),
                "no og:title"
            );
            let alias = if page.path == "/" {
                "/index.html".into()
            } else {
                format!("{}.html", page.path)
            };
            let redirected = site.get(&alias, MARKDOWN)?;
            redirected.is(200, MARKDOWN).context(alias)?;
            equal(&redirected.path()?, &page.path)
        };
        check().with_context(|| page.path.clone())?;
    }
    Ok(())
}

fn about_and_privacy(site: &Site) -> Result<()> {
    for path in ["/about", "/privacy"] {
        let reply = site.get(path, ANY)?;
        equal(&reply.status, &200)?;
        let doc = Html::parse_document(reply.text()?);
        let hidden = selector("[hidden] p, [aria-hidden=true] p, p[hidden], p[aria-hidden=true]");
        let hidden: Vec<_> = doc.select(&hidden).map(|p| p.id()).collect();
        let paragraphs: Vec<_> = doc
            .select(&selector("main p"))
            .filter(|p| !hidden.contains(&p.id()))
            .flat_map(|p| {
                p.text()
                    .collect::<String>()
                    .split_whitespace()
                    .map(str::to_owned)
                    .collect::<Vec<_>>()
            })
            .collect();
        let length = paragraphs.join(" ").len();
        ensure!(length >= 500, "{path}: {length} characters");
    }
    Ok(())
}

fn removed_resources(site: &Site) -> Result<()> {
    for path in [
        "/mcp",
        "/api",
        "/api/pages",
        "/api/page?path=%2Fprojects",
        "/openapi.json",
        "/agent-catalog.json",
        "/docs",
        "/docs.md",
    ] {
        for (accept, says) in [(HTML, "Not found"), (MARKDOWN, "# Page not found")] {
            let reply = site.get(path, accept)?;
            reply.is(404, accept).context(path)?;
            ensure!(reply.text()?.contains(says), "{path}");
        }
    }
    for path in ["/api/vesta", "/api/vesta/anything"] {
        let reply = site.get(path, ANY)?;
        equal(&reply.status, &404)?;
        equal(reply.text()?, "")?;
    }
    Ok(())
}

fn negotiated_markdown(site: &Site) -> Result<()> {
    for page in &site.pages {
        let copy = markdown_path(&page.path);
        let negotiated = site.get(&page.path, MARKDOWN)?;
        negotiated
            .is(200, MARKDOWN)
            .with_context(|| page.path.clone())?;
        negotiated.varies_on_accept()?;
        ensure!(
            negotiated.body == dist(&copy)?,
            "{} isn't its Markdown copy",
            page.path
        );
        let direct = site.get(&copy, ANY)?;
        direct.is(200, MARKDOWN).with_context(|| copy.clone())?;
        ensure!(
            direct.header("link").contains("rel=\"canonical\""),
            "{copy} has no canonical link"
        );
        ensure!(
            direct.body == negotiated.body,
            "{copy} isn't what {} negotiates",
            page.path
        );
    }
    Ok(())
}

fn missing_pages(site: &Site) -> Result<()> {
    for path in [
        "/__ora-404-probe-1kjbbxuq",
        "/__ora-missing/child",
        "/__ora-missing/",
        "/__ora-missing.html",
        "/__ora-missing.md",
        "/__ora-missing.txt",
        "/assets/__ora-missing.jpg",
        "/v1.2/__ora-missing",
        "/cig/0",
        "/cig/9997",
    ] {
        let check = || -> Result<()> {
            let reply = site.get(path, MARKDOWN)?;
            reply.is(404, MARKDOWN)?;
            reply.varies_on_accept()?;
            equal(reply.header("x-robots-tag"), "noindex")?;
            let body = reply.text()?;
            ensure!(
                body.starts_with("# Page not found\n") && !body.contains("<html"),
                "{body}"
            );
            let links = ["llms.txt", "sitemap.xml"].map(|file| format!("]({SITE}/{file})"));
            ensure!(
                links.iter().any(|link| body.contains(link)),
                "no link to an index"
            );
            let html = site.get(path, HTML)?;
            html.is(404, HTML)?;
            html.varies_on_accept()?;
            ensure!(html.text()?.contains("Not found"), "not the 404 page");
            Ok(())
        };
        check().context(path)?;
    }
    Ok(())
}

fn head_requests(site: &Site) -> Result<()> {
    let missing = ["/__ora-missing", "/__ora-missing.md"].map(|path| (path, 404));
    for (path, status) in site
        .pages
        .iter()
        .map(|page| (page.path.as_str(), 200))
        .chain(missing)
    {
        for accept in [HTML, MARKDOWN] {
            let reply = site.send("HEAD", path, &[("Accept", accept)], true)?;
            reply.is(status, accept).context(path.to_owned())?;
            reply.varies_on_accept()?;
            ensure!(reply.body.is_empty(), "{path} sent a body");
        }
    }
    Ok(())
}

fn accept_preferences(site: &Site) -> Result<()> {
    for (path, status) in [
        ("/", 200),
        ("/__ora-missing", 404),
        ("/__ora-missing.md", 404),
    ] {
        for (accept, media_type) in [
            ("text/html, text/markdown;q=0.5", HTML),
            ("text/markdown;q=0", HTML),
            ("text/html;q=0.5, text/markdown", MARKDOWN),
            (ANY, HTML),
        ] {
            site.get(path, accept)?
                .is(status, media_type)
                .with_context(|| format!("{path} as {accept}"))?;
        }
    }
    Ok(())
}

fn conditional_markdown(site: &Site) -> Result<()> {
    let reply = site.get("/about", MARKDOWN)?;
    equal(&reply.status, &200)?;
    let etag = reply.header("etag");
    ensure!(!etag.is_empty(), "no ETag");
    let cached = site.send(
        "GET",
        "/about",
        &[("Accept", MARKDOWN), ("If-None-Match", etag)],
        true,
    )?;
    equal(&cached.status, &304)?;
    cached.varies_on_accept()?;
    equal(cached.text()?, "")
}

fn static_files(site: &Site) -> Result<()> {
    let mut count = 0;
    for file in &site.files {
        let is = |extension: &str| {
            Path::new(file)
                .extension()
                .is_some_and(|ext| ext == extension)
        };
        if is("html") || matches!(file.as_str(), "_headers" | "_redirects") {
            continue;
        }
        let check = || -> Result<()> {
            let path = format!("/{file}");
            let reply = site.get(&path, ANY)?;
            equal(&reply.status, &200)?;
            ensure!(reply.body == dist(file)?, "the content changed");
            if is("md") {
                equal(reply.media_type(), MARKDOWN)?;
            }
            if is("pdf") {
                equal(reply.media_type(), "application/pdf")?;
                equal(
                    reply.header("cache-control"),
                    "public, max-age=3600, stale-while-revalidate=86400",
                )?;
                // A query string gets the same file: it can't ask for a new one
                let etag = reply.header("etag");
                let again = site.send(
                    "GET",
                    &format!("{path}?x=1"),
                    &[("If-None-Match", etag)],
                    true,
                )?;
                equal(&again.status, &304)?;
            }
            Ok(())
        };
        check().with_context(|| file.clone())?;
        count += 1;
    }
    println!(
        "Verified {} pages and {count} static files over HTTP",
        site.pages.len()
    );
    Ok(())
}

fn indexes(site: &Site) -> Result<()> {
    for (path, media_type) in [
        ("/llms.txt", "text/plain"),
        ("/llms-full.txt", "text/plain"),
        ("/robots.txt", "text/plain"),
        ("/sitemap.xml", "application/xml"),
        ("/agent-instructions.md", MARKDOWN),
    ] {
        let reply = site.get(path, ANY)?;
        reply.is(200, media_type).context(path)?;
        ensure!(reply.body.len() > 20, "{path} is nearly empty");
    }
    let llms = site.get("/llms.txt", ANY)?;
    let llms = llms.text()?;
    ensure!(
        llms.contains("## When to use this"),
        "llms.txt has no guidance"
    );
    for link in llms
        .split("](")
        .skip(1)
        .filter_map(|rest| rest.split(')').next())
    {
        if let Some(path) = link.strip_prefix(SITE) {
            equal(&site.get(path, ANY)?.status, &200).context(link.to_owned())?;
        }
    }
    let sitemap = site.get("/sitemap.xml", ANY)?;
    for page in &site.pages {
        ensure!(
            sitemap
                .text()?
                .contains(&format!("<loc>{}</loc>", page.url)),
            "{} isn't in the sitemap",
            page.url
        );
    }
    let robots = site.get("/robots.txt", ANY)?;
    ensure!(
        robots
            .text()?
            .contains(&format!("Sitemap: {SITE}/sitemap.xml")),
        "robots.txt has no sitemap"
    );
    Ok(())
}

fn writing_redirects(site: &Site) -> Result<()> {
    for (from, to) in [
        ("/ideology", "/writing/gm"),
        ("/ideology.md", "/writing/gm.md"),
    ] {
        let reply = site.get(from, ANY)?;
        equal(&reply.status, &200)?;
        equal(reply.path()?.as_str(), to)?;
    }
    Ok(())
}

fn image_redirects(site: &Site) -> Result<()> {
    let dir = "/assets/writing/closing-the-loop-at-the-software-factory/";
    for old in [
        "art-vs-artrange-v6.gif",
        "directory-v3.gif",
        "fullstack-anonymized.png",
        "image_10.png",
        "image_15.png",
        "image_17.png",
        "image_18.png",
        "image_19.png",
        "image_21.png",
        "image_22.png",
        "image_4.png",
        "image_7.png",
        "pr-environments-illustrative.png",
        "themes-latency-v2.png",
        "themes-mean-v4.gif",
    ] {
        let reply = site.send("GET", &format!("{dir}{old}"), &[], false)?;
        equal(&reply.status, &301).context(old)?;
        let name = old.rsplit_once('.').expect("an extension").0;
        equal(reply.header("location"), &format!("{dir}{name}.webp"))?;
    }
    Ok(())
}

fn random_image(site: &Site) -> Result<()> {
    let reply = site.get("/image", ANY)?;
    equal(&reply.status, &200)?;
    let id: u32 = reply
        .text()?
        .strip_prefix("/cig/")
        .context("not a cig URL")?
        .parse()?;
    ensure!((1..=9996).contains(&id), "{id} is out of range");
    Ok(())
}

fn stored_image(site: &Site) -> Result<()> {
    let Some(id) = &site.cig_id else {
        println!("No --cig-id, so no image checked");
        return Ok(());
    };
    let reply = site.get(&format!("/cig/{id}"), MARKDOWN)?;
    reply.is(200, "image/jpeg")?;
    equal(
        reply.header("cache-control"),
        "public, max-age=86400, s-maxage=31536000",
    )?;
    ensure!(reply.body.starts_with(&[0xff, 0xd8]), "not a JPEG");
    Ok(())
}

type Check = (&'static str, fn(&Site) -> Result<()>);

const CHECKS: [Check; 17] = [
    (
        "Terminal frame is sandboxed and can connect only to its public assets",
        terminal_frame,
    ),
    (
        "Terminal assets can be read from the opaque frame origin",
        terminal_assets,
    ),
    (
        "A missing terminal asset returns the static 404, not the Worker's Markdown 404",
        missing_terminal_asset,
    ),
    ("HTML pages, aliases, and discovery links", html_pages),
    (
        "Meaningful About and Privacy content without JavaScript",
        about_and_privacy,
    ),
    (
        "Removed API, MCP, and developer resources return normal site 404s",
        removed_resources,
    ),
    (
        "Negotiated Markdown matches each direct copy",
        negotiated_markdown,
    ),
    (
        "Real Markdown 404s for missing pages and files",
        missing_pages,
    ),
    (
        "HEAD returns the correct status and type with no body",
        head_requests,
    ),
    (
        "Accept preferences distinguish HTML and Markdown",
        accept_preferences,
    ),
    (
        "Markdown conditional requests preserve 304 and Vary",
        conditional_markdown,
    ),
    (
        "Every static file remains available with unchanged content",
        static_files,
    ),
    (
        "Machine-readable indexes and all llms.txt links resolve",
        indexes,
    ),
    ("Legacy writing redirects are preserved", writing_redirects),
    (
        "Legacy Software Factory article images redirect permanently to WebP",
        image_redirects,
    ),
    (
        "The random image endpoint preserves its URL contract",
        random_image,
    ),
    ("R2 image serving remains unchanged", stored_image),
];

fn files_in(dir: &Path, root: &Path) -> Result<Vec<String>> {
    let mut files = Vec::new();
    for entry in fs::read_dir(dir)? {
        let path = entry?.path();
        if path.is_dir() {
            files.extend(files_in(&path, root)?);
        } else {
            files.push(
                path.strip_prefix(root)?
                    .to_str()
                    .context("a file name isn't UTF-8")?
                    .to_owned(),
            );
        }
    }
    Ok(files)
}

fn read_site() -> Result<Site> {
    let mut flags = HashMap::new();
    let mut origin = None;
    for arg in std::env::args().skip(1) {
        match arg.strip_prefix("--").and_then(|flag| flag.split_once('=')) {
            Some((name, value)) => {
                flags.insert(name.to_owned(), value.to_owned());
            }
            None => origin = Some(arg.trim_end_matches('/').to_owned()),
        }
    }
    let Some(origin) =
        origin.filter(|origin| origin.starts_with("http://") || origin.starts_with("https://"))
    else {
        bail!("supply the Worker origin to verify");
    };
    let root = Path::new("dist");
    let mut pages = Vec::new();
    for file in html_files(root)? {
        let name = file.strip_prefix(root)?.with_extension("");
        let path = format!("/{}", name.to_str().context("a file name isn't UTF-8")?);
        let path = path.strip_suffix("index").unwrap_or(&path);
        pages.extend(read_page(
            &fs::read_to_string(&file)?,
            path,
            &Url::parse(SITE)?,
        )?);
    }
    Ok(Site {
        origin,
        cig_id: flags.remove("cig-id"),
        pages,
        files: files_in(root, root)?,
    })
}

fn main() -> Result<ExitCode> {
    let site = read_site()?;
    let mut failed = 0;
    for (name, check) in CHECKS {
        match check(&site) {
            Ok(()) => println!("ok - {name}"),
            Err(error) => {
                failed += 1;
                println!("not ok - {name}\n    {error:#}");
            }
        }
    }
    println!("{} passed, {failed} failed", CHECKS.len() - failed);
    Ok(if failed == 0 {
        ExitCode::SUCCESS
    } else {
        ExitCode::FAILURE
    })
}
