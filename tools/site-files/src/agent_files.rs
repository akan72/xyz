//! Writes the files AI agents and crawlers read, made from the built pages:
//!
//!   /projects.md, /index.md  a Markdown copy of each page. src/lib.rs serves
//!                            these to requests with `Accept: text/markdown`.
//!   /llms.txt                an index of the pages (<https://llmstxt.org>)
//!   /llms-full.txt           every page's Markdown in one file
//!   /sitemap.xml             every page, dated by its last git commit, plus
//!                            the pages other Workers serve
//!   /_headers                points each Markdown copy at its page
//!
//! Pages marked `<meta name="robots" content="noindex">` (the 404 page) are left
//! out. The build fails if a page has no title or description.

use std::{
    borrow::Cow,
    fmt::Write as _,
    fs::{self, OpenOptions},
    io::Write as _,
    path::{Path, PathBuf},
    process::Command,
};

use anyhow::{Context, Result, bail, ensure};
use scraper::{ElementRef, Html, Node, Selector};
use url::Url;

use crate::markdown;

const SITE_NAME: &str = "alexkan.xyz";

/// Pages on this domain that the mingus Worker serves from its own repository.
/// They go in the sitemap only.
const EXTERNAL: [&str; 2] = ["/mingus/", "/mingus/sql"];

pub struct Page {
    /// "/" or "/projects"
    pub path: String,
    pub url: String,
    /// Without " | alexkan.xyz"
    title: String,
    description: String,
    /// The page's `<main>` as Markdown
    body: String,
    /// When its source was last committed, as 2026-10-08T18:45:00+00:00
    lastmod: Option<String>,
    /// Titles and URLs of the writing it lists on other sites
    case_studies: Vec<(String, String)>,
}

/// Writes every file, and returns how many pages there are.
pub fn write(root: &Path, dist: &Path, site: &Url) -> Result<usize> {
    let mut pages = Vec::new();
    for file in html_files(dist)? {
        let relative = file
            .strip_prefix(dist)?
            .to_str()
            .context("a file name isn't UTF-8")?;
        let path = format!("/{}", relative.trim_end_matches(".html"));
        let path = path
            .strip_suffix("index")
            .map_or(path.clone(), str::to_owned);
        let Some(mut page) = read_page(&fs::read_to_string(&file)?, &path, site)? else {
            continue;
        };
        page.lastmod = last_commit(root, &sources(root, &path))?;
        if page.lastmod.is_none() {
            eprintln!("{path} has no committed source yet, so it gets no sitemap date");
        }
        pages.push(page);
    }
    // The homepage first: llms.txt describes the site with its description
    pages.sort_by(|a, b| a.path.cmp(&b.path));
    ensure!(
        pages.first().is_some_and(|p| p.path == "/"),
        "the homepage (site/pages/index.astro) is missing"
    );

    for page in &pages {
        let copy = dist.join(&markdown_path(&page.path)[1..]);
        fs::write(copy, page_markdown(page, site, true)?)?;
    }
    let instructions = dist.join("agent-instructions.md").exists();
    fs::write(dist.join("llms.txt"), llms_txt(&pages, site, instructions)?)?;
    fs::write(dist.join("llms-full.txt"), llms_full_txt(&pages, site)?)?;
    let external = EXTERNAL
        .iter()
        .map(|path| Ok(site.join(path)?.into()))
        .collect::<Result<Vec<_>>>()?;
    fs::write(dist.join("sitemap.xml"), sitemap_xml(&pages, &external)?)?;
    // Appends to public/_headers, which Astro copied here
    OpenOptions::new()
        .create(true)
        .append(true)
        .open(dist.join("_headers"))?
        .write_all(headers(&pages)?.as_bytes())?;
    Ok(pages.len())
}

/// Every `.html` file in a directory and those inside it.
pub fn html_files(dir: &Path) -> Result<Vec<PathBuf>> {
    let mut files = Vec::new();
    for entry in fs::read_dir(dir)? {
        let path = entry?.path();
        if path.is_dir() {
            files.extend(html_files(&path)?);
        } else if path.extension().is_some_and(|ext| ext == "html") {
            files.push(path);
        }
    }
    Ok(files)
}

/// What a page's sitemap date follows: its `.astro` file, or a post's source
/// and layout, and the content the page lists.
fn sources(root: &Path, path: &str) -> Vec<String> {
    if let Some(slug) = path.strip_prefix("/writing/") {
        return vec![
            format!("site/content/writing/{slug}.md"),
            "site/layouts/Post.astro".into(),
        ];
    }
    let name = if path == "/" { "/index" } else { path };
    let mut files = vec![format!("site/pages{name}.astro")];
    files.retain(|file| root.join(file).exists());
    match path {
        "/projects" => files.push("site/content/projects".into()),
        "/writing" => files.push("site/content/writing".into()),
        _ => {}
    }
    files
}

