//! `.tinelink` 块链接文件：后台服务侧的生成、内容格式与位置登记。
//!
//! 与宿主的 `blockLinkFormat.ts` 同一套口径：内容 INI、CRLF、`created` 毫秒、
//! 默认落点是目标页旁边的同名文件；页面属性里记 `tine-link-paths`（最新在前、
//! 去重、最多 20 条）与 `tine-link-updated` 时间戳。
//!
//! 这里的函数都是纯的（除 `write_link_file`），前端/内核两侧改格式时以本文件与
//! `blockLinkFormat.ts` 的测试为准。

use std::fs;
use std::path::{Path, PathBuf};

use percent_encoding::{utf8_percent_encode, AsciiSet, NON_ALPHANUMERIC};
use serde_json::{json, Value};

pub const LINK_EXT: &str = "tinelink";
pub const LINK_PATHS_KEY: &str = "tine-link-paths";
pub const LINK_UPDATED_KEY: &str = "tine-link-updated";
pub const MAX_LINKS: usize = 20;

/// `encodeURIComponent` 的等价集合：字母数字之外只保留 `-_.!~*'()`。
const URI_COMPONENT: &AsciiSet = &NON_ALPHANUMERIC
    .remove(b'-')
    .remove(b'_')
    .remove(b'.')
    .remove(b'!')
    .remove(b'~')
    .remove(b'*')
    .remove(b'\'')
    .remove(b'(')
    .remove(b')');

/// 库内相对路径归一：正斜杠、去 `./`、压掉重复斜杠；绝对路径与 `..` 一律拒绝。
pub fn normalize_rel(value: &str) -> Option<String> {
    let text = value.trim().replace('\\', "/");
    if text.is_empty() {
        return None;
    }
    let mut parts: Vec<&str> = Vec::new();
    for part in text.split('/') {
        match part {
            "" | "." => continue,
            ".." => return None,
            other => parts.push(other),
        }
    }
    if parts.is_empty() {
        return None;
    }
    let joined = parts.join("/");
    // 盘符（`C:`）与 `file:` 之类不属于库内路径。
    if joined.contains(':') {
        return None;
    }
    Some(joined)
}

fn strip_markdown_ext(name: &str) -> String {
    let lower = name.to_lowercase();
    for ext in [".markdown", ".md"] {
        if lower.ends_with(ext) && name.len() > ext.len() {
            return name[..name.len() - ext.len()].to_string();
        }
    }
    name.to_string()
}

/// `260817/00/索引.md` → `索引.tinelink`。
pub fn link_file_name(page: &str) -> String {
    let base = page.rsplit('/').next().unwrap_or(page);
    format!("{}.{}", strip_markdown_ext(base), LINK_EXT)
}

/// 默认落点：目标页旁边的同名 `.tinelink`。
pub fn sibling_link_path(page: &str) -> Option<String> {
    let page = normalize_rel(page)?;
    match page.rfind('/') {
        Some(index) => Some(format!("{}/{}", &page[..index], link_file_name(&page))),
        None => Some(link_file_name(&page)),
    }
}

/// 块 id 里只留文件名安全的字符：`^blk-1` → `blk-1`（与前端 `sanitizeBlockId` 同口径）。
pub fn sanitize_block_id(block: &str) -> String {
    let trimmed = block.trim().trim_start_matches('^');
    let mut out = String::new();
    for ch in trimmed.chars() {
        if ch.is_ascii_alphanumeric() || ch == '_' || ch == '-' {
            out.push(ch);
        } else {
            out.push('-');
        }
    }
    let out = out.trim_matches('-').to_string();
    out.chars().take(40).collect()
}

