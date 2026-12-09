//! The Logseq Favorite Tree `quick-filters::` convention, re-expressed for
//! Tine's page properties.
//!
//! The upstream plugin stores a page's saved filter combinations in a string
//! property such as:
//!
//! ```text
//! quick-filters:: "1 [[Work]] [[Active]]\n[[Personal]]"
//! ```
//!
//! Each line is one combination, `[[page]]` names are the positive filters, and
//! an optional leading number controls the order of the combinations. Tine's
//! Linked References read the ordinary page property `filters:: {"Work" true,
//! "Active" true}`, so a command can apply a stored combination by rewriting
//! that property on the same page-header block.

use crate::properties;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct QuickFilter {
    /// Optional leading number in the stored line; lower numbers sort first.
    pub order: Option<u64>,
    pub pages: Vec<String>,
    /// Line position before sorting, used as a stable tie breaker.
    pub source: usize,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FilterEntry {
    pub name: String,
    pub included: bool,
}

/// A command's decision: optionally a replacement block text, plus a notice.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Outcome {
    pub raw: Option<String>,
    pub message: String,
}

/// Logseq string properties are stored with JSON quoting so they can hold
/// newlines in one `key:: value` line. Hand-written unquoted values keep
/// working, including the common `\n` escape.
pub fn decode_property_string(value: &str) -> String {
    let trimmed = value.trim();
    if trimmed.starts_with('"') && trimmed.ends_with('"') {
        if let Ok(decoded) = serde_json::from_str::<String>(trimmed) {
            return decoded;
        }
    }
    trimmed.replace("\\n", "\n")
}

pub fn encode_property_string(text: &str) -> String {
    serde_json::to_string(text).unwrap_or_else(|_| "\"\"".to_string())
}

/// Scan `[[page]]` links and report whether any non-separator text was left.
/// Separators are whitespace, commas, `+`, `&`, and `#` directly before a link.
fn scan_links(text: &str) -> (Vec<String>, bool) {
    let mut pages = Vec::new();
    let mut residue = String::new();
    let bytes = text.as_bytes();
    let mut index = 0;
    while index < text.len() {
        if bytes[index] == b'[' && text[index..].starts_with("[[") {
            if let Some(close) = text[index + 2..].find("]]") {
                let name = text[index + 2..index + 2 + close].trim();
                if !name.is_empty() {
                    pages.push(name.to_string());
                }
                index += 2 + close + 2;
                continue;
            }
        }
        let ch = text[index..].chars().next().expect("valid utf-8");
        residue.push(ch);
        index += ch.len_utf8();
    }
    let leftover = residue
        .trim_matches(|c: char| c.is_whitespace() || c == ',' || c == '+' || c == '&' || c == '#');
    (pages, !leftover.is_empty())
}

/// A property whose value is a list of `[[page]]` links (Tine's `tags::`,
/// upstream's configurable hierarchy property). Prose is rejected rather than
/// silently turned into a parent.
pub fn page_links(value: &str) -> Vec<String> {
    let (pages, residue) = scan_links(value);
    if residue {
        return Vec::new();
    }
    unique_pages(pages)
}

fn unique_pages(pages: Vec<String>) -> Vec<String> {
    let mut seen = Vec::<String>::new();
    let mut output = Vec::new();
    for page in pages {
        let key = page.to_lowercase();
        if seen.iter().any(|candidate| candidate == &key) {
            continue;
        }
        seen.push(key);
        output.push(page);
    }
    output
}

fn parse_combination(line: &str, source: usize) -> Option<QuickFilter> {
    let mut rest = line.trim();
    if rest.is_empty() {
        return None;
    }
    let digit_end = rest
        .find(|c: char| !c.is_ascii_digit())
        .unwrap_or(rest.len());
    let mut order = None;
    if digit_end > 0 {
        let after = &rest[digit_end..];
        if after.starts_with(char::is_whitespace) {
            order = rest[..digit_end].parse::<u64>().ok();
            rest = after.trim_start();
        }
    }
    let (pages, has_residue) = scan_links(rest);
    if pages.is_empty() || has_residue {
        return None;
    }
    Some(QuickFilter {
        order,
        pages: unique_pages(pages),
        source,
    })
}

