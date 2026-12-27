//! Turns part of a page into Markdown, with the rules of
//! [Turndown](https://github.com/mixmark-io/turndown) 7.2, set to `#` headings,
//! `-` bullets and fenced code, which made these files before. Tables, which it
//! would break up into a line per cell, become Markdown tables.

use ego_tree::{NodeId, NodeRef};
use scraper::{Html, Node};

const BLOCK: [&str; 47] = [
    "address",
    "article",
    "aside",
    "audio",
    "blockquote",
    "body",
    "canvas",
    "center",
    "dd",
    "dir",
    "div",
    "dl",
    "dt",
    "fieldset",
    "figcaption",
    "figure",
    "footer",
    "form",
    "frameset",
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "h6",
    "header",
    "hgroup",
    "hr",
    "html",
    "isindex",
    "li",
    "main",
    "menu",
    "nav",
    "noframes",
    "noscript",
    "ol",
    "output",
    "p",
    "pre",
    "section",
    "table",
    "tbody",
    "td",
    "tfoot",
    "th",
    "ul",
];
const VOID: [&str; 16] = [
    "area", "base", "br", "col", "command", "embed", "hr", "img", "input", "keygen", "link",
    "meta", "param", "source", "track", "wbr",
];
const MEANINGFUL_WHEN_BLANK: [&str; 11] = [
    "a", "table", "thead", "tbody", "tfoot", "th", "td", "iframe", "script", "audio", "video",
];

type Ref<'a> = NodeRef<'a, Node>;

/// The content of an element as Markdown.
pub fn from_element(doc: &mut Html, root: NodeId) -> String {
    collapse_whitespace(doc, root);
    let output = children(doc.tree.get(root).expect("the root"), false);
    let output = output.trim_start_matches(['\t', '\r', '\n']);
    output.trim_end_matches(is_space).to_owned()
}

fn tag(node: Ref<'_>) -> &str {
    node.value().as_element().map_or("", |el| el.name())
}

fn attr<'a>(node: Ref<'a>, name: &str) -> Option<&'a str> {
    node.value().as_element()?.attr(name)
}

fn is_block(node: Ref) -> bool {
    BLOCK.contains(&tag(node)) || matches!(tag(node), "thead" | "tr")
}

/// Whitespace as JavaScript's `\s` has it.
fn is_space(c: char) -> bool {
    c == '\u{feff}' || (c != '\u{85}' && c.is_whitespace())
}

fn is_ascii_space(c: char) -> bool {
    matches!(c, ' ' | '\t' | '\r' | '\n')
}

fn text(node: Ref) -> String {
    node.descendants()
        .filter_map(|n| n.value().as_text())
        .map(|t| &**t)
        .collect()
}

/// Drops the whitespace a browser wouldn't show, outside `<pre>`.
fn collapse_whitespace(doc: &mut Html, root: NodeId) {
    let is_pre = |doc: &Html, id| tag(doc.tree.get(id).expect("a node")) == "pre";
    let parent = |doc: &Html, id| doc.tree.get(id).and_then(|n| n.parent()).map(|n| n.id());
    let after = |doc: &Html, id| {
        let node = doc.tree.get(id).expect("a node");
        node.next_sibling()
            .or(node.parent())
            .expect("inside the root")
            .id()
    };
    let next = |doc: &Html, prev: Option<NodeId>, id: NodeId| {
        if prev.is_some_and(|prev| parent(doc, prev) == Some(id)) || is_pre(doc, id) {
            return after(doc, id);
        }
        doc.tree
            .get(id)
            .and_then(|n| n.first_child())
            .map_or_else(|| after(doc, id), |n| n.id())
    };
    let get = |doc: &Html, id| {
        doc.tree
            .get(id)
            .and_then(|n| n.value().as_text().map(|t| t.to_string()))
    };
    let set = |doc: &mut Html, id, text: &str| {
        if let Node::Text(node) = doc.tree.get_mut(id).expect("a node").value() {
            node.text = text.into();
        }
    };
    let trim_end = |doc: &mut Html, id| {
        let text = get(doc, id).unwrap_or_default();
        set(doc, id, text.strip_suffix(' ').unwrap_or(&text));
    };

    if !doc.tree.get(root).expect("the root").has_children() || is_pre(doc, root) {
        return;
    }
    let mut last_text: Option<NodeId> = None;
    let mut keep_leading = false;
    let mut prev = None;
    let mut node = next(doc, None, root);
    while node != root {
        if let Some(text) = get(doc, node) {
            let mut text = collapse_spaces(&text);
            let after_space =
                last_text.is_none_or(|id| get(doc, id).unwrap_or_default().ends_with(' '));
            if after_space && !keep_leading && text.starts_with(' ') {
                text.remove(0);
            }
            if text.is_empty() {
                let following = after(doc, node);
                doc.tree.get_mut(node).expect("a node").detach();
                node = following;
                continue;
            }
            set(doc, node, &text);
            last_text = Some(node);
        } else if doc.tree.get(node).expect("a node").value().is_element() {
            let el = doc.tree.get(node).expect("a node");
            if is_block(el) || tag(el) == "br" {
                if let Some(text) = last_text.take() {
                    trim_end(doc, text);
                }
                keep_leading = false;
            } else if VOID.contains(&tag(el)) || tag(el) == "pre" {
                last_text = None;
                keep_leading = true;
            } else if last_text.is_some() {
                keep_leading = false;
            }
        } else {
            let following = after(doc, node);
            doc.tree.get_mut(node).expect("a node").detach();
            node = following;
            continue;
        }
        let following = next(doc, prev, node);
        prev = Some(node);
        node = following;
    }
    if let Some(id) = last_text {
        trim_end(doc, id);
        if get(doc, id).is_some_and(|text| text.is_empty()) {
            doc.tree.get_mut(id).expect("a node").detach();
        }
    }
}