/// Time of the last commit that touched any of these files or directories.
fn last_commit(root: &Path, files: &[String]) -> Result<Option<String>> {
    if files.is_empty() {
        return Ok(None);
    }
    let git = |args: &[&str]| -> Result<String> {
        let output = Command::new("git")
            .args(args)
            .current_dir(root)
            .env("TZ", "UTC0")
            .output()?;
        ensure!(
            output.status.success(),
            "git: {}",
            String::from_utf8_lossy(&output.stderr)
        );
        Ok(String::from_utf8(output.stdout)?.trim().to_owned())
    };
    ensure!(
        git(&["rev-parse", "--is-shallow-repository"])? != "true",
        "shallow git clone: sitemap dates would be wrong; fetch full history (actions/checkout `fetch-depth: 0`)"
    );
    let mut args = vec![
        "log",
        "-1",
        "--format=%cd",
        "--date=format-local:%Y-%m-%dT%H:%M:%S+00:00",
        "--",
    ];
    args.extend(files.iter().map(String::as_str));
    Ok(Some(git(&args)?).filter(|date| !date.is_empty()))
}

/// Where a page's Markdown copy lives. Keep in sync with `markdown_path` in src/lib.rs.
#[must_use]
pub fn markdown_path(path: &str) -> String {
    if path.ends_with('/') {
        format!("{path}index.md")
    } else {
        format!("{path}.md")
    }
}

fn selector(css: &str) -> Selector {
    Selector::parse(css).expect("a valid selector")
}

/// Reads a built page, or returns `None` for a noindex page.
pub fn read_page(html: &str, path: &str, site: &Url) -> Result<Option<Page>> {
    let mut doc = Html::parse_document(html);
    let meta = |name: &str| {
        let tag = doc
            .select(&selector(&format!("meta[name=\"{name}\"]")))
            .next();
        tag.and_then(|el| el.attr("content"))
            .unwrap_or_default()
            .trim()
            .to_owned()
    };
    if meta("robots").contains("noindex") {
        return Ok(None);
    }
    let title = doc
        .select(&selector("title"))
        .next()
        .map(text)
        .unwrap_or_default();
    let title = title.trim().replace(&format!(" | {SITE_NAME}"), "");
    let description = meta("description");
    if title.is_empty() || description.is_empty() {
        bail!("{path}: every page needs a <title> and a <meta name=\"description\">");
    }
    ensure!(
        !path.contains('.'),
        "{path}: page URLs can't contain a dot (the Worker treats those as files)"
    );

    let case_studies = doc
        .select(&selector(".case-studies a[href]"))
        .map(|link| {
            (
                text(link).trim().to_owned(),
                link.attr("href").unwrap_or_default().to_owned(),
            )
        })
        .collect();
    let url = site.join(path)?;
    let body = body_markdown(&mut doc, &title, &url)?;
    Ok(Some(Page {
        path: path.into(),
        url: url.into(),
        title,
        description,
        body,
        lastmod: None,
        case_studies,
    }))
}

fn text(el: ElementRef) -> String {
    el.text().collect()
}

/// The page's content as Markdown that works on its own.
fn body_markdown(doc: &mut Html, title: &str, url: &Url) -> Result<String> {
    let main = doc
        .select(&selector("main"))
        .next()
        .or_else(|| doc.select(&selector("body")).next())
        .context("the page has no <main>")?
        .id();
    let ids = |doc: &Html, css: &str| -> Vec<_> {
        let main = ElementRef::wrap(doc.tree.get(main).expect("main")).expect("an element");
        main.select(&selector(css)).map(|el| el.id()).collect()
    };

    // Leave out controls, post navigation, the live figure, anything hidden, and the homepage's
    // "Last updated" line (the copy's Source line already gives the date)
    let mut left_out = ids(
        doc,
        "script, style, button, canvas, .last-updated, [data-post-contents], a[download], [hidden], [aria-hidden=\"true\"]",
    );
    for id in left_out.drain(..) {
        doc.tree.get_mut(id).expect("a node").detach();
    }
    // The title is the copy's H1, so drop a heading that repeats it
    if let Some(&heading) = ids(doc, "h1, h2").first() {
        let el = ElementRef::wrap(doc.tree.get(heading).expect("a node")).expect("an element");
        if text(el).trim().to_lowercase() == title.to_lowercase() {
            doc.tree.get_mut(heading).expect("a node").detach();
        }
    }
    // The standalone copy supplies its own H1, so remaining content starts at H2
    for id in ids(doc, "h1") {
        if let Node::Element(el) = doc.tree.get_mut(id).expect("a node").value() {
            el.name.local = "h2".into();
        }
    }
    // Make relative links and images absolute, so the Markdown works on its own
    for id in ids(doc, "a[href], img[src]") {
        if let Node::Element(el) = doc.tree.get_mut(id).expect("a node").value() {
            for (name, value) in &mut el.attrs {
                if matches!(&*name.local, "href" | "src") && Url::parse(value).is_err() {
                    *value = url.join(value)?.as_str().into();
                }
            }
        }
    }
    let markdown = markdown::from_element(doc, main);
    Ok(markdown
        .lines()
        .map(|line| line.trim_end_matches([' ', '\t']))
        .collect::<Vec<_>>()
        .join("\n"))
}