/// Parse a stored `quick-filters::` value into combinations, sorted the way the
/// upstream sidebar lists them: numbered rows first (ascending), then unnumbered
/// rows in their authored order.
pub fn parse_quick_filters(value: &str) -> Vec<QuickFilter> {
    let text = decode_property_string(value);
    let mut filters: Vec<QuickFilter> = text
        .lines()
        .enumerate()
        .filter_map(|(source, line)| parse_combination(line, source))
        .collect();
    filters.sort_by(|left, right| {
        left.order
            .unwrap_or(u64::MAX)
            .cmp(&right.order.unwrap_or(u64::MAX))
            .then_with(|| left.source.cmp(&right.source))
    });
    filters
}

/// Tine/Logseq write `filters:: {"Page" true, "Other" false}`. This tolerant
/// reader also accepts a colon and bare unquoted names, but rejects anything it
/// cannot read rather than silently dropping a user's filter.
pub fn parse_filters(value: &str) -> Option<Vec<FilterEntry>> {
    let mut text = value.trim();
    if text.is_empty() {
        return Some(Vec::new());
    }
    if let Some(inner) = text.strip_prefix('{') {
        text = inner;
    }
    if let Some(inner) = text.strip_suffix('}') {
        text = inner;
    }
    let bytes = text.as_bytes();
    let mut index = 0;
    let mut entries = Vec::new();
    while index < text.len() {
        while index < text.len() && (bytes[index].is_ascii_whitespace() || bytes[index] == b',') {
            index += 1;
        }
        if index >= text.len() {
            break;
        }
        let name: String;
        if bytes[index] == b'"' {
            let start = index;
            index += 1;
            let mut escaped = false;
            while index < text.len() {
                match bytes[index] {
                    b'\\' if !escaped => escaped = true,
                    b'"' if !escaped => {
                        index += 1;
                        break;
                    }
                    _ => escaped = false,
                }
                index += 1;
            }
            let token = &text[start..index];
            name = serde_json::from_str::<String>(token).ok()?;
        } else {
            let start = index;
            while index < text.len()
                && !bytes[index].is_ascii_whitespace()
                && bytes[index] != b':'
                && bytes[index] != b','
                && bytes[index] != b'}'
            {
                index += 1;
            }
            name = text[start..index].to_string();
        }
        if name.is_empty() {
            return None;
        }
        while index < text.len() && (bytes[index].is_ascii_whitespace() || bytes[index] == b':') {
            index += 1;
        }
        let rest = &text[index..];
        let consumed = if rest.starts_with("true") {
            index += 4;
            true
        } else if rest.starts_with("false") {
            index += 5;
            false
        } else if rest.starts_with('1') {
            index += 1;
            true
        } else if rest.starts_with('0') {
            index += 1;
            false
        } else {
            return None;
        };
        entries.push(FilterEntry {
            name,
            included: consumed,
        });
    }
    Some(entries)
}

pub fn active_pages(entries: &[FilterEntry]) -> Vec<String> {
    unique_pages(
        entries
            .iter()
            .filter(|entry| entry.included)
            .map(|entry| entry.name.clone())
            .collect(),
    )
}

pub fn filters_value(pages: &[String]) -> String {
    if pages.is_empty() {
        return "{}".to_string();
    }
    let fields: Vec<String> = pages
        .iter()
        .map(|page| match serde_json::to_string(page) {
            Ok(quoted) => format!("{quoted} true"),
            Err(_) => String::new(),
        })
        .filter(|field| !field.is_empty())
        .collect();
    format!("{{{}}}", fields.join(", "))
}

