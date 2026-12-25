//! Turns a built post's HTML into Typst markup.
//!
//! Text only ever goes in as an escaped Typst string, so nothing in a post is
//! read as Typst code.

use std::collections::HashSet;

use anyhow::{Context, Result, bail};
use scraper::{ElementRef, Html, Selector, node::Node};
use url::Url;

pub struct Markup {
    /// The variables template.typ uses
    pub prelude: String,
    pub body: String,
    /// `src` of each image; the body calls the nth as `image-n`
    pub images: Vec<String>,
}

struct Converter<'a> {
    url: &'a Url,
    /// Headings that `#links` can point to
    headings: HashSet<&'a str>,
    images: Vec<String>,
}

pub fn from_html(html: &str, url: &Url) -> Result<Markup> {
    let page = Html::parse_document(html);
    let find = |selector: &str| {
        let selector = Selector::parse(selector).expect("a valid selector");
        page.select(&selector)
            .next()
            .with_context(|| format!("no {selector:?}"))
    };
    let article = find("article")?;
    let title: String = find("article > h1")?.text().collect();
    let date = find("article time")?.attr("datetime").context("no date")?;
    let [year, month, day] = date
        .split('-')
        .map(str::parse::<u32>)
        .collect::<Result<Vec<_>, _>>()?[..]
    else {
        bail!("{date} isn't a YYYY-MM-DD date");
    };

    let headings = Selector::parse("h2[id], h3[id], h4[id]").expect("a valid selector");
    let mut converter = Converter {
        url,
        headings: article
            .select(&headings)
            .filter_map(|h| h.attr("id"))
            .collect(),
        images: Vec::new(),
    };
    let body = converter.children(article)?;
    Ok(Markup {
        prelude: format!(
            "#let title = {}\n#let date = {}\n#let day = datetime(year: {year}, month: {month}, day: {day})\n#let url = {}\n",
            string(title.trim()),
            string(date),
            string(url.as_str()),
        ),
        body,
        images: converter.images,
    })
}

impl Converter<'_> {
    fn children(&mut self, parent: ElementRef) -> Result<String> {
        let mut out = String::new();
        for child in parent.children() {
            match child.value() {
                Node::Text(text) => {
                    let mut text = collapse(text);
                    if !INLINE.contains(&parent.value().name()) {
                        // Whitespace at the edges of a block, or between blocks, means nothing
                        if child.prev_sibling().is_none() || text == " " && !holds_text(parent) {
                            text = text.trim_start().to_owned();
                        }
                        if child.next_sibling().is_none() {
                            text = text.trim_end().to_owned();
                        }
                    }
                    if !text.is_empty() {
                        out.push('#');
                        out.push_str(&string(&text));
                    }
                }
                Node::Element(_) => {
                    out += &self.element(ElementRef::wrap(child).expect("an element"))?;
                }
                _ => {}
            }
        }
        Ok(out)
    }

    fn element(&mut self, el: ElementRef) -> Result<String> {
        // The page's own title, date and controls: template.typ has its own
        let is_control = el.attr("download").is_some() || el.attr("data-post-contents").is_some();
        if is_control || el.attr("hidden").is_some() || el.value().classes().any(|c| c == "byline")
        {
            return Ok(String::new());
        }
        Ok(match el.value().name() {
            "h1" | "script" | "style" | "button" => String::new(),
            "p" => self.paragraph(el)?,
            name @ ("h2" | "h3" | "h4") => {
                let level = &name[1..];
                let label = el.attr("id").map(|id| format!("#label({})", string(id)));
                format!(
                    "\n#heading(level: {level})[{}]{}\n",
                    self.children(el)?,
                    label.unwrap_or_default()
                )
            }
            "em" | "i" => format!("#emph[{}]", self.children(el)?),
            "strong" | "b" => format!("#strong[{}]", self.children(el)?),
            "del" | "s" => format!("#strike[{}]", self.children(el)?),
            "sup" => format!("#super[{}]", self.children(el)?),
            "sub" => format!("#sub[{}]", self.children(el)?),
            "br" => "#linebreak()".into(),
            "hr" => "\n#line(length: 100%, stroke: 0.5pt)\n".into(),
            "a" => self.link(el)?,
            "code" => format!("#raw({})", string(&el.text().collect::<String>())),
            "pre" => format!(
                "\n#raw(block: true, lang: {}, {})\n",
                el.attr("data-language").map_or("none".into(), string),
                string(el.text().collect::<String>().trim_end()),
            ),
            "blockquote" => format!("\n#quote(block: true)[{}]\n", self.children(el)?),
            "ul" => format!("\n#list{}\n", self.items(el)?),
            "ol" => {
                let start = el.attr("start").unwrap_or("1").parse::<u32>()?;
                format!("\n#enum(start: {start}){}\n", self.items(el)?)
            }
            "table" => self.table(el)?,
            "img" => {
                let src = el.attr("src").context("an image has no src")?;
                self.images.push(src.to_owned());
                format!(
                    "#image-{}(alt: {})",
                    self.images.len() - 1,
                    string(el.attr("alt").unwrap_or(""))
                )
            }
            "figcaption" => format!("\n#emph[{}]\n", self.children(el)?),
            "article" | "section" | "div" | "figure" | "span" | "time" => self.children(el)?,
            other => {
                bail!(
                    "no PDF version of <{other}>: teach tools/site-files/src/pdf/markup.rs about it"
                )
            }
        })
    }

    fn paragraph(&mut self, el: ElementRef) -> Result<String> {
        let body = self.children(el)?;
        // An image stays on the page with its caption, and a bold line used as a
        // heading with its text
        Ok(match only_child(el) {
            _ if body.is_empty() => body,
            Some("img" | "strong") => format!("\n#block(sticky: true)[{body}]\n"),
            _ => format!("\n#par[{body}]\n"),
        })
    }

    fn link(&mut self, el: ElementRef) -> Result<String> {
        let body = self.children(el)?;
        let Some(href) = el.attr("href") else {
            return Ok(body);
        };
        let target = match href.strip_prefix('#') {
            Some(id) if self.headings.contains(id) => format!("label({})", string(id)),
            _ => string(self.url.join(href)?.as_str()),
        };
        Ok(format!("#link({target})[{body}]"))
    }

    /// `[first][second]`, the arguments of `#list` and `#enum`
    fn items(&mut self, list: ElementRef) -> Result<String> {
        list.child_elements()
            .map(|item| Ok(format!("[{}]", self.children(item)?)))
            .collect()
    }

    fn table(&mut self, table: ElementRef) -> Result<String> {
        let row = Selector::parse("tr").expect("a valid selector");
        let (mut columns, mut header, mut cells) = (0, String::new(), String::new());
        for row in table.select(&row) {
            let mut line = String::new();
            for cell in row.child_elements() {
                let body = self.children(cell)?;
                line += &match cell.value().name() {
                    "th" => ["[#strong[", &body, "]], "].concat(),
                    _ => ["[", &body, "], "].concat(),
                };
            }
            columns = columns.max(row.child_elements().count());
            if header.is_empty() && row.child_elements().all(|c| c.value().name() == "th") {
                header = format!("table.header({line}), ");
            } else {
                cells += &line;
            }
        }
        let widths = "1fr, ".repeat(columns);
        Ok(format!("\n#table(columns: ({widths}), {header}{cells})\n"))
    }
}

