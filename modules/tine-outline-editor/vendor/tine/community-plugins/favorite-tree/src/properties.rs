//! Markdown page-header property lines.
//!
//! Tine materializes a page's property preamble as an ordinary first root when
//! the user opens the page-header editor (click the page title or its property
//! rows). A plugin command can rewrite that one focused block, so this module
//! deliberately works on a properties-only block and never guesses at a body
//! block that merely happens to contain `key:: value` lines.

/// One accepted property line in a properties-only block.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Property {
    /// Lowercased for case-insensitive lookup, like Tine's property reader.
    pub key: String,
    pub value: String,
    /// Zero-based line index in the original block text.
    pub line: usize,
}

/// Split text into lines while remembering whether the file used CRLF and
/// whether a trailing newline was present. Rejoining is byte-faithful apart
/// from the lines the caller actually changes.
fn split_lines(raw: &str) -> (Vec<String>, bool, bool) {
    let crlf = raw.contains("\r\n");
    let trailing = raw.ends_with('\n');
    let mut lines: Vec<String> = raw
        .split('\n')
        .map(|line| line.strip_suffix('\r').unwrap_or(line).to_string())
        .collect();
    if trailing {
        lines.pop();
    }
    (lines, crlf, trailing)
}

fn join_lines(lines: &[String], crlf: bool, trailing: bool) -> String {
    let eol = if crlf { "\r\n" } else { "\n" };
    let mut text = lines.join(eol);
    if trailing && !lines.is_empty() {
        text.push_str(eol);
    }
    text
}

/// Block-scoped keys that Tine excludes from the page-header predicate
/// (`BLOCK_SCOPED_PROPERTY_KEYS`, mirroring tine-store's model rule). A block
/// that is only `tine.view:: table` or `id:: …` is a table/query/ordinary block,
/// not a page preamble; writing page properties onto it would corrupt it.
const BLOCK_SCOPED_KEYS: &[&str] = &[
    "id",
    "heading",
    "collapsed",
    "background-color",
    "logseq.order-list-type",
    "tine.view",
    "tine.header",
    "tine.col-widths",
    "tine.col-aggregates",
    "tine.group-by",
    "tine.group-field",
    "tine.table-widths",
    "tine.columns",
    "tine.block-columns",
    "tine.filter",
    "tine.sort",
    "tine.sample",
    "tine.result-kinds",
];

fn is_block_scoped(key: &str) -> bool {
    BLOCK_SCOPED_KEYS.contains(&key)
}

/// A Markdown property line at column zero. `key` is returned with the file's
/// own spelling; values are trimmed. Indented lines, code fences, Org
/// directives, headings and `#tag::` prose are not properties.
fn property_line(line: &str) -> Option<(&str, String)> {
    if line.starts_with(' ') || line.starts_with('\t') {
        return None;
    }
    let position = line.find("::")?;
    let key = line[..position].trim_end();
    if key.is_empty() {
        return None;
    }
    if key
        .chars()
        .any(|c| c.is_whitespace() || c.is_control() || c == ':')
    {
        return None;
    }
    if key.starts_with('#')
        || key.starts_with('-')
        || key.starts_with('*')
        || key.starts_with('+')
        || key.starts_with('|')
        || key.starts_with('>')
    {
        return None;
    }
    Some((key, line[position + 2..].trim().to_string()))
}

fn line_key(line: &str) -> Option<&str> {
    property_line(line).map(|(key, _)| key)
}

fn key_matches(line: &str, key: &str) -> bool {
    line_key(line)
        .map(|candidate| candidate.to_lowercase() == key.to_lowercase())
        .unwrap_or(false)
}

/// Parse a properties-only block. `None` means the block has body content (or
/// text that is not a property), which is the signal every command uses before
/// touching page metadata. An empty or blank block is a valid empty preamble.
pub fn parse(raw: &str) -> Option<Vec<Property>> {
    let (lines, _, _) = split_lines(raw);
    let mut properties = Vec::new();
    for (line_index, line) in lines.iter().enumerate() {
        if line.trim().is_empty() {
            continue;
        }
        let (key, value) = property_line(line)?;
        let lowered = key.to_lowercase();
        if is_block_scoped(&lowered) {
            return None;
        }
        properties.push(Property {
            key: lowered,
            value,
            line: line_index,
        });
    }
    Some(properties)
}

/// First value for `key`, case-insensitively.
pub fn get(raw: &str, key: &str) -> Option<String> {
    parse(raw)?
        .into_iter()
        .find(|property| property.key == key.to_lowercase())
        .map(|property| property.value)
}

