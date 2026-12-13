//! A reduced behavioral port of `logseq-plugin-favorite-tree` for Tine.
//!
//! Tine's plugin API 0.2/0.3 is deliberately narrow: a guest can rewrite the
//! one focused block and show a notice. It cannot render a sidebar tree, read
//! graph-wide page indexes, or bind click targets. The upstream plugin's tree
//! therefore cannot be reproduced here; Tine's own Favorites sidebar and
//! namespace views remain the tree surface. This port keeps the parts that are
//! faithful on a page-header block:
//!
//! * `quick-filters::` combinations are applied to Tine's `filters::` page
//!   property, which drives Linked References.
//! * The current positive `filters::` combination can be appended to
//!   `quick-filters::`, so a filter built with Tine's chips becomes a preset.
//! * The Logseq `fixed::` order property can be written and removed, so a
//!   graph shared with Logseq keeps its Favorite Tree ordering.
//!
//! All commands refuse to touch a block with body content. A page's preamble is
//! materialized by Tine only when the user clicks the title/property area to
//! open the header editor.

mod hierarchy;
mod properties;
mod quick_filters;

use std::cell::{Cell, RefCell};

use serde_json::Value;
use tine_plugin_sdk::{notice, BlockFormat, BlockSnapshot, Effect, Event, NoticeLevel};

const DEFAULT_ORDER: u32 = 0;
const MAX_ORDER: u32 = 9999;
const DEFAULT_HIERARCHY_PROPERTY: &str = hierarchy::DEFAULT_PROPERTY;

thread_local! {
    static PIN_ORDER: Cell<u32> = const { Cell::new(DEFAULT_ORDER) };
    static HIERARCHY_PROPERTY: RefCell<String> =
        const { RefCell::new(String::new()) };
}

fn warning(message: impl Into<String>) -> Effect {
    Effect::Notice {
        message: message.into(),
        level: Some(NoticeLevel::Warning),
    }
}

fn remember_setting(value: Option<&Value>, reset: bool) {
    let parsed = match value {
        Some(Value::Number(number)) => number.as_u64(),
        Some(Value::String(text)) => text.trim().parse::<u64>().ok(),
        _ => None,
    };
    if let Some(order) = parsed {
        PIN_ORDER.with(|slot| slot.set(order.min(u64::from(MAX_ORDER)) as u32));
    } else if reset {
        PIN_ORDER.with(|slot| slot.set(DEFAULT_ORDER));
    }
}

fn pin_order() -> u32 {
    PIN_ORDER.with(|slot| slot.get())
}

/// The property named by `hierarchy-property`; invalid or blank values fall
/// back to `tags`. Restricted to the characters Tine's property keys use.
fn remember_hierarchy_property(value: Option<&Value>, reset: bool) {
    if value.is_none() && !reset {
        return;
    }
    let parsed = value
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|text| {
            !text.is_empty()
                && text
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
        })
        .unwrap_or(DEFAULT_HIERARCHY_PROPERTY);
    HIERARCHY_PROPERTY.with(|slot| *slot.borrow_mut() = parsed.to_string());
}

fn hierarchy_property() -> String {
    HIERARCHY_PROPERTY.with(|slot| {
        let value = slot.borrow();
        if value.is_empty() {
            DEFAULT_HIERARCHY_PROPERTY.to_string()
        } else {
            value.clone()
        }
    })
}

fn header_error() -> String {
    "This command edits page properties. Click the page title or its property rows to open the \
     page-header editor, then run the command again."
        .to_string()
}

fn require_header(block: &BlockSnapshot) -> Result<(), String> {
    if block.format == Some(BlockFormat::Org) {
        return Err(
            "This command edits Markdown page properties; Tine's page-header editor is \
             Markdown-only."
                .to_string(),
        );
    }
    if properties::parse(&block.raw).is_none() {
        return Err(header_error());
    }
    Ok(())
}

fn replace_then_notice(block: &BlockSnapshot, raw: String, message: String) -> Vec<Effect> {
    vec![
        Effect::ReplaceBlockText {
            block_id: block.id.clone(),
            expected_raw: block.raw.clone(),
            raw,
        },
        notice(message),
    ]
}