const INLINE: [&str; 13] = [
    "a",
    "b",
    "code",
    "del",
    "em",
    "i",
    "s",
    "span",
    "strong",
    "sub",
    "sup",
    "time",
    "figcaption",
];

/// Whether an element's own text is prose, rather than whitespace between blocks.
fn holds_text(el: ElementRef) -> bool {
    matches!(
        el.value().name(),
        "p" | "li" | "td" | "th" | "h2" | "h3" | "h4"
    )
}

/// The only thing in an element, if that is one element.
fn only_child(el: ElementRef<'_>) -> Option<&str> {
    let mut children = el
        .children()
        .filter(|c| !matches!(c.value(), Node::Text(t) if t.trim().is_empty()));
    let first = children.next()?.value().as_element()?.name();
    children.next().is_none().then_some(first)
}

fn collapse(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
        match c {
            ' ' | '\t' | '\n' | '\r' if out.ends_with(' ') => {}
            ' ' | '\t' | '\n' | '\r' => out.push(' '),
            _ => out.push(c),
        }
    }
    out
}

/// A Typst string literal.
fn string(text: &str) -> String {
    let mut out = String::from('"');
    for c in text.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            _ => out.push(c),
        }
    }
    out.push('"');
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn convert(content: &str) -> Result<Markup> {
        let html = format!(
            "<article><h1>T</h1><p class=byline><time datetime=2026-10-08></time></p>{content}</article>"
        );
        from_html(&html, &Url::parse("https://alexkan.xyz/writing/t").unwrap())
    }

    #[test]
    fn text_is_never_read_as_typst_code() {
        let body = convert(r#"<p>#read("/etc/passwd") \"] #panic()</p>"#)
            .unwrap()
            .body;
        assert_eq!(
            body,
            "\n#par[#\"#read(\\\"/etc/passwd\\\") \\\\\\\"] #panic()\"]\n"
        );
    }

    #[test]
    fn links_are_absolute_or_point_inside_the_pdf() {
        let body = convert("<h2 id=a>A</h2><p><a href=/work>w</a><a href=#a>a</a></p>")
            .unwrap()
            .body;
        assert!(
            body.contains(r#"#link("https://alexkan.xyz/work")"#),
            "{body}"
        );
        assert!(body.contains(r#"#link(label("a"))"#), "{body}");
    }

    #[test]
    fn html_it_cannot_typeset_is_an_error() {
        let error = convert("<canvas></canvas>").err().unwrap().to_string();
        assert!(error.contains("<canvas>"), "{error}");
    }

    #[test]
    fn site_controls_are_left_out() {
        let body = convert(
            "<p><a download href=/x.pdf>Export</a></p><div data-post-contents>Contents</div>",
        )
        .unwrap()
        .body;
        assert_eq!(body, "");
    }
}
