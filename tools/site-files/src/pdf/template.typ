// The look of every post's PDF. main.rs defines `title`, `date`, `day` and
// `url` above this, and adds the post's own content after it.
#set document(title: title, author: "Alex Kan", date: day)
#set page(
  paper: "us-letter",
  margin: 1in,
  footer: context {
    set text(9pt, fill: luma(40%))
    link(url, url.trim("https://", at: start))
    h(1fr)
    counter(page).display("1 / 1", both: true)
  },
)
#set text(font: "Libertinus Serif", size: 11pt, lang: "en")
#set par(leading: 0.7em, spacing: 1.3em)
#set list(indent: 0.8em)
#set enum(indent: 0.8em)
#set table(stroke: (x: none, top: none, bottom: 0.5pt + luma(60%)), inset: 6pt)
#show link: set text(fill: rgb("#0000ee"))
#show heading: set block(above: 1.5em, below: 0.8em)
#show raw: set text(font: "DejaVu Sans Mono", size: 8.5pt)
#show raw.where(block: true): block.with(fill: luma(96%), inset: 8pt, width: 100%)

#block(below: 0.6em, text(18pt, weight: "bold", title))
#block(below: 2em, text(fill: luma(40%), date))
