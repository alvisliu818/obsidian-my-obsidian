//! Obsidian-format page properties: the YAML frontmatter ⇄ Tine preamble map.
//!
//! Obsidian keeps a page's own properties in a YAML frontmatter block:
//!
//! ```text
//! ---
//! title: A page
//! tags: [alpha, beta]
//! ---
//! ```
//!
//! Tine — its editor, page-properties panel, outline parser, query engine and
//! block index — reads a page's properties as Logseq `key:: value` lines in the
//! pre-block. This module is the one translation between the two, so everything
//! downstream keeps reading a preamble:
//!
//!   - [`preamble`]: the header a page carries to the editor, as Tine's `key::`
//!     lines;
//!   - [`fold`]: a preamble the editor saved, folded back into the file's own
//!     header line by line, so comments, ordering, quoting and every key the
//!     editor never saw survive a save.
//!
//! Scalars, empty values and sequences of scalars are shown as ordinary
//! property lines. A value a line cannot hold — a nested map, a list of maps, a
//! block scalar, an anchored value or a value with an inline comment — is shown
//! as a JSON-wrapped raw YAML fragment instead:
//!
//! ```text
//! cover:: {"yaml":"cover:\n  image: photo.png"}
//! ```
//!
//! That keeps every top-level key visible and editable in Tine. The fragment is
//! the entry's own source lines, so an untouched value still round-trips byte
//! for byte; editing the fragment replaces exactly those lines. `tine.*` keys
//! are Tine's own page metadata and stay hidden, except
//! `tine.journal-sections`, which marks the page whose queries show under
//! today's journal.
//!
//! The format is detected per file: a header at the very top of the file means
//! Obsidian properties; a Logseq page is left exactly as it was.

/// A `key:: value` line of a preamble: the editor's view of one property.
pub fn preamble_pairs(text: &str) -> Vec<(String, String)> {
    let mut entries = Vec::new();
    for line in text.split('\n') {
        let line = line.strip_suffix('\r').unwrap_or(line);
        let Some((key, value)) = property_line(line) else {
            break;
        };
        entries.push((key.to_owned(), value.trim().to_owned()));
    }
    entries
}

/// `(key, value)` when `line` is a Logseq page-property line at column zero.
fn property_line(line: &str) -> Option<(&str, &str)> {
    let first = line.chars().next()?;
    if first.is_whitespace() || first == '#' || first == ':' {
        return None;
    }
    let at = line.find("::")?;
    let key = line[..at].trim();
    if key.is_empty() || key.contains(':') {
        return None;
    }
    Some((key, &line[at + 2..]))
}

/// Whether `text` opens with an Obsidian YAML frontmatter fence.
pub fn has_header(text: &str) -> bool {
    leading_fence(text).is_some()
}

/// The inner lines of a header at the very top of `text`, and whether it closes.
fn leading_fence(text: &str) -> Option<Vec<&str>> {
    let mut lines = text.split('\n');
    let first = lines.next()?;
    if !is_fence_line(first) {
        return None;
    }
    let mut inner = Vec::new();
    for line in lines {
        let line = line.strip_suffix('\r').unwrap_or(line);
        if is_fence_line(line) {
            return Some(inner);
        }
        inner.push(line);
    }
    // An unterminated fence is prose, not a header: Obsidian would not read it
    // as properties either.
    None
}

fn is_fence_line(line: &str) -> bool {
    let line = line.strip_suffix('\r').unwrap_or(line);
    line.trim_end_matches([' ', '\t']) == "---"
}

/// `tine.*` keys are Tine's own metadata; the journal-sections marker is the one
/// that must persist because it is what finds the page again.
fn hidden_key(key: &str) -> bool {
    let key = key.trim().to_ascii_lowercase();
    key.starts_with("tine.") && key != "tine.journal-sections"
}

/// Keys Obsidian itself reads as a list, for properties first written in Tine.
fn list_key(key: &str) -> bool {
    matches!(
        key.trim().to_ascii_lowercase().as_str(),
        "tags" | "tag" | "aliases" | "alias" | "cssclasses"
    )
}