/// Set `key` to `value`. The first matching line is replaced in place with the
/// file's own key spelling, later duplicates are dropped, and a new key is
/// prepended (Logseq's page-property insertion order, which Tine follows).
pub fn set(raw: &str, key: &str, value: &str) -> String {
    if raw.trim().is_empty() {
        return format!("{key}:: {}", value.trim());
    }
    let (lines, crlf, trailing) = split_lines(raw);
    let mut replaced = false;
    let mut output = Vec::with_capacity(lines.len() + 1);
    for line in lines {
        match property_line(&line) {
            Some((existing_key, _)) if existing_key.to_lowercase() == key.to_lowercase() => {
                if !replaced {
                    output.push(format!("{existing_key}:: {}", value.trim()));
                    replaced = true;
                }
            }
            _ => output.push(line),
        }
    }
    if !replaced {
        let at = output
            .iter()
            .position(|line| !line.trim().is_empty())
            .unwrap_or(0);
        output.insert(at, format!("{key}:: {}", value.trim()));
    }
    join_lines(&output, crlf, trailing)
}

/// Remove every line for `key`. A removal of the first property also drops the
/// blank separators that would otherwise detach the remaining header, mirroring
/// Tine's page-property writer. A block left with only blank lines becomes
/// empty because a properties-only block has no body to preserve.
pub fn remove(raw: &str, key: &str) -> String {
    let (lines, crlf, trailing) = split_lines(raw);
    let removed_first = lines
        .first()
        .map(|line| key_matches(line, key))
        .unwrap_or(false);
    let mut output: Vec<String> = lines
        .into_iter()
        .filter(|line| !key_matches(line, key))
        .collect();
    if removed_first {
        while output
            .first()
            .map(|line| line.trim().is_empty())
            .unwrap_or(false)
        {
            output.remove(0);
        }
    }
    if output.iter().all(|line| line.trim().is_empty()) {
        return String::new();
    }
    join_lines(&output, crlf, trailing)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_only_a_properties_block() {
        let properties = parse("alias:: book\nfixed:: 100\n\nicon:: 📚").unwrap();
        assert_eq!(properties.len(), 3);
        assert_eq!(properties[1].key, "fixed");
        assert_eq!(properties[1].value, "100");
        assert_eq!(properties[1].line, 1);
        assert!(parse("Body text\nalias:: book").is_none());
        assert!(parse("  alias:: book").is_none());
        assert!(parse("```\nalias:: book\n```").is_none());
        assert!(parse("#+alias: book").is_none());
        assert!(parse("").is_some());
    }

    #[test]
    fn block_scoped_keys_are_not_page_headers() {
        assert!(parse("tine.view:: table\ntine.table-widths:: prop%3Atest=171").is_none());
        assert!(parse("id:: 1234-5678\nheading:: true").is_none());
        // Page-level schema keys remain legitimate page-header properties.
        assert!(parse("tine.fields:: a,b\ntine.type:: sheet").is_some());
    }

    #[test]
    fn keys_are_case_insensitive_and_spelling_is_preserved() {
        let raw = "Alias:: book\nfixed:: 7\nFIXED:: 9";
        assert_eq!(get(raw, "FIXED").as_deref(), Some("7"));
        let next = set(raw, "Fixed", "12");
        assert_eq!(next, "Alias:: book\nfixed:: 12");
        assert_eq!(remove(&next, "FIXED"), "Alias:: book");
    }

    #[test]
    fn a_new_property_is_prepended_like_tines_page_writer() {
        assert_eq!(
            set("alias:: book\nicon:: 📚", "fixed", "0"),
            "fixed:: 0\nalias:: book\nicon:: 📚"
        );
        assert_eq!(set("", "fixed", "0"), "fixed:: 0");
        assert_eq!(set("  \n", "fixed", "0"), "fixed:: 0");
    }

    #[test]
    fn crlf_and_trailing_newlines_survive_edits() {
        let raw = "alias:: book\r\nfixed:: 3\r\n";
        assert_eq!(set(raw, "fixed", "4"), "alias:: book\r\nfixed:: 4\r\n");
        assert_eq!(remove(raw, "fixed"), "alias:: book\r\n");
    }

    #[test]
    fn remove_drops_a_leading_separator_but_keeps_inner_blank_lines() {
        assert_eq!(remove("fixed:: 1\n\nalias:: book", "fixed"), "alias:: book");
        assert_eq!(
            remove("alias:: book\n\nfixed:: 1\nicon:: 📚", "fixed"),
            "alias:: book\n\nicon:: 📚"
        );
        assert_eq!(remove("fixed:: 1\n", "fixed"), "");
    }

    #[test]
    fn colon_in_values_does_not_break_the_key() {
        let properties = parse("source:: https://example.com/a::b").unwrap();
        assert_eq!(properties[0].key, "source");
        assert_eq!(properties[0].value, "https://example.com/a::b");
    }
}