fn collapse_spaces(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut in_space = false;
    for c in text.chars() {
        if !is_ascii_space(c) {
            out.push(c);
        } else if !in_space {
            out.push(' ');
        }
        in_space = is_ascii_space(c);
    }
    out
}

fn children(parent: Ref, in_code: bool) -> String {
    let mut out = String::new();
    for node in parent.children() {
        let part = match node.value() {
            Node::Text(text) if in_code => text.to_string(),
            Node::Text(text) => escape(text),
            Node::Element(_) => element(node, in_code),
            _ => continue,
        };
        out = join(&out, &part);
    }
    out
}

/// Joins two pieces with the larger of the gaps they ask for, up to a blank line.
fn join(before: &str, after: &str) -> String {
    let (start, end) = (
        before.trim_end_matches('\n'),
        after.trim_start_matches('\n'),
    );
    let gap = (before.len() - start.len())
        .max(after.len() - end.len())
        .min(2);
    [start, &"\n\n"[..gap], end].concat()
}

fn element(node: Ref, in_code: bool) -> String {
    if tag(node) == "table" {
        return table(node);
    }
    let in_code = in_code || tag(node) == "code";
    let content = children(node, in_code);
    let (leading, trailing) = flanking_whitespace(node);
    let content = if leading.is_empty() && trailing.is_empty() {
        &content
    } else {
        content.trim_matches(is_space)
    };
    [leading, replacement(node, content), trailing].concat()
}

/// A table with one line per row. Markdown needs a header row, so a table
/// without one gets an empty one.
fn table(node: Ref) -> String {
    let is_cell = |node: &Ref| matches!(tag(*node), "th" | "td");
    let mut rows = Vec::new();
    let mut has_header = false;
    for row in node.descendants().filter(|node| tag(*node) == "tr") {
        let mut cells = Vec::new();
        for cell in row.children().filter(is_cell) {
            let content = children(cell, false).replace('|', "\\|");
            cells.push(
                content
                    .split(is_space)
                    .filter(|word| !word.is_empty())
                    .collect::<Vec<_>>()
                    .join(" "),
            );
            let span = attr(cell, "colspan")
                .and_then(|span| span.parse().ok())
                .unwrap_or(1);
            cells.extend((1..span).map(|_| String::new()));
        }
        if rows.is_empty() {
            has_header = row.children().filter(is_cell).all(|cell| tag(cell) == "th");
        }
        if !cells.is_empty() {
            rows.push(cells);
        }
    }
    let columns = rows.iter().map(Vec::len).max().unwrap_or(0);
    if columns == 0 {
        return String::new();
    }
    if !has_header {
        rows.insert(0, Vec::new());
    }
    let mut lines: Vec<String> = rows
        .into_iter()
        .map(|mut cells| {
            cells.resize(columns, String::new());
            format!("| {} |", cells.join(" | "))
        })
        .collect();
    lines.insert(1, format!("|{}", " --- |".repeat(columns)));
    let caption = node.children().find(|child| tag(*child) == "caption");
    let caption = caption.map_or(String::new(), |caption| {
        format!("{}\n\n", children(caption, false).trim())
    });
    format!("\n\n{caption}{}\n\n", lines.join("\n"))
}

fn is_blank(node: Ref) -> bool {
    let shows = |node: Ref| VOID.contains(&tag(node)) || MEANINGFUL_WHEN_BLANK.contains(&tag(node));
    !node.descendants().any(shows) && text(node).chars().all(is_space)
}