/// The page as a standalone Markdown file; llms-full.txt leaves out the "All pages" line.
fn page_markdown(page: &Page, site: &Url, standalone: bool) -> Result<String> {
    let updated = page
        .lastmod
        .as_ref()
        .map(|at| format!(" (last updated {})", &at[..10]))
        .unwrap_or_default();
    let mut out = format!(
        "# {}\n\n> {}\n\nSource: {}{updated}",
        page.title, page.description, page.url
    );
    if standalone {
        write!(out, "\nAll pages: {}", site.join("/llms.txt")?)?;
    }
    if !page.body.is_empty() {
        write!(out, "\n\n{}", page.body)?;
    }
    Ok(out + "\n")
}

/// Pages grouped for llms.txt: top-level pages first, then one group per
/// directory (`/writing/...` -> "Writing").
fn sections(pages: &[Page]) -> Vec<(Cow<'_, str>, Vec<&Page>)> {
    let mut groups: Vec<(Cow<str>, Vec<&Page>)> = vec![("Pages".into(), Vec::new())];
    for page in pages {
        let name = match page.path[1..].split_once('/') {
            Some((dir, _)) if !dir.is_empty() => {
                Cow::from(format!("{}{}", dir[..1].to_uppercase(), &dir[1..]))
            }
            _ => "Pages".into(),
        };
        match groups.iter_mut().find(|(group, _)| *group == name) {
            Some((_, group)) => group.push(page),
            None => groups.push((name, vec![page])),
        }
    }
    groups.retain(|(_, group)| !group.is_empty());
    groups
}

fn llms_txt(pages: &[Page], site: &Url, agent_instructions: bool) -> Result<String> {
    let mut out = format!(
        "# {SITE_NAME}\n\n> {}\n\n\
         Each link to this site below is a Markdown copy of a page. Any page is also available as Markdown by adding `.md` to its path \
         (`/index.md` for the homepage) or by requesting it with an `Accept: text/markdown` header.\n",
        pages[0].description
    );
    if agent_instructions {
        write!(
            out,
            "\n## When to use this\n\n- [Agent instructions]({}): use this site to learn about Alex Kan (alexkan), find his software projects and source repositories, read his writing and interests, or locate his public contact profiles; includes HTTP reading guidance.\n",
            site.join("/agent-instructions.md")?
        )?;
    }
    for (name, group) in sections(pages) {
        write!(out, "\n## {name}\n\n")?;
        for page in group {
            let copy = site.join(&markdown_path(&page.path))?;
            writeln!(out, "- [{}]({copy}): {}", page.title, page.description)?;
        }
    }
    let mut case_studies = pages.iter().flat_map(|page| &page.case_studies).peekable();
    if case_studies.peek().is_some() {
        out.push_str("\n## Writing on other sites\n\n");
    }
    for (title, url) in case_studies {
        let host = Url::parse(url)?.host_str().unwrap_or_default().to_owned();
        writeln!(out, "- [{title}]({url}): case study on {host}, as HTML")?;
    }
    write!(
        out,
        "\n## Optional\n\n\
         - [Full text]({}): every page above in one Markdown file\n\
         - [Sitemap]({}): every page with its last-modified date\n",
        site.join("/llms-full.txt")?,
        site.join("/sitemap.xml")?
    )?;
    Ok(out)
}

