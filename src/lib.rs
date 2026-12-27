use link_preview::{SITE_HOST, WWW_HOST};
use worker::*;

mod link_preview;
mod vesta;

const NOT_FOUND_MARKDOWN: &str = "# Page not found\n\nThe requested resource does not exist on Alex Kan's personal website.\n\nSee the [site guide](https://alexkan.xyz/llms.txt) or [sitemap](https://alexkan.xyz/sitemap.xml) to find an available page.\n";

// Cig IDs go from 1 -> 9996
const CIG_MIN: u32 = 1;
const CIG_MAX: u32 = 9996;

// Site routes pass through the Worker for content negotiation and Markdown
// 404s. Public bundles and VM files are served directly by the asset router.
#[event(fetch)]
async fn fetch(req: Request, env: Env, _ctx: Context) -> Result<Response> {
    // Route panics to stack trace via wrangler tail
    std::panic::set_hook(Box::new(|panic| console_error!("{panic}")));

    let url = req.url()?;
    let path = url.path();
    let read_request = matches!(req.method(), Method::Get | Method::Head);
    let markdown = read_request && wants_markdown(req.headers().get("accept")?.as_deref());
    let head = req.method() == Method::Head;

    if url.host_str() == Some(WWW_HOST) {
        // Ask the asset layer which slash variants really have a canonical
        // path, rather than stripping slashes from directories or missing URLs.
        let location = if read_request && path != "/" && path.ends_with('/') {
            let response = env.assets("ASSETS")?.fetch_request(req).await?;
            if response.status_code() == 307 {
                response.headers().get("location")?
            } else {
                None
            }
        } else {
            None
        };
        let canonical = bare_domain_url(url, location.as_deref())?;
        // 308 keeps a POST a POST; a 301 would let clients turn it into a GET
        return Response::redirect_with_status(canonical, if read_request { 301 } else { 308 });
    }

    // The retired price API exposes nothing, regardless of flags or method.
    if path == "/api/vesta" || path.starts_with("/api/vesta/") {
        return Ok(Response::empty()?.with_status(404));
    }

    // Replace base Cig with random one on button click (returns raw URL for preload)
    if path == "/image" {
        let id = CIG_MIN + (js_sys::Math::random() * f64::from(CIG_MAX)) as u32;
        return Response::ok(format!("/cig/{id}"));
    }

    if let Some(id_str) = path.strip_prefix("/cig/") {
        // Validate Cig IDs
        if let Ok(id) = id_str.parse::<u32>() {
            if (CIG_MIN..=CIG_MAX).contains(&id) {
                // Fetch image from R2
                let bucket = env.bucket("BUCKET")?;
                if let Some(obj) = bucket
                    .get(format!("cig-collection/{id}.jpg"))
                    .execute()
                    .await?
                {
                    let body = obj
                        .body()
                        .ok_or_else(|| Error::from("R2 object had no body"))?;
                    let mut res = Response::from_body(body.response_body()?)?;
                    let headers = res.headers_mut();
                    // Add Edge Caching: 24hr Browser TTL & 1yr CDN TTL (allows purging updates)
                    headers.set("content-type", "image/jpeg")?;
                    headers.set("cache-control", "public, max-age=86400, s-maxage=31536000")?;
                    return Ok(res);
                }
            }
        }
    }

    let assets = env.assets("ASSETS")?;
    let page_md = markdown_path(path).filter(|_| read_request);

    // Serve the page's generated Markdown copy to clients that ask for it (AI agents)
    if let Some(md_path) = &page_md {
        if markdown {
            let mut md_url = url.clone();
            md_url.set_path(md_path);
            // Same method and headers, so HEAD and If-None-Match (304) keep working
            let mut init = RequestInit::new();
            init.with_method(req.method())
                .with_headers(req.headers().clone());
            let res = assets
                .fetch_request(Request::new_with_init(md_url.as_str(), &init)?)
                .await?;
            if matches!(res.status_code(), 200 | 304) {
                return vary_on_accept(res);
            }
        }
    }

    // Every HTML page gets link-preview tags; see link_preview.rs. Missing paths
    // get 404.html with a 404 status (not_found_handling = "404-page").
    // Only the canonical path: /projects/ gets the asset layer's redirect below
    let render_vesta = path == "/projects" && req.method() == Method::Get && vesta::enabled(&env);
    let asset_request = if render_vesta {
        // A static-asset 304 would bypass the current KV snapshot. Conditional
        // validators belong to the sample asset, not this rendered page.
        let headers = req.headers().clone();
        headers.delete("if-none-match")?;
        headers.delete("if-modified-since")?;
        let mut init = RequestInit::new();
        init.with_method(Method::Get).with_headers(headers);
        Request::new_with_init(url.as_str(), &init)?
    } else {
        req
    };
    let mut res = assets.fetch_request(asset_request).await?;
    // The asset layer sends /about/ and /about.html to /about with a 307. Those
    // never change, so say so: a 301 tells search engines to drop the variant.
    if res.status_code() == 307 {
        if let Some(location) = res.headers().get("location")? {
            return Response::redirect_with_status(url.join(&location)?, 301);
        }
    }
    if path == "/terminal-explore" {
        let origin = url.origin().ascii_serialization();
        let headers = res.headers().clone();
        headers.set(
            "content-security-policy",
            &format!(
                "default-src 'none'; sandbox allow-scripts; frame-ancestors 'self'; \
                 base-uri 'none'; form-action 'none'; connect-src 'none'; \
                 script-src {origin}/_astro/; worker-src blob:; style-src 'unsafe-inline'"
            ),
        )?;
        headers.set("referrer-policy", "no-referrer")?;
        return Ok(res.with_headers(headers));
    }
    if path == "/terminal-embed" {
        let origin = url.origin().ascii_serialization();
        let headers = res.headers().clone();
        headers.set(
            "content-security-policy",
            &format!(
                "default-src 'none'; sandbox allow-scripts; frame-ancestors 'self'; \
                 base-uri 'none'; form-action 'none'; \
                 script-src {origin}/_astro/ 'wasm-unsafe-eval'; \
                 worker-src blob:; \
                 style-src {origin}/_astro/ 'unsafe-inline'; \
                 connect-src {origin}/terminal-assets/; font-src {origin}/terminal-assets/"
            ),
        )?;
        headers.set("referrer-policy", "no-referrer")?;
        return Ok(res.with_headers(headers));
    }
    if read_request && res.status_code() == 404 {
        if markdown {
            res = Response::ok(if head { "" } else { NOT_FOUND_MARKDOWN })?.with_status(404);
            res.headers_mut()
                .set("content-type", "text/markdown; charset=utf-8")?;
            res.headers_mut().set("x-robots-tag", "noindex")?;
            res.headers_mut()
                .set("link", "</llms.txt>; rel=\"describedby\"")?;
        }
        return vary_on_accept(res);
    }
    let is_html = res
        .headers()
        .get("content-type")?
        .is_some_and(|t| t.starts_with("text/html"));
    if is_html && res.status_code() == 200 {
        let origin = link_preview::origin(&url);
        let mut html = link_preview::add_tags(&res.text().await?, &origin, path);
        if render_vesta {
            html = vesta::render(html, &env).await;
        }
        let hsts = res.headers().get("strict-transport-security")?;
        res = Response::from_html(html)?;
        // From public/_headers; a rebuilt response would otherwise drop it
        if let Some(hsts) = hsts {
            res.headers_mut().set("strict-transport-security", &hsts)?;
        }
        if render_vesta {
            res.headers_mut()
                .set("cache-control", "public, max-age=60, s-maxage=60")?;
        }
    }
    match page_md {
        Some(_) if res.status_code() != 404 => vary_on_accept(res),
        _ => Ok(res),
    }
}