/// A value the editor cannot put on one `key::` line is carried as a JSON
/// object with this key holding the entry's original YAML lines.
const RAW_VALUE_KEY: &str = "yaml";

#[derive(Clone, Copy, PartialEq, Eq)]
enum ValueKind {
    Scalar,
    List,
    Null,
    /// Anything the editor cannot round-trip through a `key::` line.
    Other,
}

struct HeaderBlock<'a> {
    /// The physical lines this entry owns, first one included.
    lines: Vec<&'a str>,
    key: Option<String>,
    kind: ValueKind,
    /// Inline value as written, without key and colon.
    value: &'a str,
    items: Vec<String>,
}

impl HeaderBlock<'_> {
    fn is_entry(&self) -> bool {
        self.key.is_some()
    }

    /// The value the editor shows for this entry.
    fn editor_value(&self) -> String {
        match self.kind {
            ValueKind::List => self.items.join(", "),
            ValueKind::Null => String::new(),
            ValueKind::Other => raw_payload(&self.lines),
            ValueKind::Scalar => unquote(self.value),
        }
    }

    fn representable(&self) -> bool {
        self.key
            .as_deref()
            .is_some_and(|key| !hidden_key(key))
    }
}

/// One read of a header's inner lines, grouped into entries and raw lines.
fn parse_header<'a>(inner: &[&'a str]) -> Vec<HeaderBlock<'a>> {
    let mut blocks: Vec<HeaderBlock<'_>> = Vec::new();
    for line in inner {
        let starts_entry = !line.starts_with([' ', '\t'])
            && line.trim_end() != ""
            && !line.starts_with('#')
            && !line.starts_with("- ")
            && line.contains(':');
        if !starts_entry {
            match blocks.last_mut() {
                Some(last) => last.lines.push(line),
                None => blocks.push(HeaderBlock {
                    lines: vec![line],
                    key: None,
                    kind: ValueKind::Other,
                    value: "",
                    items: Vec::new(),
                }),
            }
            continue;
        }
        let at = line.find(':').unwrap_or(line.len());
        let key = line[..at].trim().to_owned();
        let value = line[at + 1..].trim_start();
        blocks.push(HeaderBlock {
            lines: vec![line],
            key: Some(key),
            kind: ValueKind::Scalar,
            value,
            items: Vec::new(),
        });
    }
    for block in &mut blocks {
        if !block.is_entry() {
            continue;
        }
        if block.lines.len() > 1 {
            let items: Vec<&str> = block.lines[1..]
                .iter()
                .map(|line| line.trim_start())
                .collect();
            // A sequence of scalars only: `- - a` is a list of lists, and a
            // nested map under an empty key is a map — neither is a value the
            // editor can put on one `key::` line.
            let all_items = block.value.trim().is_empty()
                && items
                    .iter()
                    .all(|item| (*item == "-" || item.starts_with("- ")) && block_item_is_scalar(item));
            if all_items {
                block.kind = ValueKind::List;
                block.items = items
                    .iter()
                    .map(|item| unquote(item.trim_start_matches('-').trim()))
                    .collect();
            } else {
                block.kind = ValueKind::Other;
            }
        } else {
            block.kind = classify(block.value);
            if block.kind == ValueKind::List {
                block.items = flow_items(block.value).unwrap_or_default();
            }
        }
    }
    blocks
}

/// Whether a block-list item is one scalar, not a nested list or mapping.
fn block_item_is_scalar(item: &str) -> bool {
    let body = item.trim_start_matches('-').trim();
    !body.is_empty() && !body.starts_with('-') && !body.contains(": ") && !body.ends_with(':')
}

fn classify(value: &str) -> ValueKind {
    let value = value.trim();
    if value.is_empty() || value == "~" || value.eq_ignore_ascii_case("null") {
        return ValueKind::Null;
    }
    if matches!(value.chars().next(), Some('|' | '>' | '&' | '*' | '!' | '{')) {
        return ValueKind::Other;
    }
    if value.contains(" #") && !value.starts_with(['"', '\'']) {
        return ValueKind::Other;
    }
    if value.starts_with('[') {
        if !value.ends_with(']') || flow_items(value).is_none() {
            return ValueKind::Other;
        }
        return ValueKind::List;
    }
    ValueKind::Scalar
}