/// Compare page sets the way Tine resolves page identity: case-insensitive,
/// order-independent, with duplicates ignored.
pub fn same_pages(left: &[String], right: &[String]) -> bool {
    let normalize = |pages: &[String]| {
        let mut keys: Vec<String> = pages.iter().map(|page| page.to_lowercase()).collect();
        keys.sort();
        keys.dedup();
        keys
    };
    normalize(left) == normalize(right)
}

pub(crate) fn describe(pages: &[String]) -> String {
    let mut text = pages
        .iter()
        .take(3)
        .map(|page| page.as_str())
        .collect::<Vec<_>>()
        .join(" + ");
    if pages.len() > 3 {
        text.push_str(&format!(" + {} more", pages.len() - 3));
    }
    let mut chars = text.chars();
    let truncated: String = chars.by_ref().take(400).collect();
    if chars.next().is_some() {
        format!("{truncated}…")
    } else {
        text
    }
}

fn not_a_header() -> String {
    "This command edits page properties. Click the page title or its property rows to open the page-header editor, then run the command again.".to_string()
}

/// Apply the next saved combination. With no active combination, the first one
/// applies; after the last one, filters are cleared. A manual filter that no
/// saved combination matches starts the cycle at the first combination.
pub fn cycle(raw: &str) -> Result<Outcome, String> {
    let properties = properties::parse(raw).ok_or_else(not_a_header)?;
    let stored = properties
        .iter()
        .find(|property| property.key == "quick-filters")
        .map(|property| property.value.clone())
        .ok_or_else(|| {
            "This page has no quick-filters:: property. Add one such as \
             quick-filters:: \"[[Work]] [[Active]]\" first."
                .to_string()
        })?;
    let combinations = parse_quick_filters(&stored);
    if combinations.is_empty() {
        return Err(
            "quick-filters:: has no readable [[page]] combination; nothing was changed."
                .to_string(),
        );
    }
    let current_value = properties
        .iter()
        .find(|property| property.key == "filters")
        .map(|property| property.value.clone())
        .unwrap_or_default();
    let current = parse_filters(&current_value).ok_or_else(|| {
        "The page's filters:: property is not readable; nothing was changed.".to_string()
    })?;
    let active = active_pages(&current);
    let active_index = combinations
        .iter()
        .position(|combination| same_pages(&combination.pages, &active));
    let (next, message) = match active_index {
        None => (
            Some(0usize),
            format!(
                "Applied quick filter: {}.",
                describe(&combinations[0].pages)
            ),
        ),
        Some(index) if index + 1 < combinations.len() => (
            Some(index + 1),
            format!(
                "Applied quick filter: {}.",
                describe(&combinations[index + 1].pages)
            ),
        ),
        Some(_) => (None, "Cleared linked-reference filters.".to_string()),
    };
    let replacement = match next {
        Some(index) => properties::set(raw, "filters", &filters_value(&combinations[index].pages)),
        None => properties::set(raw, "filters", "{}"),
    };
    if replacement == raw {
        return Ok(Outcome {
            raw: None,
            message: "No change.".to_string(),
        });
    }
    Ok(Outcome {
        raw: Some(replacement),
        message,
    })
}