fn llms_full_txt(pages: &[Page], site: &Url) -> Result<String> {
    let mut parts = vec![format!(
        "# {SITE_NAME}\n\n> {}\n\nThe full text of every page on {SITE_NAME}. Index: {}\n",
        pages[0].description,
        site.join("/llms.txt")?
    )];
    for page in pages {
        parts.push(page_markdown(page, site, false)?);
    }
    Ok(parts.join("\n---\n\n"))
}

fn sitemap_xml(pages: &[Page], external: &[String]) -> Result<String> {
    let mut out = String::from(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<urlset xmlns=\"http://www.sitemaps.org/schemas/sitemap/0.9\">\n",
    );
    let pages = pages.iter().map(|page| (&page.url, page.lastmod.as_ref()));
    for (url, lastmod) in pages.chain(external.iter().map(|url| (url, None))) {
        write!(out, "  <url>\n    <loc>{url}</loc>\n")?;
        if let Some(at) = lastmod {
            writeln!(out, "    <lastmod>{at}</lastmod>")?;
        }
        out.push_str("  </url>\n");
    }
    Ok(out + "</urlset>\n")
}

fn headers(pages: &[Page]) -> Result<String> {
    let mut out = String::from(
        "# Added by the Astro build: Markdown copies point at their page and llms.txt\n",
    );
    for page in pages {
        writeln!(
            out,
            "{}\n  Link: <{}>; rel=\"canonical\", </llms.txt>; rel=\"describedby\"\n  Content-Type: text/markdown; charset=utf-8",
            markdown_path(&page.path),
            page.url
        )?;
    }
    out.push_str("/agent-instructions.md\n  Content-Type: text/markdown; charset=utf-8\n  Link: </llms.txt>; rel=\"describedby\"\n");
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn site() -> Url {
        Url::parse("https://alexkan.xyz").unwrap()
    }

    fn read(
        title: &str,
        description: &str,
        main: &str,
        head: &str,
        path: &str,
    ) -> Result<Option<Page>> {
        let html = format!(
            "<!DOCTYPE html><html><head><title>{title}</title><meta name=\"description\" content=\"{description}\">{head}</head>\
             <body><header><h2>alexkan.xyz</h2><nav><a href=\"/\">Main</a></nav></header><main>{main}</main></body></html>"
        );
        read_page(&html, path, &site())
    }

    fn body(title: &str, main: &str, path: &str) -> String {
        read(title, "A page.", main, "", path)
            .unwrap()
            .unwrap()
            .body
    }

    fn page(path: &str, title: &str, description: &str, body: &str, lastmod: Option<&str>) -> Page {
        Page {
            path: path.into(),
            url: site().join(path).unwrap().into(),
            title: title.into(),
            description: description.into(),
            body: body.into(),
            lastmod: lastmod.map(str::to_owned),
            case_studies: Vec::new(),
        }
    }

    fn pages() -> Vec<Page> {
        vec![
            page("/", "alexkan.xyz", "Personal website.", "Hi.", None),
            page(
                "/ideology",
                "Ideology",
                "Likes.",
                "-   Vim",
                Some("2026-09-01T12:30:00+00:00"),
            ),
        ]
    }

    #[test]
    fn main_becomes_markdown_without_controls_the_live_figure_or_a_repeated_title() {
        let main = r#"
                <h2> Projects </h2>
                <ul><li><a href="https://istheldown.com" target="_blank">istheldown.com</a> <span>(2026)</span>
                    <p hidden>Loading…</p><div><canvas></canvas></div>
                    <p>A map of <b>transit</b>. See <a href="/pgp.txt">PGP</a>.</p>
                    <button>Get Random Cig</button>
                    <img src="/assets/cig.jpg" alt="Cigawrette"></li></ul>"#;
        let page = read(
            "Projects | alexkan.xyz",
            "Things I've built.",
            main,
            "",
            "/projects",
        )
        .unwrap()
        .unwrap();
        assert_eq!(page.title, "Projects");
        assert_eq!(page.url, "https://alexkan.xyz/projects");
        assert_eq!(
            page.body,
            "-   [istheldown.com](https://istheldown.com) (2026)\n\n    A map of **transit**. See [PGP](https://alexkan.xyz/pgp.txt).\n\n    ![Cigawrette](https://alexkan.xyz/assets/cig.jpg)"
        );
    }

    #[test]
    fn headings_that_do_not_repeat_the_title_stay() {
        assert_eq!(
            body(
                "Ideology | alexkan.xyz",
                "<h2>Likes</h2><ul><li>Vim</li></ul>",
                "/ideology"
            ),
            "## Likes\n\n-   Vim"
        );
    }

    #[test]
    fn remaining_h1_headings_do_not_duplicate_the_title_level() {
        assert_eq!(
            body(
                "About | alexkan.xyz",
                "<h1>Alex's website</h1><p>Hi.</p>",
                "/about"
            ),
            "## Alex's website\n\nHi."
        );
    }

    #[test]
    fn noindex_pages_are_left_out() {
        let page = read(
            "Not found",
            "",
            "<p>x</p>",
            "<meta name=\"robots\" content=\"noindex\">",
            "/404",
        );
        assert!(page.unwrap().is_none());
    }

    #[test]
    fn a_missing_title_or_description_or_a_dot_in_the_url_fails() {
        let error = |title, description, path| {
            read(title, description, "", "", path)
                .err()
                .unwrap()
                .to_string()
        };
        let needs = "needs a <title> and a <meta name=\"description\">";
        assert!(error("", "About me.", "/about").contains(needs));
        assert!(error("About | alexkan.xyz", "", "/about").contains(needs));
        assert!(error("Old | alexkan.xyz", "Old.", "/v1.2/").contains("can't contain a dot"));
    }

    #[test]
    fn markdown_copies_sit_where_the_worker_looks() {
        assert_eq!(markdown_path("/"), "/index.md");
        assert_eq!(markdown_path("/ideology"), "/ideology.md");
        assert_eq!(markdown_path("/notes/"), "/notes/index.md");
    }

    #[test]
    fn a_pages_markdown_copy() {
        assert_eq!(
            page_markdown(&pages()[1], &site(), true).unwrap(),
            "# Ideology\n\n> Likes.\n\nSource: https://alexkan.xyz/ideology (last updated 2026-09-01)\nAll pages: https://alexkan.xyz/llms.txt\n\n-   Vim\n"
        );
    }

    #[test]
    fn llms_txt_links_every_copy_and_groups_directories() {
        let mut pages = pages();
        let text = llms_txt(&pages, &site(), false).unwrap();
        assert!(text.starts_with("# alexkan.xyz\n\n> Personal website.\n"));
        assert!(text.contains("- [alexkan.xyz](https://alexkan.xyz/index.md): Personal website.\n- [Ideology](https://alexkan.xyz/ideology.md): Likes.\n"));
        assert!(!text.contains("agent-instructions.md"));

        pages.push(page("/writing/first-post", "First", "A post.", "Hi.", None));
        let text = llms_txt(&pages, &site(), true).unwrap();
        assert!(text.contains("## Pages\n\n- [alexkan.xyz]"));
        assert!(text.contains(
            "## Writing\n\n- [First](https://alexkan.xyz/writing/first-post.md): A post.\n"
        ));
        assert!(text.find("## Pages") < text.find("## Writing"));
        assert!(!text.contains("on other sites"));

        pages[0].case_studies = vec![("Study".into(), "https://example.com/study".into())];
        let text = llms_txt(&pages, &site(), true).unwrap();
        assert!(text.contains(
            "- [Study](https://example.com/study): case study on example.com, as HTML\n"
        ));
        assert!(text.contains("## When to use this\n\n- [Agent instructions](https://alexkan.xyz/agent-instructions.md): use this site to learn about Alex Kan"));
    }

    #[test]
    fn llms_full_txt_has_every_page_without_the_index_link() {
        let pages = pages();
        let text = llms_full_txt(&pages, &site()).unwrap();
        for page in &pages {
            assert!(text.contains(&page_markdown(page, &site(), false).unwrap()));
        }
        assert!(!text.contains("All pages:"));
    }

    #[test]
    fn the_sitemap_dates_committed_pages_and_lists_external_ones_undated() {
        assert_eq!(
            sitemap_xml(&pages(), &["https://alexkan.xyz/mingus/".into()]).unwrap(),
            "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<urlset xmlns=\"http://www.sitemaps.org/schemas/sitemap/0.9\">\n  \
             <url>\n    <loc>https://alexkan.xyz/</loc>\n  </url>\n  \
             <url>\n    <loc>https://alexkan.xyz/ideology</loc>\n    <lastmod>2026-09-01T12:30:00+00:00</lastmod>\n  </url>\n  \
             <url>\n    <loc>https://alexkan.xyz/mingus/</loc>\n  </url>\n</urlset>\n"
        );
    }

    #[test]
    fn headers_point_each_copy_at_its_page() {
        assert!(headers(&pages()).unwrap().contains("/ideology.md\n  Link: <https://alexkan.xyz/ideology>; rel=\"canonical\", </llms.txt>; rel=\"describedby\"\n  Content-Type: text/markdown; charset=utf-8\n"));
    }
}