/// 链到块时的落点：同目录、文件名带 `--<块 id>`（`索引--para-1.tinelink`）。
pub fn block_link_path(page: &str, block: &str) -> Option<String> {
    let page = normalize_rel(page)?;
    let stem = link_file_name(&page);
    let stem = stem
        .strip_suffix(&format!(".{LINK_EXT}"))
        .unwrap_or(&stem)
        .to_string();
    let suffix = {
        let safe = sanitize_block_id(block);
        if safe.is_empty() {
            "block".to_string()
        } else {
            safe
        }
    };
    let name = format!("{stem}--{suffix}.{LINK_EXT}");
    match page.rfind('/') {
        Some(index) => Some(format!("{}/{}", &page[..index], name)),
        None => Some(name),
    }
}

fn encode(value: &str) -> String {
    utf8_percent_encode(value, URI_COMPONENT).to_string()
}

/// 链接文件正文（CRLF 结尾）。`block_text` 只是给人看的块摘要。
pub fn build_content(page: &str, block: &str, block_text: &str, title: &str, created_ms: u128) -> String {
    let page = normalize_rel(page).unwrap_or_default();
    let block = block.trim();
    let block_text = block_text.replace(['\r', '\n'], " ").trim().to_string();
    let title = title.replace(['\r', '\n'], " ").trim().to_string();
    let mut query = format!("file={}", encode(&page));
    if !block.is_empty() {
        query.push_str(&format!("&block={}", encode(block)));
    }
    let extra = if block_text.is_empty() {
        String::new()
    } else {
        format!("blocktext={block_text}\r\n")
    };
    format!(
        "[TineBlockLink]\r\npage={page}\r\nblock={block}\r\n{extra}title={title}\r\nurl=obsidian://tine-block?{query}\r\ncreated={created_ms}\r\n"
    )
}

pub fn now_ms() -> u128 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|span| span.as_millis())
        .unwrap_or(0)
}

pub fn stamp_now() -> String {
    chrono::Local::now().format("%Y-%m-%d %H:%M:%S").to_string()
}

fn unquote(value: &str) -> String {
    let text = value.trim();
    let bytes = text.as_bytes();
    if bytes.len() >= 2 {
        let first = bytes[0] as char;
        let last = bytes[bytes.len() - 1] as char;
        if (first == '"' && last == '"') || (first == '\'' && last == '\'') {
            let inner = &text[1..text.len() - 1];
            return if first == '"' {
                inner.replace("\\\"", "\"").replace("\\\\", "\\")
            } else {
                inner.replace("''", "'")
            };
        }
    }
    text.to_string()
}

/// 属性值既可能是 YAML 列表，也可能是 `[a, b]` 或单行文本。
fn parse_inline_list(rest: &str) -> Vec<String> {
    let text = rest.trim();
    if text.is_empty() {
        return Vec::new();
    }
    if text.starts_with('[') && text.ends_with(']') {
        let inner = text[1..text.len() - 1].trim();
        if inner.is_empty() {
            return Vec::new();
        }
        return inner
            .split(',')
            .map(|item| unquote(item))
            .filter(|item| !item.is_empty())
            .collect();
    }
    vec![unquote(text)]
}

fn yaml_scalar(value: &str) -> String {
    let risky = value.is_empty()
        || value.starts_with([
            '-', '?', ':', ',', '[', ']', '{', '}', '#', '&', '*', '!', '|', '>', '@', '`', '"',
            '\'', '%', ' ',
        ])
        || value.contains(": ")
        || value.contains(" #")
        || value.ends_with(':')
        || value.chars().any(|c| c == '\n' || c == '\r' || c == '\t');
    if risky {
        format!("\"{}\"", value.replace('\\', "\\\\").replace('"', "\\\""))
    } else {
        value.to_string()
    }
}

fn is_key_line(line: &str, key: &str) -> bool {
    let text = line.trim_start();
    match text.strip_prefix(key) {
        Some(rest) => rest.trim_start().starts_with(':'),
        None => false,
    }
}