fn bare_domain_url(mut url: Url, asset_location: Option<&str>) -> Result<Url> {
    if let Some(target) = asset_location.and_then(|location| url.join(location).ok()) {
        if target.origin() == url.origin() {
            url.set_path(target.path());
        }
    }
    url.set_host(Some(SITE_HOST))?;
    url.set_scheme("https").ok();
    Ok(url)
}

// Path of a page's Markdown copy: / -> /index.md, /ideology -> /ideology.md.
// None for paths with a dot, which are files, not pages. Keep in sync with
// markdown_path in scripts/sitegen.py.
fn markdown_path(path: &str) -> Option<String> {
    if path.contains('.') {
        None
    } else if path.ends_with('/') {
        Some(format!("{path}index.md"))
    } else {
        Some(format!("{path}.md"))
    }
}

// True when the Accept header explicitly lists text/markdown and ranks it at
// least as high as HTML. Browsers never list text/markdown, so get HTML.
fn wants_markdown(accept: Option<&str>) -> bool {
    let accept = accept.unwrap_or_default().to_ascii_lowercase();
    let (mut markdown, mut html, mut text_any, mut any) = (0.0_f32, None, None, None);
    for range in accept.split(',') {
        let mut params = range.split(';').map(str::trim);
        let media_type = params.next().unwrap_or_default();
        let q = params
            .find_map(|p| p.strip_prefix("q=")?.parse().ok())
            .unwrap_or(1.0);
        match media_type {
            "text/markdown" => markdown = markdown.max(q),
            "text/html" => html = Some(q),
            "text/*" => text_any = Some(q),
            "*/*" => any = Some(q),
            _ => {}
        }
    }
    // HTML's weight comes from its most specific matching range
    markdown > 0.0 && markdown >= html.or(text_any).or(any).unwrap_or(0.0)
}

