//! Writes a PDF beside each built post: dist/writing/my-post.html ->
//! dist/writing/my-post.pdf. `npm run build` runs it after Astro
//! (site/integrations/post-pdfs.ts):
//!
//!     cargo run --release -- <dist> <site URL>
//!
//! It reads the post's finished HTML, so Markdown and MDX both work, and
//! typesets it with Typst (template.typ is the look). HTML it can't typeset,
//! like an interactive figure, fails the build instead of going missing.

mod images;
mod markup;

use std::{
    fmt::Write as _,
    fs::{self, OpenOptions},
    io::Write as _,
    path::{Path, PathBuf},
    time::Instant,
};

use anyhow::{Context, Result, anyhow, bail};
use rayon::prelude::*;
use typst_as_lib::TypstEngine;
use typst_layout::PagedDocument;
use typst_pdf::PdfOptions;
use url::Url;

fn main() -> Result<()> {
    let started = Instant::now();
    let args: Vec<_> = std::env::args().skip(1).collect();
    let [dist, site] = args.as_slice() else {
        bail!("usage: post-pdfs <dist> <site URL>");
    };
    let dist = fs::canonicalize(dist).with_context(|| format!("no build at {dist}"))?;
    let site = Url::parse(site)?;

    let writing = dist.join("writing");
    if !writing.exists() {
        println!("no published posts, so no PDFs");
        return Ok(());
    }
    let mut posts: Vec<PathBuf> = fs::read_dir(writing)?
        .map(|entry| entry.map(|e| e.path()))
        .collect::<Result<_, _>>()?;
    posts.retain(|path| path.extension().is_some_and(|ext| ext == "html"));
    posts.sort();

    let rules = posts
        .par_iter()
        .map(|post| export(post, &dist, &site).with_context(|| post.display().to_string()))
        .collect::<Result<Vec<_>>>()?;

    // Search engines should list the page, not its PDF
    let mut headers = OpenOptions::new()
        .create(true)
        .append(true)
        .open(dist.join("_headers"))?;
    writeln!(
        headers,
        "# Added by tools/post-pdfs: each PDF points at its page"
    )?;
    headers.write_all(rules.concat().as_bytes())?;

    println!("{} posts -> PDFs in {:.1?}", posts.len(), started.elapsed());
    Ok(())
}

/// Writes one post's PDF and returns its rule for `_headers`.
fn export(post: &Path, dist: &Path, site: &Url) -> Result<String> {
    let slug = post
        .file_stem()
        .and_then(|stem| stem.to_str())
        .context("the file name isn't UTF-8")?;
    let url = site.join(&format!("/writing/{slug}"))?;
    let markup = markup::from_html(&fs::read_to_string(post)?, &url)?;

    let images = markup
        .images
        .par_iter()
        .enumerate()
        .map(|(i, src)| images::load(dist, &url, src, i).with_context(|| format!("image {src}")))
        .collect::<Result<Vec<_>>>()?;

    let mut source = markup.prelude;
    source.push_str(include_str!("template.typ"));
    for (i, image) in images.iter().enumerate() {
        writeln!(
            source,
            "#let image-{i} = image.with({:?}, width: {}pt)",
            image.name, image.width_pt
        )?;
    }
    source.push_str(&markup.body);

    let engine = TypstEngine::builder()
        .main_file(source)
        .fonts(typst_assets::fonts())
        .with_static_file_resolver(
            images
                .iter()
                .map(|image| (image.name.as_str(), image.bytes.as_slice())),
        )
        .build();
    let document: PagedDocument = engine.compile().output.map_err(|e| anyhow!("Typst: {e}"))?;
    // No timestamp: an unchanged post gives the same bytes, so caches keep it
    let pdf = typst_pdf::pdf(&document, &PdfOptions::default())
        .map_err(|errors| anyhow!("PDF export: {errors:?}"))?;
    fs::write(post.with_extension("pdf"), pdf)?;

    Ok(format!(
        "/writing/{slug}.pdf\n  Link: <{url}>; rel=\"canonical\"\n"
    ))
}