/// Items of a flow sequence (`[a, "b, c"]`), as written; `None` when nested.
fn flow_items(value: &str) -> Option<Vec<String>> {
    let value = value.trim();
    let body = value.strip_prefix('[')?.strip_suffix(']')?;
    let mut items = Vec::new();
    let mut current = String::new();
    let mut quote: Option<char> = None;
    let mut chars = body.chars().peekable();
    while let Some(ch) = chars.next() {
        match quote {
            Some(open) => {
                current.push(ch);
                if ch == open && !current.ends_with(&format!("\\{open}")) {
                    quote = None;
                }
            }
            None => match ch {
                '"' | '\'' => {
                    quote = Some(ch);
                    current.push(ch);
                }
                '[' | '{' | ']' => return None,
                ',' => {
                    items.push(unquote(current.trim()));
                    current.clear();
                }
                _ => current.push(ch),
            },
        }
    }
    if quote.is_some() {
        return None;
    }
    items.push(unquote(current.trim()));
    if items.len() == 1 && items[0].is_empty() {
        return Some(Vec::new());
    }
    Some(items)
}

/// Strip the YAML quoting from a scalar as written.
fn unquote(text: &str) -> String {
    let value = text.trim();
    if value.len() >= 2 && value.starts_with('"') && value.ends_with('"') {
        if let Ok(parsed) = serde_json::from_str::<String>(value) {
            return parsed;
        }
        return value[1..value.len() - 1].to_owned();
    }
    if value.len() >= 2 && value.starts_with('\'') && value.ends_with('\'') {
        return value[1..value.len() - 1].replace("''", "'");
    }
    value.to_owned()
}

/// Encode a complex entry's source lines as the one-line JSON the editor shows.
fn raw_payload(lines: &[&str]) -> String {
    let text = lines.join("\n");
    serde_json::json!({ RAW_VALUE_KEY: text }).to_string()
}

/// Decode an edited raw fragment back into the lines that replace the entry.
fn raw_lines(value: &str) -> Option<Vec<String>> {
    let parsed: serde_json::Value = serde_json::from_str(value.trim()).ok()?;
    let text = parsed.get(RAW_VALUE_KEY)?.as_str()?;
    Some(
        text.split('\n')
            .map(|line| line.strip_suffix('\r').unwrap_or(line).to_owned())
            .collect(),
    )
}

/// The preamble the editor should see for a disk header.
///
/// `None` when the text carries no header, and also when nothing in the header
/// can be expressed as a property line: in both cases the editor has no
/// properties to show, and the header stays in the file untouched.
pub fn preamble(text: &str) -> Option<String> {
    let inner = leading_fence(text)?;
    let lines: Vec<String> = parse_header(&inner)
        .iter()
        .filter(|block| block.representable())
        .map(|block| {
            let value = block.editor_value();
            let key = block.key.clone().unwrap_or_default();
            if value.is_empty() {
                format!("{key}::")
            } else {
                format!("{key}:: {value}")
            }
        })
        .collect();
    (!lines.is_empty()).then(|| lines.join("\n"))
}