/// 属性名大小写不敏感（`editor` / `Editor` 视为同一个键），只用于 editor。
fn is_key_line_ci(line: &str, key: &str) -> bool {
    let text = line.trim_start();
    let Some(head) = text.get(..key.len()) else {
        return false;
    };
    head.eq_ignore_ascii_case(key) && text[key.len()..].trim_start().starts_with(':')
}

fn is_stamp_line(line: &str) -> bool {
    is_key_line(line, LINK_UPDATED_KEY)
}

/// 新位置排前面，旧的顺延；同值去重，超过上限丢掉最旧的。
pub fn merge_locations(prev: &[String], incoming: &[String]) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for value in incoming.iter().chain(prev.iter()) {
        let text = value.trim().replace('\\', "/");
        let text = text.trim_start_matches("./").to_string();
        if text.is_empty() || out.contains(&text) {
            continue;
        }
        out.push(text);
    }
    out.truncate(MAX_LINKS);
    out
}

pub struct LinkMerge {
    pub text: String,
    pub links: Vec<String>,
}

/// 把一条链接文件位置写进页面正文的 frontmatter，其它键/注释原样保留。
pub fn upsert_location(text: &str, link: &str, stamp: &str) -> LinkMerge {
    let link = normalize_rel(link).unwrap_or_else(|| link.trim().to_string());
    let bom = text.starts_with('\u{feff}');
    let body = if bom { &text[1..] } else { text };
    let nl = if body.contains("\r\n") { "\r\n" } else { "\n" };
    let lines: Vec<String> = body
        .split('\n')
        .map(|line| line.trim_end_matches('\r').to_string())
        .collect();

    let close = if lines.first().map(|line| line.trim() == "---").unwrap_or(false) {
        lines
            .iter()
            .enumerate()
            .skip(1)
            .find(|(_, line)| line.trim() == "---")
            .map(|(index, _)| index)
    } else {
        None
    };

    let (head, tail) = match close {
        Some(index) => (lines[1..index].to_vec(), lines[index + 1..].to_vec()),
        None => (Vec::new(), lines.clone()),
    };

    let mut prev: Vec<String> = Vec::new();
    let mut key_at: Option<usize> = None;
    let mut item_lines: Vec<usize> = Vec::new();
    for (index, line) in head.iter().enumerate() {
        if !is_key_line(line, LINK_PATHS_KEY) {
            continue;
        }
        key_at = Some(index);
        let rest = line
            .trim_start()
            .trim_start_matches(LINK_PATHS_KEY)
            .trim_start()
            .trim_start_matches(':')
            .trim();
        prev.extend(parse_inline_list(rest));
        let mut cursor = index + 1;
        while cursor < head.len() {
            let item = head[cursor].trim();
            if item == "-" || item.starts_with("- ") {
                prev.push(unquote(item.trim_start_matches('-').trim()));
                item_lines.push(cursor);
                cursor += 1;
                continue;
            }
            break;
        }
        break;
    }

    let links = merge_locations(&prev, &[link]);
    // 链接语义：目标笔记自己的页面属性 `editor: tine`，不是 `.tinelink` 的内容。
    // 已有 `editor` 键就原地替换，保留键名大小写与位置；没有就放在最前面。
    let editor_at = head.iter().position(|line| is_key_line_ci(line, "editor"));
    let mut block: Vec<String> = vec![format!("{LINK_PATHS_KEY}:")];
    for item in &links {
        block.push(format!("  - {}", yaml_scalar(item)));
    }

    let mut out: Vec<String> = Vec::new();
    let mut inserted = false;
    let mut stamped = false;
    for (index, line) in head.iter().enumerate() {
        if key_at == Some(index) {
            out.extend(block.iter().cloned());
            inserted = true;
            continue;
        }
        if editor_at == Some(index) {
            out.push("editor: tine".to_string());
            continue;
        }
        if item_lines.contains(&index) {
            continue;
        }
        if is_stamp_line(line) {
            if !stamped {
                out.push(format!("{LINK_UPDATED_KEY}: {stamp}"));
                stamped = true;
            }
            continue;
        }
        out.push(line.clone());
    }
    if !inserted {
        out.extend(block.iter().cloned());
    }
    if !stamped {
        out.push(format!("{LINK_UPDATED_KEY}: {stamp}"));
    }
    if editor_at.is_none() {
        out.insert(0, "editor: tine".to_string());
    }

    let mut rebuilt: Vec<String> = Vec::with_capacity(out.len() + tail.len() + 2);
    rebuilt.push("---".to_string());
    rebuilt.extend(out);
    rebuilt.push("---".to_string());
    rebuilt.extend(tail);
    let mut merged = rebuilt.join(nl);
    if bom {
        merged.insert(0, '\u{feff}');
    }
    LinkMerge {
        text: merged,
        links,
    }
}