fn focused(event: &Event) -> Result<&BlockSnapshot, String> {
    event.focused_block.as_ref().ok_or_else(header_error)
}

fn handle_command(event: &Event) -> Result<Vec<Effect>, String> {
    match event.contribution_id.as_deref().unwrap_or_default() {
        "cycle-filter" => {
            let block = focused(event)?;
            require_header(block)?;
            let outcome = quick_filters::cycle(&block.raw)?;
            Ok(match outcome.raw {
                Some(raw) => replace_then_notice(block, raw, outcome.message),
                None => vec![notice(outcome.message)],
            })
        }
        "save-filter" => {
            let block = focused(event)?;
            require_header(block)?;
            let outcome = quick_filters::save_current(&block.raw)?;
            Ok(match outcome.raw {
                Some(raw) => replace_then_notice(block, raw, outcome.message),
                None => vec![notice(outcome.message)],
            })
        }
        "show-parents" => {
            let block = focused(event)?;
            require_header(block)?;
            let property = hierarchy_property();
            Ok(match hierarchy::parents(&block.raw, &property)? {
                None => vec![warning(format!(
                    "This page has no {property}:: property. Add {property}:: [[Parent]] to \
                     declare a parent page."
                ))],
                Some(pages) if pages.is_empty() => vec![warning(format!(
                    "The page's {property}:: property has no readable [[page]] parent links."
                ))],
                Some(pages) => vec![notice(format!(
                    "Parent pages from {property}:: — {}.",
                    quick_filters::describe(&pages)
                ))],
            })
        }
        "pin-order" => {
            let block = focused(event)?;
            require_header(block)?;
            let order = pin_order();
            if quick_filters::fixed_matches(&block.raw, order) {
                return Ok(vec![warning(format!(
                    "The page's fixed:: order is already {order}."
                ))]);
            }
            let raw = properties::set(&block.raw, "fixed", &order.to_string());
            Ok(replace_then_notice(
                block,
                raw,
                format!("Pinned this page at fixed order {order}."),
            ))
        }
        "unpin-order" => {
            let block = focused(event)?;
            require_header(block)?;
            if properties::get(&block.raw, "fixed").is_none() {
                return Ok(vec![warning(
                    "The page has no fixed:: order to remove.".to_string(),
                )]);
            }
            let raw = properties::remove(&block.raw, "fixed");
            Ok(replace_then_notice(
                block,
                raw,
                "Removed the page's fixed:: order.".to_string(),
            ))
        }
        _ => Ok(Vec::new()),
    }
}

fn handle(event: &Event) -> Result<Vec<Effect>, String> {
    match event.kind.as_str() {
        "activate" => {
            remember_setting(event.settings.get("default-order"), true);
            remember_hierarchy_property(event.settings.get("hierarchy-property"), true);
            Ok(Vec::new())
        }
        "settings-changed" => {
            remember_setting(event.settings.get("default-order"), false);
            remember_hierarchy_property(event.settings.get("hierarchy-property"), false);
            Ok(Vec::new())
        }
        "command" => handle_command(event),
        _ => Ok(Vec::new()),
    }
}

tine_plugin_sdk::tine_plugin!(handle);

#[cfg(test)]
mod tests {
    use super::*;

    fn block(raw: &str, format: BlockFormat) -> BlockSnapshot {
        BlockSnapshot {
            id: "block-1".to_string(),
            raw: raw.to_string(),
            parent_id: None,
            depth: 0,
            format: Some(format),
        }
    }

    fn command(id: &str, raw: &str) -> Event {
        Event {
            protocol_version: tine_plugin_sdk::PROTOCOL_VERSION,
            kind: "command".to_string(),
            contribution_id: Some(id.to_string()),
            focused_block: Some(block(raw, BlockFormat::Md)),
            blocks: Vec::new(),
            settings: serde_json::Map::new(),
            changed_keys: Vec::new(),
        }
    }