/// Merge `preamble` into the header at the top of `original`, line by line.
///
/// Keys the editor kept are written where the header has them (unchanged ones
/// keep their exact bytes), keys it removed disappear, keys it added are
/// appended, and every line the editor never saw stays as it was. `None` when
/// no property is left, which removes the header.
pub fn fold(preamble: &str, original: &str) -> Option<String> {
    let pairs = preamble_pairs(preamble);
    if !has_header(original) {
        return header_of(&pairs);
    }
    let inner = leading_fence(original)?;
    let mut lines: Vec<String> = Vec::new();
    let mut written = std::collections::HashSet::new();
    for block in parse_header(&inner) {
        let Some(key) = block.key.clone() else {
            lines.extend(block.lines.iter().map(|line| line.to_string()));
            continue;
        };
        if !block.representable() {
            lines.extend(block.lines.iter().map(|line| line.to_string()));
            continue;
        }
        let Some((_, value)) = pairs.iter().find(|(name, _)| *name == key) else {
            continue; // deleted in the editor
        };
        written.insert(key);
        if *value == block.editor_value() {
            lines.extend(block.lines.iter().map(|line| line.to_string()));
        } else if block.kind == ValueKind::Other {
            lines.extend(rewritten_raw_lines(&block, value));
        } else {
            lines.push(rewritten_line(&block, value));
        }
    }
    for (key, value) in &pairs {
        if written.contains(key) || (hidden_key(key) && key.to_ascii_lowercase() != "tine.journal-sections") {
            continue;
        }
        lines.push(new_line(key, value));
    }
    while lines.first().is_some_and(|line| line.trim().is_empty()) {
        lines.remove(0);
    }
    while lines.last().is_some_and(|line| line.trim().is_empty()) {
        lines.pop();
    }
    if lines.is_empty() {
        return None;
    }
    Some(format!("---\n{}\n---", lines.join("\n")))
}

/// A fresh header for properties written on a page that had none.
fn header_of(pairs: &[(String, String)]) -> Option<String> {
    let lines: Vec<String> = pairs
        .iter()
        .filter(|(key, _)| !hidden_key(key) || key.to_ascii_lowercase() == "tine.journal-sections")
        .map(|(key, value)| new_line(key, value))
        .collect();
    (!lines.is_empty()).then(|| format!("---\n{}\n---", lines.join("\n")))
}

/// An edited raw entry: the JSON fragment's YAML lines when they still describe
/// the same key, otherwise the typed text as that key's scalar value.
fn rewritten_raw_lines(block: &HeaderBlock<'_>, value: &str) -> Vec<String> {
    let key = block.key.clone().unwrap_or_default();
    let Some(raw) = raw_lines(value) else {
        return vec![if value.trim().is_empty() {
            format!("{key}:")
        } else {
            format!("{key}: {}", yaml_scalar(value.trim()))
        }];
    };
    let keeps_key = raw
        .first()
        .is_some_and(|line| line.trim_start().starts_with(&format!("{key}:")));
    if keeps_key {
        return raw;
    }
    vec![if raw.iter().all(|line| line.trim().is_empty()) {
        format!("{key}:")
    } else {
        format!("{key}: {}", yaml_scalar(&raw.join("\n")))
    }]
}

/// An edited value, keeping the entry's own shape (list stays a list, a number
/// stays a number) where the new text still fits it.
fn rewritten_line(block: &HeaderBlock<'_>, value: &str) -> String {
    let key = block.key.clone().unwrap_or_default();
    if block.kind == ValueKind::List {
        let items: Vec<&str> = value
            .split(',')
            .map(str::trim)
            .filter(|item| !item.is_empty())
            .collect();
        if items.is_empty() {
            return format!("{key}: []");
        }
        let rendered: Vec<String> = items.iter().map(|item| yaml_scalar(item)).collect();
        return format!("{key}: [{}]", rendered.join(", "));
    }
    if value.trim().is_empty() {
        return format!("{key}:");
    }
    let original = block.value.trim();
    let boolean = original.eq_ignore_ascii_case("true") || original.eq_ignore_ascii_case("false");
    let new_value = value.trim();
    if block.kind == ValueKind::Scalar && is_number(original) && is_number(new_value) {
        return format!("{key}: {new_value}");
    }
    if block.kind == ValueKind::Scalar
        && boolean
        && (new_value.eq_ignore_ascii_case("true") || new_value.eq_ignore_ascii_case("false"))
    {
        return format!("{key}: {}", new_value.to_ascii_lowercase());
    }
    format!("{key}: {}", yaml_scalar(new_value))
}