/// Append the page's current positive Linked References filters to
/// `quick-filters::`. This is the reverse of the upstream rows: build a filter
/// with Tine's chips, save it once, and cycle it later from the command palette.
pub fn save_current(raw: &str) -> Result<Outcome, String> {
    let properties = properties::parse(raw).ok_or_else(not_a_header)?;
    let stored_filters = properties
        .iter()
        .find(|property| property.key == "filters")
        .map(|property| property.value.clone())
        .ok_or_else(|| {
            "This page has no filters:: property. Apply a Linked References filter first."
                .to_string()
        })?;
    let current = parse_filters(&stored_filters).ok_or_else(|| {
        "The page's filters:: property is not readable; nothing was saved.".to_string()
    })?;
    let positive = active_pages(&current);
    if positive.is_empty() {
        return Err(
            "The Linked References filter has no included pages, so there is nothing to save."
                .to_string(),
        );
    }
    let quick_value = properties
        .iter()
        .find(|property| property.key == "quick-filters")
        .map(|property| property.value.clone());
    let existing = quick_value
        .as_deref()
        .map(parse_quick_filters)
        .unwrap_or_default();
    if existing
        .iter()
        .any(|combination| same_pages(&combination.pages, &positive))
    {
        return Ok(Outcome {
            raw: None,
            message: format!("Quick filter already saved: {}.", describe(&positive)),
        });
    }
    let mut text = quick_value
        .as_deref()
        .map(decode_property_string)
        .unwrap_or_default()
        .trim_end_matches('\n')
        .to_string();
    if !text.is_empty() {
        text.push('\n');
    }
    text.push_str(
        &positive
            .iter()
            .map(|page| format!("[[{page}]]"))
            .collect::<Vec<_>>()
            .join(" "),
    );
    let replacement = properties::set(raw, "quick-filters", &encode_property_string(&text));
    Ok(Outcome {
        raw: Some(replacement),
        message: format!("Saved quick filter: {}.", describe(&positive)),
    })
}