/// 写一枚链接文件：返回 (是否新建, 库内相对路径)。
pub fn write_link_file(
    vault: &Path,
    rel_path: &str,
    content: &str,
) -> Result<(bool, PathBuf), String> {
    let Some(rel) = normalize_rel(rel_path) else {
        return Err(format!("链接文件路径不合法：{rel_path}"));
    };
    let abs = vault.join(&rel);
    if let Some(parent) = abs.parent() {
        fs::create_dir_all(parent).map_err(|error| format!("建目录失败：{error}"))?;
    }
    let existed = abs.is_file();
    fs::write(&abs, content.as_bytes()).map_err(|error| format!("写文件失败：{error}"))?;
    Ok((!existed, abs))
}

/// 把一个位置写进页面属性；返回合并后的位置表。
pub fn record_location(vault: &Path, page_rel: &str, link_rel: &str) -> Result<Vec<String>, String> {
    let Some(page) = normalize_rel(page_rel) else {
        return Err(format!("页面路径不合法：{page_rel}"));
    };
    let abs = vault.join(&page);
    let text = fs::read_to_string(&abs).map_err(|error| format!("读页面失败：{error}"))?;
    let merged = upsert_location(&text, link_rel, &stamp_now());
    fs::write(&abs, merged.text.as_bytes()).map_err(|error| format!("写页面失败：{error}"))?;
    Ok(merged.links)
}

/// 单个位置是否还在（库内相对路径按 vault 解析，绝对路径直接查）。
pub fn location_exists(vault: &Path, locator: &str) -> bool {
    let text = locator.trim();
    if text.is_empty() {
        return false;
    }
    let looks_absolute = text.starts_with('/')
        || text.starts_with("\\\\")
        || (text.len() > 2 && text.as_bytes()[1] == b':' && matches!(text.as_bytes()[0], b'A'..=b'Z' | b'a'..=b'z'));
    let path = PathBuf::from(text.replace('\\', "/"));
    if looks_absolute {
        return path.is_file();
    }
    match normalize_rel(text) {
        Some(rel) => vault.join(rel).is_file(),
        None => false,
    }
}

/// 链接文件内容里登记的落点页面（`page=`），给后台校验用。
pub fn target_page(content: &str) -> Option<String> {
    for line in content.split(['\r', '\n']) {
        if let Some(rest) = line.trim().strip_prefix("page=") {
            if let Some(page) = normalize_rel(rest) {
                return Some(page);
            }
        }
    }
    None
}