/// A new property in the header's own YAML: lists for the keys Obsidian reads
/// as lists, a plain scalar otherwise.
fn new_line(key: &str, value: &str) -> String {
    if value.trim().is_empty() {
        return format!("{key}:");
    }
    let lower = key.trim().to_ascii_lowercase();
    if lower == "tine.journal-sections" && matches!(value.trim().to_ascii_lowercase().as_str(), "true" | "false") {
        return format!("{key}: {}", value.trim().to_ascii_lowercase());
    }
    if list_key(key) {
        let items: Vec<&str> = value
            .split(',')
            .map(str::trim)
            .filter(|item| !item.is_empty())
            .collect();
        if items.is_empty() {
            return format!("{key}: []");
        }
        let rendered: Vec<String> = items.iter().map(|item| yaml_scalar(item)).collect();
        return format!("{key}: [{}]", rendered.join(", "));
    }
    format!("{key}: {}", yaml_scalar(value))
}

fn is_number(text: &str) -> bool {
    let text = text.trim();
    let rest = text.strip_prefix('-').unwrap_or(text);
    !rest.is_empty()
        && rest.chars().all(|ch| ch.is_ascii_digit() || ch == '.')
        && rest.matches('.').count() <= 1
        && !rest.starts_with('.')
        && !rest.ends_with('.')
}

