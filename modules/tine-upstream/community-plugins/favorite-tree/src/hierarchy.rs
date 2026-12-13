//! The Logseq Favorite Tree `hierarchyProperty` contract, reduced to what a
//! Tine guest can observe.
//!
//! Upstream reads a page property (`tags` by default) whose `[[page]]` links
//! name the page's parents, then nests favorites under those parents. A Tine
//! guest cannot enumerate pages or render a sidebar, but it can read the
//! focused page header and resolve the same direct parents. The setting exists
//! so a graph shared with Logseq keeps one definition of the hierarchy.

pub const DEFAULT_PROPERTY: &str = "tags";

/// `Ok(None)` means the chosen property is absent; `Ok(Some(pages))` is the
/// de-duplicated parent list (empty when the property has no links).
pub fn parents(raw: &str, property: &str) -> Result<Option<Vec<String>>, String> {
    let properties = crate::properties::parse(raw).ok_or_else(|| {
        "This command reads page properties. Click the page title or its property rows to open \
         the page-header editor, then run the command again."
            .to_string()
    })?;
    let Some(value) = properties
        .iter()
        .find(|candidate| candidate.key == property)
        .map(|candidate| candidate.value.clone())
    else {
        return Ok(None);
    };
    Ok(Some(crate::quick_filters::page_links(&value)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_tags_links_as_direct_parents() {
        let parents = parents("tags:: [[Project]], [[Area]]", "tags").unwrap();
        assert_eq!(
            parents,
            Some(vec!["Project".to_string(), "Area".to_string()])
        );
    }

    #[test]
    fn reads_a_configured_property_instead_of_tags() {
        let parents = parents("parent:: [[Project]]\ntags:: [[Other]]", "parent").unwrap();
        assert_eq!(parents, Some(vec!["Project".to_string()]));
    }

    #[test]
    fn distinguishes_an_absent_property_from_an_empty_one() {
        assert_eq!(parents("alias:: page", "tags").unwrap(), None);
        assert_eq!(
            parents("tags:: plain text", "tags").unwrap(),
            Some(Vec::new())
        );
    }

    #[test]
    fn rejects_a_body_block() {
        assert!(parents("Body\ntags:: [[Project]]", "tags").is_err());
    }
}
