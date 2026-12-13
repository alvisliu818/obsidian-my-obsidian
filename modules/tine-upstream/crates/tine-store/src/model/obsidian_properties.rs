//! Obsidian-format page properties at the store's DTO boundary.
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
//! Tine's model reads a page's properties as Logseq `key:: value` lines in the
//! pre-block, and so does everything downstream of the model once it is built.
//! The text conversion lives in [`tine_core::page_properties_yaml`]; this module
//! applies it at the two ends of the model, so the cached document stays exactly
//! as the disk has it and nothing below has to know about YAML:
//!
//!   - [`pre_block_for_editor`]: the header a page DTO carries to the editor is
//!     the `key::` preamble of its disk header, so the editor, the properties
//!     panel, page-level tags and the Today-sections marker all keep working;
//!   - [`pre_block_for_disk`]: a preamble the editor saved is folded back into
//!     the file's own header, line by line, so comments, ordering, quoting and
//!     every key the editor never saw survive a save.
//!
//! The format is detected per file: a header at the very top of the file means
//! Obsidian properties; a Logseq page is left exactly as it was.

//! A header whose every line is something a property line cannot express is no
//! longer hidden: complex values travel as JSON-wrapped raw YAML fragments, so
//! the editor sees every top-level key and a save can replace exactly the lines
//! it edited.

use crate::model::*;
use tine_core::page_properties_yaml::{fold, has_header, preamble};

/// The pre-block a page DTO carries to the editor for `pre_block` on disk.
///
/// Scalars and scalar lists become ordinary `key::` lines; nested maps, block
/// scalars, list maps, anchors and commented values become a JSON-wrapped raw
/// YAML fragment. `None` only when the header has no keys at all.
pub(crate) fn pre_block_for_editor(path: &Path, pre_block: Option<&str>) -> Option<String> {
    if !matches!(Format::from_path(path), Format::Md) {
        return pre_block.map(str::to_owned);
    }
    let text = pre_block?;
    if !has_header(text) {
        return Some(text.to_owned());
    }
    preamble(text)
}

/// The pre-block the file should keep for a preamble the editor saved.
///
/// A pre-block that already carries a header is left alone (a caller that folds
/// properties itself must not be folded twice), and so is a page whose file has
/// no header: Tine's own `key::` preamble stays Logseq.
pub(crate) fn pre_block_for_disk(
    preamble: Option<&str>,
    existing: Option<&str>,
    is_org: bool,
) -> Option<String> {
    let preamble = preamble?;
    if is_org || has_header(preamble) {
        return Some(preamble.to_owned());
    }
    // A new page has no file yet: its `key::` preamble is the format it is born
    // with (a caller that writes the Obsidian format hands a header instead).
    match existing {
        Some(existing) if has_header(existing) => fold(preamble, existing),
        _ => Some(preamble.to_owned()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn header(inner: &str) -> String {
        format!("---\n{inner}\n---")
    }

    #[test]
    fn a_disk_form_preamble_is_never_folded_twice() {
        let text = header("title: 探针");
        assert_eq!(
            pre_block_for_disk(Some(&text), Some(&text), false).as_deref(),
            Some(text.as_str()),
        );
    }

    #[test]
    fn a_logseq_page_keeps_its_preamble() {
        assert_eq!(
            pre_block_for_disk(Some("title:: native"), Some("title:: native\n\n- block"), false)
                .as_deref(),
            Some("title:: native"),
        );
    }

    #[test]
    fn a_new_page_keeps_the_preamble_it_is_created_with() {
        // `page.create` has no existing text: an alias written there must reach
        // the file, so the format detection cannot turn it into "no properties".
        assert_eq!(
            pre_block_for_disk(Some("alias:: New Alias"), None, false).as_deref(),
            Some("alias:: New Alias"),
        );
    }

    #[test]
    fn the_editor_sees_a_preamble_and_the_file_keeps_its_header() {
        let disk = header("title: 探针\nstatus: draft");
        let shown = pre_block_for_editor(Path::new("pages/p.md"), Some(&disk)).unwrap();
        assert_eq!(shown, "title:: 探针\nstatus:: draft");
        assert_eq!(
            pre_block_for_editor(Path::new("pages/p.md"), Some("title:: native")).as_deref(),
            Some("title:: native"),
        );
        // A complex header is shown as a raw YAML fragment, not hidden.
        let complex = pre_block_for_editor(
            Path::new("pages/p.md"),
            Some(&header("cover:\n  image: x.png")),
        )
        .unwrap();
        assert!(complex.starts_with("cover:: {\"yaml\":"));
        assert_eq!(
            fold(&complex, &header("cover:\n  image: x.png")),
            Some(header("cover:\n  image: x.png")),
        );
    }

    #[test]
    fn an_org_page_is_never_translated() {
        let disk = header("title: 探针");
        assert_eq!(
            pre_block_for_editor(Path::new("pages/p.org"), Some(&disk)).as_deref(),
            Some(disk.as_str()),
        );
    }

    /// The two seams end to end over the real store: what a page DTO carries to
    /// the editor, and the bytes a save writes back for it.
    #[test]
    fn a_page_round_trips_through_the_store_seams() {
        use crate::PageId;
        let dir = crate::test_support::fresh_dir("tine-obsidian-props-");
        std::fs::create_dir_all(dir.join("pages")).unwrap();
        let disk = "---\ntitle: 探针\nstatus: draft\ncover:\n  image: photo.png\n---\n\n- 第一块\n";
        std::fs::write(dir.join("pages/p.md"), disk).unwrap();
        let store = std::sync::Arc::new(crate::Store::open(&dir, Default::default()).unwrap().0);
        let id = PageId::from("pages/p.md");
        let dto = store.page(&id).unwrap().doc;
        assert!(
            dto.pre_block
                .as_deref()
                .is_some_and(|pb| pb.contains("cover:: {\"yaml\":")),
            "the editor gets a raw fragment for the nested map too",
        );

        let unchanged = store
            .page_plan(None)
            .serialize_host_input(&id.file(), &dto, Some(disk.as_bytes()))
            .unwrap();
        assert_eq!(
            String::from_utf8(unchanged.0).unwrap(),
            disk,
            "an unchanged page keeps its bytes",
        );

        let mut edited = dto.clone();
        edited.pre_block = dto
            .pre_block
            .as_deref()
            .map(|pb| pb.replace("status:: draft", "status:: done"));
        let saved = store
            .page_plan(None)
            .serialize_host_input(&id.file(), &edited, Some(disk.as_bytes()))
            .unwrap();
        assert_eq!(
            String::from_utf8(saved.0).unwrap(),
            "---\ntitle: 探针\nstatus: done\ncover:\n  image: photo.png\n---\n\n- 第一块\n",
            "the edit lands in the header and the untouched raw fragment survives",
        );
        store.close();
        let _ = std::fs::remove_dir_all(&dir);
    }
}