/// One scalar as YAML, quoted only when it must be.
fn yaml_scalar(value: &str) -> String {
    let value = value.trim();
    if value.is_empty() {
        return "\"\"".to_owned();
    }
    let leading = matches!(value.chars().next(), Some('-' | '?' | ':' | '&' | '*' | '!' | '|' | '>' | '#' | '[' | '{' | '%' | '@' | '`' | ','));
    let inner = value.chars().any(|ch| {
        matches!(
            ch,
            ':' | '#' | '[' | ']' | '{' | '}' | '&' | '*' | '!' | '|' | '>' | '\'' | '"' | '%' | '@' | '`' | ','
        )
    });
    let reserved = matches!(
        value.to_ascii_lowercase().as_str(),
        "true" | "false" | "null" | "yes" | "no" | "on" | "off" | "~"
    );
    if !leading && !inner && !reserved && !is_number(value) {
        return value.to_owned();
    }
    serde_json::to_string(value).unwrap_or_else(|_| format!("\"{value}\""))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn header(inner: &str) -> String {
        format!("---\n{inner}\n---")
    }

    #[test]
    fn folding_a_raw_fragment_twice_keeps_one_entry() {
        let original = "---\ntitle: 属性探针\ncover:\n  image: photo.png\nnote: kept # 注释\n---\n\n- 第一块\n";
        let preamble = "title:: 属性探针\ncover:: {\"yaml\":\"cover:\\n  image: photo.png\"}\nnote:: {\"yaml\":\"note: kept # 注释\"}";
        let once = fold(preamble, original).expect("header");
        let twice = fold(preamble, &once).expect("header");
        assert_eq!(once, twice);
        assert_eq!(twice.matches("cover:").count(), 1);
    }

    #[test]
    fn turns_scalars_lists_and_empty_values_into_property_lines() {
        let text = header(
            "title: 属性探针\nstatus: draft\nrating: 5\ndone: true\ntags: [alpha, beta]\nempty:\ncreated: 2026-12-07",
        );
        assert_eq!(
            preamble(&text).as_deref(),
            Some("title:: 属性探针\nstatus:: draft\nrating:: 5\ndone:: true\ntags:: alpha, beta\nempty::\ncreated:: 2026-12-07"),
        );
    }

    #[test]
    fn unquotes_and_joins_block_lists() {
        let text = header("title: \"A: B\"\ntags:\n  - alpha\n  - beta");
        assert_eq!(preamble(&text).as_deref(), Some("title:: A: B\ntags:: alpha, beta"));
    }

    #[test]
    fn keeps_a_quoted_item_and_a_link_item_intact() {
        let text = header("tags:\n  - \"a, b\"\n  - 'c'\nparent: \"[[父页面]]\"");
        assert_eq!(
            preamble(&text).as_deref(),
            Some("tags:: a, b, c\nparent:: [[父页面]]"),
        );
    }

    #[test]
    fn a_list_of_lists_is_shown_as_a_raw_yaml_fragment() {
        let text = header("matrix:\n  - - a\n    - b\ntitle: visible");
        let shown = preamble(&text).unwrap();
        assert!(shown.contains("matrix:: {\"yaml\":"));
        assert!(shown.contains("title:: visible"));
        assert_eq!(fold(&shown, &text).unwrap(), text);
    }

    #[test]
    fn a_block_list_of_maps_is_a_raw_fragment_not_a_scalar_list() {
        let text = header("authors:\n  - name: alvis\n    role: owner\ntags:\n  - alpha");
        let shown = preamble(&text).unwrap();
        assert!(shown.contains("authors:: {\"yaml\":"));
        assert!(shown.contains("tags:: alpha"));
        assert_eq!(fold(&shown, &text).unwrap(), text);
    }

    #[test]
    fn a_plain_comma_string_stays_a_scalar() {
        let text = header("tags: alpha, beta");
        let shown = preamble(&text).unwrap();
        assert_eq!(shown, "tags:: alpha, beta");
        // Written back it stays the string it was, not a YAML list.
        assert_eq!(fold(&shown, &text).unwrap(), text);
    }

    #[test]
    fn complex_values_are_visible_as_raw_fragments_and_stay_hidden_only_as_tine_keys() {
        let text = header(
            "cover:\n  image: photo.png\nbody: |\n  two lines\nnote: kept # comment\ntine.col-widths: 1,2\ntitle: visible",
        );
        let shown = preamble(&text).unwrap();
        assert!(shown.contains("cover:: {\"yaml\":"));
        assert!(shown.contains("body:: {\"yaml\":"));
        assert!(shown.contains("note:: {\"yaml\":"));
        assert!(!shown.contains("tine.col-widths"));
        assert!(shown.contains("title:: visible"));
        assert_eq!(fold(&shown, &text).unwrap(), text);
    }

    #[test]
    fn an_edited_raw_fragment_replaces_the_entries_lines() {
        let text = header("cover:\n  image: photo.png\ntitle: visible");
        let shown = preamble(&text).unwrap();
        let edited = shown.replace("photo.png", "new.png");
        let folded = fold(&edited, &text).unwrap();
        assert_eq!(folded, header("cover:\n  image: new.png\ntitle: visible"));
    }

    #[test]
    fn a_page_without_a_header_has_no_preamble() {
        assert_eq!(preamble("title:: native\n\n- block"), None);
        assert_eq!(preamble("---\n\n- block"), None);
    }

    #[test]
    fn an_emptied_preamble_removes_every_key_now_that_all_are_visible() {
        let text = header("cover:\n  image: photo.png\ntitle: 探针");
        assert_eq!(fold("", &text), None);
    }

    #[test]
    fn a_deleted_property_disappears_and_an_added_one_is_appended() {
        let text = header("title: 探针\nstatus: draft");
        let folded = fold("title:: 探针\nowner:: alvis", &text).unwrap();
        assert_eq!(folded, header("title: 探针\nowner: alvis"));
    }

    #[test]
    fn an_untouched_header_round_trips_byte_for_byte() {
        let text = header("tags:\n  - alpha\n  - beta\ntitle: \"quoted\"\ncover:\n  image: photo.png");
        let preamble = preamble(&text).unwrap();
        assert_eq!(fold(&preamble, &text).unwrap(), text);
    }

    #[test]
    fn a_changed_number_stays_a_number_and_a_changed_string_is_quoted() {
        let text = header("rating: 5\ncode: \"007\"");
        let folded = fold("rating:: 6\ncode:: 008", &text).unwrap();
        assert_eq!(folded, header("rating: 6\ncode: \"008\""));
        let folded = fold("code:: a: b", &header("code: x")).unwrap();
        assert_eq!(folded, header("code: \"a: b\""));
    }

    #[test]
    fn a_list_key_typed_with_commas_becomes_a_yaml_list() {
        let folded = fold("tags:: alpha, beta", "").expect("a new header");
        assert_eq!(folded, header("tags: [alpha, beta]"));
    }

    #[test]
    fn the_journal_sections_marker_persists_despite_the_hidden_prefix() {
        let folded = fold("tine.journal-sections:: true", "").unwrap();
        assert_eq!(folded, header("tine.journal-sections: true"));
    }



}