pub fn create_reply(
    vault: &Path,
    page_rel: &str,
    path: Option<&str>,
    block: &str,
    block_text: &str,
    title: &str,
    record: bool,
) -> Value {
    let Some(page) = normalize_rel(page_rel) else {
        return json!({"ok": false, "error": "page path missing"});
    };
    let page_abs = vault.join(&page);
    if !page_abs.is_file() {
        return json!({"ok": false, "error": format!("page not found: {page}")});
    }
    let target = match path.map(str::trim).filter(|value| !value.is_empty()) {
        Some(value) => match normalize_rel(value) {
            Some(rel) => rel,
            None => return json!({"ok": false, "error": format!("link path invalid: {value}")}),
        },
        None => {
            if block.trim().is_empty() {
                match sibling_link_path(&page) {
                    Some(rel) => rel,
                    None => return json!({"ok": false, "error": "link path unresolved"}),
                }
            } else {
                match block_link_path(&page, block) {
                    Some(rel) => rel,
                    None => return json!({"ok": false, "error": "link path unresolved"}),
                }
            }
        }
    };
    if !target.to_lowercase().ends_with(&format!(".{LINK_EXT}")) {
        return json!({"ok": false, "error": format!("link file must end with .{LINK_EXT}")});
    }
    let title = if title.trim().is_empty() {
        page.rsplit('/')
            .next()
            .map(strip_markdown_ext)
            .unwrap_or_else(|| page.clone())
    } else {
        title.to_string()
    };
    // 只给了块 id 时补上正文：前端跨块定位靠 `blocktext=` 在 Tine 的文档树里
    // 认块（Obsidian 侧算的 id 与 Tine 内部 id 不同），缺了它长文档里就只能
    // 干瞪眼。这里按页内块清单回填，最多留 1000 字。
    let mut block_text = block_text.trim().to_string();
    if block_text.is_empty() && !block.trim().is_empty() {
        if let Ok(blocks) = crate::link_ui::page_blocks(vault, &page) {
            if let Some(text) = blocks
                .iter()
                .find(|item| item.get("id").and_then(Value::as_str) == Some(block.trim()))
                .and_then(|item| item.get("text"))
                .and_then(Value::as_str)
            {
                block_text = text.chars().take(1000).collect();
            }
        }
    }
    let content = build_content(&page, block, &block_text, &title, now_ms());
    let (created, abs) = match write_link_file(vault, &target, &content) {
        Ok(answer) => answer,
        Err(error) => return json!({"ok": false, "error": error}),
    };
    let mut recorded = false;
    let mut record_error = String::new();
    let mut links: Vec<String> = Vec::new();
    if record {
        // 链接文件已经写成功了；页面是只读（比如同步工具打过只读属性）时不该
        // 让整个动作报失败，只把原因带回去。
        match record_location(vault, &page, &target) {
            Ok(list) => {
                recorded = true;
                links = list;
            }
            Err(error) => record_error = error,
        }
    }
    json!({
        "ok": true,
        "path": target,
        "abs": abs.to_string_lossy().replace('\\', "/"),
        "page": page,
        "title": title,
        "created": created,
        "updated": !created,
        "recorded": recorded,
        "recordError": record_error,
        "links": links,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sibling_path_swaps_extension() {
        assert_eq!(
            sibling_link_path("260817/00/索引.md").as_deref(),
            Some("260817/00/索引.tinelink")
        );
        assert_eq!(sibling_link_path("根.md").as_deref(), Some("根.tinelink"));
    }

    #[test]
    fn normalize_rejects_escape() {
        assert_eq!(normalize_rel("./a\\b.md").as_deref(), Some("a/b.md"));
        assert!(normalize_rel("../a.md").is_none());
        assert!(normalize_rel("C:/a.md").is_none());
        assert!(normalize_rel("  ").is_none());
    }

    #[test]
    fn content_matches_frontend_shape() {
        let text = build_content("260817/索引.md", "", "", "索引", 1700000000000);
        assert!(text.starts_with("[TineBlockLink]\r\n"));
        assert!(text.contains("\r\nurl=obsidian://tine-block?file=260817%2F%E7%B4%A2%E5%BC%95.md\r\n"));
        assert!(text.ends_with("created=1700000000000\r\n"));
    }

    #[test]
    fn upsert_creates_frontmatter() {
        let merged = upsert_location("# 标题\n正文\n", "a/索引.tinelink", "2026-12-14 10:00:00");
        assert!(merged
            .text
            .starts_with("---\neditor: tine\ntine-link-paths:\n  - a/索引.tinelink\n"));
        assert!(merged.text.contains("tine-link-updated: 2026-12-14 10:00:00"));
        assert!(merged.text.ends_with("---\n# 标题\n正文\n"));
    }

    #[test]
    fn upsert_keeps_other_keys_and_comments() {
        let text = "---\ntitle: 日记\n# 手写注释\n标签: [a, b]\n---\n正文\n";
        let merged = upsert_location(text, "x/日记.tinelink", "2026-12-14 10:00:00");
        assert!(merged.text.contains("# 手写注释"));
        assert!(merged.text.contains("标题") == false);
        assert!(merged.text.contains("标签: [a, b]"));
        assert!(merged.text.contains("x/日记.tinelink"));
        // 第二次登记：新的排前面，旧的保留。
        let again = upsert_location(&merged.text, "y/日记.tinelink", "2026-12-14 10:01:00");
        assert_eq!(again.links[0], "y/日记.tinelink");
        assert_eq!(again.links[1], "x/日记.tinelink");
        assert!(again.text.contains("tine-link-updated: 2026-12-14 10:01:00"));
        assert_eq!(again.text.matches("tine-link-paths").count(), 1);
    }

    #[test]
    fn upsert_replaces_legacy_inline_value() {
        let text = "---\ntine-link-paths: 旧/链接.tinelink\n---\n";
        let merged = upsert_location(text, "新/链接.tinelink", "2026-12-14 10:00:00");
        assert_eq!(merged.links, vec!["新/链接.tinelink", "旧/链接.tinelink"]);
        assert!(merged.text.contains("  - 新/链接.tinelink"));
    }

    #[test]
    fn upsert_keeps_single_frontmatter_fence() {
        let text = "---\ntitle: 原样保留\n# 手写注释\ntags: [a, b]\n---\n正文\n";
        let merged = upsert_location(text, "a/带属性.tinelink", "2026-12-14 16:36:04");
        assert_eq!(merged.text.matches("---").count(), 2);
        let expected = "---\neditor: tine\ntitle: 原样保留\n# 手写注释\ntags: [a, b]\ntine-link-paths:\n  - a/带属性.tinelink\ntine-link-updated: 2026-12-14 16:36:04\n---\n正文\n";
        assert_eq!(merged.text, expected);
        // 再登记一次也不该多出围栏或重复 editor。
        let again = upsert_location(&merged.text, "a/另一个.tinelink", "2026-12-14 16:37:00");
        assert_eq!(again.text.matches("---").count(), 2);
        assert_eq!(again.text.matches("editor: tine").count(), 1);
        assert!(again.text.ends_with("---\n正文\n"));
    }

    #[test]
    fn upsert_replaces_existing_editor_property() {
        let text = "---\ntitle: 旧属性\neditor: native\n---\n正文\n";
        let merged = upsert_location(text, "a/链接.tinelink", "2026-12-14 16:36:04");
        assert_eq!(merged.text.matches("editor:").count(), 1);
        assert!(merged.text.contains("editor: tine"));
        assert!(!merged.text.contains("native"));
        // 大小写不同也认作同一个键，不新增第二行。
        let upper = "---\nEditor: tine\n---\n";
        let merged_upper = upsert_location(upper, "a/链接.tinelink", "2026-12-14 16:36:05");
        assert_eq!(merged_upper.text.matches("ditor:").count(), 1);
    }

    #[test]
    fn merge_caps_at_twenty() {
        let existing: Vec<String> = (0..25).map(|index| format!("f{index}.tinelink")).collect();
        let merged = merge_locations(&existing, &["new.tinelink".to_string()]);
        assert_eq!(merged.len(), MAX_LINKS);
        assert_eq!(merged[0], "new.tinelink");
    }

    #[test]
    fn target_page_reads_page_field() {
        let text = build_content("a/b.md", "", "", "", 1);
        assert_eq!(target_page(&text).as_deref(), Some("a/b.md"));
    }
}