// Pages come as HTML or Markdown depending on Accept, so caches must key on it
fn vary_on_accept(res: Response) -> Result<Response> {
    // Headers on a fetched response are immutable; copy them first
    let headers = res.headers().clone();
    headers.append("vary", "Accept")?;
    Ok(res.with_headers(headers))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn combines_www_and_asset_redirects_without_losing_the_query() {
        for scheme in ["http", "https"] {
            let url = Url::parse(&format!("{scheme}://{WWW_HOST}/about/?ref=site")).unwrap();
            assert_eq!(
                bare_domain_url(url, Some("/about")).unwrap().as_str(),
                "https://alexkan.xyz/about?ref=site"
            );
        }
    }

    #[test]
    fn preserves_the_path_without_a_usable_asset_redirect() {
        let url = Url::parse("https://www.alexkan.xyz/not-found/").unwrap();
        for location in [None, Some("https://example.com/"), Some("http://[")] {
            assert_eq!(
                bare_domain_url(url.clone(), location).unwrap().as_str(),
                "https://alexkan.xyz/not-found/"
            );
        }
    }

    #[test]
    fn markdown_paths() {
        assert_eq!(markdown_path("/").as_deref(), Some("/index.md"));
        assert_eq!(markdown_path("/ideology").as_deref(), Some("/ideology.md"));
        assert_eq!(markdown_path("/notes/").as_deref(), Some("/notes/index.md"));
        assert_eq!(markdown_path("/ideology.html"), None);
        assert_eq!(markdown_path("/llms.txt"), None);
        assert_eq!(markdown_path("/v1.2/"), None);
    }

    #[test]
    fn accept_negotiation() {
        assert!(wants_markdown(Some("text/markdown")));
        assert!(wants_markdown(Some(
            "text/markdown, text/html;q=0.9, */*;q=0.8"
        )));
        assert!(wants_markdown(Some("TEXT/Markdown;Q=0.5, */*;q=0.1")));
        assert!(!wants_markdown(Some(
            "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8"
        )));
        assert!(!wants_markdown(Some("text/html, text/markdown;q=0.9")));
        assert!(!wants_markdown(Some("text/markdown;q=0")));
        assert!(!wants_markdown(Some("*/*")));
        assert!(!wants_markdown(Some("text/markdown;q=0.1, */*")));
        assert!(!wants_markdown(Some("text/*, text/markdown;q=0.5")));
        assert!(wants_markdown(Some("text/markdown, text/html;q=0.5, */*")));
        assert!(!wants_markdown(None));
    }
}