/// Exposed for the pin command's "already pinned" check.
pub fn fixed_matches(raw: &str, expected: u32) -> bool {
    properties::get(raw, "fixed")
        .and_then(|value| value.trim().parse::<u64>().ok())
        .map(|value| value == u64::from(expected))
        .unwrap_or(false)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_logseq_string_properties() {
        assert_eq!(
            decode_property_string("\"1 [[Work]] [[Active]]\\n[[Personal]]\""),
            "1 [[Work]] [[Active]]\n[[Personal]]"
        );
        assert_eq!(
            decode_property_string("[[Work]] [[Active]]"),
            "[[Work]] [[Active]]"
        );
        assert_eq!(decode_property_string("\"bad\\q\""), "\"bad\\q\"");
    }

    #[test]
    fn parses_numbered_and_unnumbered_combinations_in_display_order() {
        let filters =
            parse_quick_filters("\"[[Personal]]\\n10 [[Later]]\\n1 [[Work]] [[Active]]\"");
        assert_eq!(filters.len(), 3);
        assert_eq!(filters[0].pages, vec!["Work", "Active"]);
        assert_eq!(filters[0].order, Some(1));
        assert_eq!(filters[1].pages, vec!["Later"]);
        assert_eq!(filters[2].pages, vec!["Personal"]);
        assert_eq!(filters[2].order, None);
    }

    #[test]
    fn rejects_prose_and_incomplete_links() {
        assert!(parse_quick_filters("note [[Work]]").is_empty());
        assert!(parse_quick_filters("[[Work]").is_empty());
        assert!(parse_quick_filters("1 [[Work]]").len() == 1);
        assert!(parse_quick_filters("[[Work]], [[Home]]").len() == 1);
        assert!(parse_quick_filters("#[[Work]] [[Home]]").len() == 1);
    }

    #[test]
    fn parses_tines_filters_property_in_several_shapes() {
        let entries = parse_filters("{\"Work\" true, \"Active\" false}").unwrap();
        assert_eq!(entries.len(), 2);
        assert!(entries[0].included);
        assert!(!entries[1].included);
        assert!(parse_filters("{}").unwrap().is_empty());
        assert_eq!(parse_filters("{\"A\": true}").unwrap()[0].name, "A");
        assert_eq!(parse_filters("{B 1}").unwrap()[0].name, "B");
        assert!(parse_filters("{\"A\" maybe}").is_none());
    }

    #[test]
    fn writes_canonical_filters_json() {
        assert_eq!(filters_value(&[]), "{}");
        assert_eq!(
            filters_value(&["Work".to_string(), "A \"quote\"".to_string()]),
            "{\"Work\" true, \"A \\\"quote\\\"\" true}"
        );
    }

    #[test]
    fn cycles_from_none_through_all_then_clears() {
        let raw = "quick-filters:: \"[[A]] [[B]]\\n[[C]]\"";
        let first = cycle(raw).unwrap();
        assert_eq!(
            first.raw.as_deref(),
            Some("filters:: {\"A\" true, \"B\" true}\nquick-filters:: \"[[A]] [[B]]\\n[[C]]\"")
        );
        let second = cycle(first.raw.as_deref().unwrap()).unwrap();
        assert_eq!(
            second.raw.as_deref(),
            Some("filters:: {\"C\" true}\nquick-filters:: \"[[A]] [[B]]\\n[[C]]\"")
        );
        let third = cycle(second.raw.as_deref().unwrap()).unwrap();
        assert_eq!(
            third.raw.as_deref(),
            Some("filters:: {}\nquick-filters:: \"[[A]] [[B]]\\n[[C]]\"")
        );
        assert_eq!(third.message, "Cleared linked-reference filters.");
        let fourth = cycle(third.raw.as_deref().unwrap()).unwrap();
        assert_eq!(
            fourth.raw.as_deref().unwrap().split('\n').next(),
            Some("filters:: {\"A\" true, \"B\" true}")
        );
    }

    #[test]
    fn a_manual_filter_starts_the_cycle_at_the_first_saved_one() {
        let raw = "filters:: {\"Manual\" true}\nquick-filters:: \"[[A]]\\n[[B]]\"";
        let next = cycle(raw).unwrap();
        assert!(next
            .raw
            .as_deref()
            .unwrap()
            .starts_with("filters:: {\"A\" true}"));
    }

    #[test]
    fn saves_the_current_positive_filters_once() {
        let raw = "filters:: {\"Work\" true, \"Active\" false}";
        let saved = save_current(raw).unwrap();
        assert_eq!(
            saved.raw.as_deref(),
            Some("quick-filters:: \"[[Work]]\"\nfilters:: {\"Work\" true, \"Active\" false}")
        );
        assert_eq!(saved.message, "Saved quick filter: Work.");
        let again = save_current(saved.raw.as_deref().unwrap()).unwrap();
        assert_eq!(again.raw, None);
        assert!(again.message.contains("already saved"));
    }

    #[test]
    fn appends_to_an_existing_json_string() {
        let raw = "quick-filters:: \"[[A]]\"\nfilters:: {\"B\" true}";
        let saved = save_current(raw).unwrap();
        assert_eq!(
            saved.raw.as_deref(),
            Some("quick-filters:: \"[[A]]\\n[[B]]\"\nfilters:: {\"B\" true}")
        );
    }

    #[test]
    fn refuses_non_header_and_unreadable_shapes() {
        assert!(cycle("Body text\nquick-filters:: \"[[A]]\"").is_err());
        assert!(cycle("quick-filters:: \"note [[A]]\"").is_err());
        assert!(save_current("filters:: {\"A\" true}").is_ok());
        assert!(save_current("Body text\nfilters:: {\"A\" true}").is_err());
        assert!(cycle("quick-filters:: \"[[A]]\"\nfilters:: {\"A\" maybe}").is_err());
    }

    #[test]
    fn compares_page_sets_case_insensitively_and_order_independently() {
        assert!(same_pages(
            &["Work".into(), "Active".into()],
            &["active".into(), "WORK".into()]
        ));
        assert!(!same_pages(
            &["Work".into()],
            &["Work".into(), "Active".into()]
        ));
    }

    #[test]
    fn fixed_values_compare_numerically() {
        assert!(fixed_matches("fixed:: 7", 7));
        assert!(!fixed_matches("fixed:: 07.0", 7));
        assert!(!fixed_matches("alias:: x", 0));
    }
}