    fn activate(order: u32) -> Event {
        activate_with(order, "tags")
    }

    fn activate_with(order: u32, hierarchy: &str) -> Event {
        let mut settings = serde_json::Map::new();
        settings.insert("default-order".to_string(), Value::from(order));
        settings.insert("hierarchy-property".to_string(), Value::from(hierarchy));
        Event {
            protocol_version: tine_plugin_sdk::PROTOCOL_VERSION,
            kind: "activate".to_string(),
            contribution_id: None,
            focused_block: None,
            blocks: Vec::new(),
            settings,
            changed_keys: Vec::new(),
        }
    }

    fn replacement(effects: &[Effect]) -> Option<&str> {
        effects.iter().find_map(|effect| match effect {
            Effect::ReplaceBlockText { raw, .. } => Some(raw.as_str()),
            _ => None,
        })
    }

    fn messages(effects: &[Effect]) -> Vec<&str> {
        effects
            .iter()
            .filter_map(|effect| match effect {
                Effect::Notice { message, .. } => Some(message.as_str()),
                _ => None,
            })
            .collect()
    }

    #[test]
    fn activate_remembers_the_pin_order_and_resets_to_zero() {
        handle(&activate(7)).unwrap();
        let effects = handle(&command("pin-order", "alias:: page")).unwrap();
        assert_eq!(replacement(&effects), Some("fixed:: 7\nalias:: page"));
        handle(&activate(0)).unwrap();
        assert_eq!(pin_order(), 0);
    }

    #[test]
    fn show_parents_reads_the_default_tags_property() {
        handle(&activate(0)).unwrap();
        let effects = handle(&command(
            "show-parents",
            "tags:: [[Project]], [[Area]]\nalias:: page",
        ))
        .unwrap();
        assert_eq!(
            messages(&effects),
            vec!["Parent pages from tags:: — Project + Area."]
        );
        assert_eq!(replacement(&effects), None);
    }

    #[test]
    fn show_parents_honours_the_configured_property() {
        handle(&activate_with(0, "parent")).unwrap();
        let effects = handle(&command(
            "show-parents",
            "parent:: [[Project]]\ntags:: [[Other]]",
        ))
        .unwrap();
        assert_eq!(
            messages(&effects),
            vec!["Parent pages from parent:: — Project."]
        );
        handle(&activate(0)).unwrap();
    }

    #[test]
    fn show_parents_explains_missing_and_unreadable_properties() {
        handle(&activate(0)).unwrap();
        let effects = handle(&command("show-parents", "alias:: page")).unwrap();
        assert!(messages(&effects)[0].contains("no tags:: property"));
        let effects = handle(&command("show-parents", "tags:: plain text")).unwrap();
        assert!(messages(&effects)[0].contains("no readable [[page]] parent links"));
    }

    #[test]
    fn an_invalid_hierarchy_setting_falls_back_to_tags() {
        handle(&activate_with(0, "bad key")).unwrap();
        assert_eq!(hierarchy_property(), "tags");
        let effects = handle(&command("show-parents", "tags:: [[Project]]")).unwrap();
        assert_eq!(
            messages(&effects),
            vec!["Parent pages from tags:: — Project."]
        );
    }

    #[test]
    fn pin_prepends_and_replaces_the_fixed_property() {
        handle(&activate(0)).unwrap();
        let effects = handle(&command("pin-order", "alias:: page\nicon:: 📚")).unwrap();
        assert_eq!(
            replacement(&effects),
            Some("fixed:: 0\nalias:: page\nicon:: 📚")
        );
        assert_eq!(
            messages(&effects),
            vec!["Pinned this page at fixed order 0."]
        );

        handle(&activate(5)).unwrap();
        let effects = handle(&command("pin-order", "fixed:: 1\nalias:: page")).unwrap();
        assert_eq!(replacement(&effects), Some("fixed:: 5\nalias:: page"));
    }