/// Whitespace at an inline element's edges, which goes outside its Markdown,
/// unless there is already a space beside it.
fn flanking_whitespace(node: Ref) -> (String, String) {
    if is_block(node) {
        return Default::default();
    }
    let text = text(node);
    let inner = text.trim_start_matches(is_space);
    let leading = &text[..text.len() - inner.len()];
    let trailing = &inner[inner.trim_end_matches(is_space).len()..];

    let after_ascii = leading.trim_start_matches(is_ascii_space);
    let beside = |sibling: Option<Ref>, test: fn(&str) -> bool| {
        sibling.is_some_and(|node| match node.value() {
            Node::Text(text) => test(text),
            Node::Element(_) => !is_block(node) && test(&self::text(node)),
            _ => false,
        })
    };
    let leading =
        if after_ascii.len() < leading.len() && beside(node.prev_sibling(), |t| t.ends_with(' ')) {
            after_ascii
        } else {
            leading
        };
    let before_ascii = trailing.trim_end_matches(is_ascii_space);
    let trailing = if before_ascii.len() < trailing.len()
        && beside(node.next_sibling(), |t| t.starts_with(' '))
    {
        before_ascii
    } else {
        trailing
    };
    (leading.to_owned(), trailing.to_owned())
}

fn replacement(node: Ref, content: &str) -> String {
    let block = |content: &str| format!("\n\n{content}\n\n");
    if is_blank(node) {
        return if is_block(node) {
            block("")
        } else {
            String::new()
        };
    }
    match tag(node) {
        "br" => "  \n".into(),
        heading @ ("h1" | "h2" | "h3" | "h4" | "h5" | "h6") => {
            let level = usize::from(heading.as_bytes()[1] - b'0');
            block(&format!("{} {content}", "#".repeat(level)))
        }
        "blockquote" => block(&format!(
            "> {}",
            content.trim_matches('\n').replace('\n', "\n> ")
        )),
        "ul" | "ol" => {
            let parent = node.parent();
            let last_in_item = parent.is_some_and(|p| tag(p) == "li")
                && !node
                    .next_siblings()
                    .any(|sibling| sibling.value().is_element());
            if last_in_item {
                format!("\n{content}")
            } else {
                block(content)
            }
        }
        "li" => list_item(node, content),
        "pre" if node.first_child().is_some_and(|child| tag(child) == "code") => {
            code_block(node.first_child().expect("a child"))
        }
        "hr" => block("* * *"),
        "a" => match attr(node, "href") {
            Some(href) if !href.is_empty() => {
                format!("[{content}]({}{})", destination(href), title(node))
            }
            _ => content.into(),
        },
        "em" | "i" if content.chars().all(is_space) => String::new(),
        "em" | "i" => format!("_{content}_"),
        "strong" | "b" if content.chars().all(is_space) => String::new(),
        "strong" | "b" => format!("**{content}**"),
        "code" => inline_code(content),
        "img" => match attr(node, "src") {
            Some(src) if !src.is_empty() => {
                let alt = escape(&clean_attribute(attr(node, "alt")));
                format!("![{alt}]({}{})", destination(src), title(node))
            }
            _ => String::new(),
        },
        _ if is_block(node) => block(content),
        _ => content.into(),
    }
}

fn list_item(node: Ref, content: &str) -> String {
    let mut prefix = String::from("-   ");
    if let Some(list) = node.parent().filter(|parent| tag(*parent) == "ol") {
        let index = node
            .prev_siblings()
            .filter(|sibling| sibling.value().is_element())
            .count();
        let start = attr(list, "start")
            .and_then(|start| start.parse().ok())
            .unwrap_or(1);
        prefix = format!("{}.  ", start + index);
    }
    let mut item = content.trim_matches('\n').to_owned();
    if content.ends_with('\n') {
        item.push('\n');
    }
    let item = item.replace('\n', &format!("\n{}", " ".repeat(prefix.len())));
    let end = if node.next_sibling().is_some() {
        "\n"
    } else {
        ""
    };
    format!("{prefix}{item}{end}")
}

fn code_block(code: Ref) -> String {
    let class = attr(code, "class").unwrap_or_default();
    let language = class.split_once("language-").map_or("", |(_, rest)| {
        rest.split(is_space).next().unwrap_or_default()
    });
    let code = text(code);
    // Longer than any fence the code itself starts a line with
    let ticks = |line: &str| line.len() - line.trim_start_matches('`').len();
    let longest = code.lines().map(ticks).max().unwrap_or(0);
    let fence = "`".repeat(if longest >= 3 { longest + 1 } else { 3 });
    format!(
        "\n\n{fence}{language}\n{}\n{fence}\n\n",
        code.strip_suffix('\n').unwrap_or(&code)
    )
}

