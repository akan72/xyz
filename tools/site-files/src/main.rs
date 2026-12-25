//! Finishes a build of the site: writes the files made from the pages Astro
//! just built. `npm run build` runs it (site/integrations/site-files.ts):
//!
//!     cargo run --release -- <dist> <site URL>
//!
//! Run it from the repository's root, whose git history dates the pages.

use std::{fs, path::Path, time::Instant};

use anyhow::{Context, Result, bail};
use site_files::{agent_files, pdf};
use url::Url;

fn main() -> Result<()> {
    let started = Instant::now();
    let args: Vec<_> = std::env::args().skip(1).collect();
    let [dist, site] = args.as_slice() else {
        bail!("usage: site-files <dist> <site URL>");
    };
    let dist = fs::canonicalize(dist).with_context(|| format!("no build at {dist}"))?;
    let site = Url::parse(site)?;

    let pages = agent_files::write(Path::new("."), &dist, &site)?;
    println!("{pages} pages -> Markdown copies, llms.txt, llms-full.txt, sitemap.xml, _headers");
    let posts = pdf::write(&dist, &site)?;
    println!("{posts} posts -> PDFs in {:.1?}", started.elapsed());
    Ok(())
}