    #[test]
    fn pin_is_idempotent() {
        handle(&activate(3)).unwrap();
        let effects = handle(&command("pin-order", "fixed:: 3\nalias:: page")).unwrap();
        assert_eq!(replacement(&effects), None);
        assert_eq!(
            messages(&effects),
            vec!["The page's fixed:: order is already 3."]
        );
    }

    #[test]
    fn unpin_removes_the_property() {
        let effects = handle(&command("unpin-order", "fixed:: 9\nalias:: page")).unwrap();
        assert_eq!(replacement(&effects), Some("alias:: page"));
        assert_eq!(
            messages(&effects),
            vec!["Removed the page's fixed:: order."]
        );
        let effects = handle(&command("unpin-order", "alias:: page")).unwrap();
        assert_eq!(replacement(&effects), None);
    }

    #[test]
    fn cycle_and_save_reject_body_blocks() {
        let error =
            handle(&command("cycle-filter", "Body\nquick-filters:: \"[[A]]\"")).unwrap_err();
        assert!(error.contains("page-header editor"));
        let error = handle(&command("save-filter", "Body\nfilters:: {\"A\" true}")).unwrap_err();
        assert!(error.contains("page-header editor"));
    }

    #[test]
    fn org_and_missing_focus_are_refused() {
        let mut event = command("pin-order", "fixed:: 1");
        event.focused_block = Some(block("fixed:: 1", BlockFormat::Org));
        assert!(handle(&event).unwrap_err().contains("Markdown"));
        let mut event = command("pin-order", "fixed:: 1");
        event.focused_block = None;
        assert!(handle(&event).unwrap_err().contains("page-header editor"));
    }

    #[test]
    fn quick_filter_cycle_rewrites_only_the_page_header() {
        let raw = "quick-filters:: \"[[A]]\\n[[B]]\"";
        let effects = handle(&command("cycle-filter", raw)).unwrap();
        assert_eq!(
            replacement(&effects),
            Some("filters:: {\"A\" true}\nquick-filters:: \"[[A]]\\n[[B]]\"")
        );
        assert_eq!(messages(&effects), vec!["Applied quick filter: A."]);
        let effects = handle(&command("cycle-filter", replacement(&effects).unwrap())).unwrap();
        assert_eq!(
            replacement(&effects),
            Some("filters:: {\"B\" true}\nquick-filters:: \"[[A]]\\n[[B]]\"")
        );
        let effects = handle(&command("cycle-filter", replacement(&effects).unwrap())).unwrap();
        assert_eq!(
            replacement(&effects),
            Some("filters:: {}\nquick-filters:: \"[[A]]\\n[[B]]\"")
        );
    }

    #[test]
    fn save_filter_creates_and_then_reuses_a_combination() {
        let effects = handle(&command("save-filter", "filters:: {\"Work\" true}")).unwrap();
        assert_eq!(
            replacement(&effects),
            Some("quick-filters:: \"[[Work]]\"\nfilters:: {\"Work\" true}")
        );
        assert_eq!(messages(&effects), vec!["Saved quick filter: Work."]);
        let effects = handle(&command("save-filter", replacement(&effects).unwrap())).unwrap();
        assert_eq!(replacement(&effects), None);
        assert!(messages(&effects)[0].contains("already saved"));
    }

    #[test]
    fn unknown_commands_and_other_events_are_inert() {
        assert!(handle(&command("other", "alias:: page"))
            .unwrap()
            .is_empty());
        let mut event = command("pin-order", "alias:: page");
        event.kind = "settings-changed".to_string();
        assert!(handle(&event).unwrap().is_empty());
    }

    #[test]
    fn responses_serialize_with_the_hosts_field_names() {
        let effects = vec![Effect::ReplaceBlockText {
            block_id: "b".to_string(),
            expected_raw: "alias:: page".to_string(),
            raw: "fixed:: 1\nalias:: page".to_string(),
        }];
        let value = serde_json::to_value(effects).unwrap();
        assert_eq!(value[0]["kind"], "replace-block-text");
        assert_eq!(value[0]["blockId"], "b");
        assert_eq!(value[0]["expectedRaw"], "alias:: page");
    }
}