fn inline_code(content: &str) -> String {
    let content = content.replace("\r\n", " ").replace(['\n', '\r'], " ");
    let spaced = content.len() > 2
        && content.starts_with(' ')
        && content.ends_with(' ')
        && content.contains(|c| c != ' ');
    let pad = if content.starts_with('`') || content.ends_with('`') || spaced {
        " "
    } else {
        ""
    };
    let runs: Vec<usize> = content.split(|c| c != '`').map(str::len).collect();
    let mut length = 1;
    while runs.contains(&length) {
        length += 1;
    }
    let delimiter = "`".repeat(length);
    format!("{delimiter}{pad}{content}{pad}{delimiter}")
}

fn escape(text: &str) -> String {
    let mut out = text.replace('\\', "\\\\").replace('*', "\\*");
    let hashes = out.len() - out.trim_start_matches('#').len();
    if out.starts_with(['-', '=', '>'])
        || out.starts_with("+ ")
        || out.starts_with("~~~")
        || ((1..=6).contains(&hashes) && out[hashes..].starts_with(' '))
    {
        out.insert(0, '\\');
    }
    out = out
        .replace('`', "\\`")
        .replace('[', "\\[")
        .replace(']', "\\]")
        .replace('_', "\\_");
    let digits = out.len() - out.trim_start_matches(|c: char| c.is_ascii_digit()).len();
    if digits > 0 && out[digits..].starts_with(". ") {
        out.insert(digits, '\\');
    }
    out
}

/// Each run of line breaks, with the whitespace after it, as one line break.
fn clean_attribute(value: Option<&str>) -> String {
    let mut out = String::new();
    let mut rest = value.unwrap_or_default();
    while let Some((line, after)) = rest.split_once('\n') {
        out.push_str(line);
        out.push('\n');
        rest = after.trim_start_matches(is_space);
    }
    out + rest
}

fn destination(url: &str) -> String {
    let mut out = String::new();
    for c in url.chars() {
        if matches!(c, '<' | '>' | '(' | ')') {
            out.push('\\');
        }
        out.push(c);
    }
    if out.contains(' ') {
        format!("<{out}>")
    } else {
        out
    }
}

fn title(node: Ref) -> String {
    let title = clean_attribute(attr(node, "title")).replace('"', "\\\"");
    if title.is_empty() {
        title
    } else {
        format!(" \"{title}\"")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn convert(html: &str) -> String {
        let mut doc = Html::parse_fragment(html);
        let root = doc.root_element().id();
        from_element(&mut doc, root)
    }

    #[test]
    fn text_that_looks_like_markdown_is_escaped() {
        assert_eq!(
            convert("<p>1. a_b *c* [d]</p><p># e</p><p>- f</p>"),
            "1\\. a\\_b \\*c\\* \\[d\\]\n\n\\# e\n\n\\- f"
        );
    }

    #[test]
    fn code_keeps_its_text_and_gets_a_long_enough_fence() {
        assert_eq!(
            convert("<p>run <code>a_b `c`</code></p>"),
            "run `` a_b `c` ``"
        );
        assert_eq!(
            convert("<pre><code class=\"language-md\">```\nx\n</code></pre>"),
            "````md\n```\nx\n````"
        );
    }

    #[test]
    fn tables_keep_their_rows_and_columns() {
        assert_eq!(
            convert("<p>x</p><table><thead><tr><th>A</th><th>B</th></tr></thead><tbody>
                <tr><td><p>a | <b>b</b></p></td> <td>c<br>d</td></tr><tr><td>e</td></tr></tbody></table><p>y</p>"),
            "x\n\n| A | B |\n| --- | --- |\n| a \\| **b** | c d |\n| e |  |\n\ny"
        );
        assert_eq!(
            convert(
                "<ul><li>x<table><caption>C</caption><tr><td colspan=2>a</td></tr></table></li></ul>"
            ),
            "-   x\n    \n    C\n    \n    |  |  |\n    | --- | --- |\n    | a |  |"
        );
    }

    #[test]
    fn spaces_move_outside_emphasis_and_lists_nest() {
        assert_eq!(convert("<p>a<b> b </b>c</p>"), "a **b** c");
        assert_eq!(
            convert("<ol start=3><li>a<ul><li>b</li></ul></li><li>c</li></ol>"),
            "3.  a\n    -   b\n4.  c"
        );
    }
}
