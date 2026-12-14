//! 内核自带 GUI（Windows）的数据面：给「文档链接文件 / 链接已有的块」两个窗口
//! 提供页面清单与块清单。
//!
//! 窗口本身是内嵌的 PowerShell + WinForms 脚本（`src/ui/doc_link.ps1`，和思源
//! `tray-doc-link.ps1` 同一套路），下载到 `%LOCALAPPDATA%\TineKernelUi` 后由内核
//! 拉起；脚本只通过内核 HTTP 面取数，因此这里的口径就是窗口里看到的口径：
//!
//! - `pages`：扫库内 Markdown，按修改时间倒序，标题取文件名；
//! - `blocks`：与前端 `pageBlocks.ts` 同一套解析（标题/列表/引用/段落，行尾
//!   `^id` 优先，否则 `t-<fnv1a8>`），保证窗口里挑的块 id 和插件里一致。

use std::fs;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use serde_json::{json, Value};

use crate::linkfile::normalize_rel;

/// 单块：与 `pageBlocks.ts` 的 `PageBlock` 对齐。
pub struct UiBlock {
    pub id: String,
    pub kind: String,
    pub line: usize,
    pub text: String,
}

const HASH_OFFSET: u32 = 0x811c_9dc5;
const HASH_PRIME: u32 = 0x0100_0193;

fn hash32(text: &str) -> String {
    let mut hash = HASH_OFFSET;
    for unit in text.encode_utf16() {
        hash ^= unit as u32;
        hash = hash.wrapping_mul(HASH_PRIME);
    }
    format!("{hash:08x}")
}

/// 行尾 `^id`：返回 (去掉 id 的正文, id)。
fn strip_block_id(raw: &str) -> (String, String) {
    let trimmed = raw.trim_end();
    let Some(caret) = trimmed.rfind('^') else {
        return (raw.trim().to_string(), String::new());
    };
    // `^` 前面必须是空白，id 只允许字母数字下划线短横。
    if caret == 0 || !trimmed.as_bytes()[caret - 1].is_ascii_whitespace() {
        return (raw.trim().to_string(), String::new());
    }
    let id = &trimmed[caret + 1..];
    if id.is_empty()
        || !id
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || ch == '_' || ch == '-')
    {
        return (raw.trim().to_string(), String::new());
    }
    (trimmed[..caret].trim().to_string(), id.to_string())
}

fn heading_level(trimmed: &str) -> Option<(usize, &str)> {
    let hashes = trimmed.chars().take_while(|ch| *ch == '#').count();
    if !(1..=6).contains(&hashes) {
        return None;
    }
    let rest = trimmed[hashes..].trim_start();
    if !trimmed[hashes..].starts_with(char::is_whitespace) {
        return None;
    }
    Some((hashes, rest))
}

fn list_item(trimmed: &str) -> Option<&str> {
    for marker in ["- ", "* ", "+ "] {
        if let Some(rest) = trimmed.strip_prefix(marker) {
            return Some(rest);
        }
    }
    let digits = trimmed.chars().take_while(char::is_ascii_digit).count();
    if digits > 0 {
        let rest = &trimmed[digits..];
        if let Some(body) = rest.strip_prefix(". ").or_else(|| rest.strip_prefix(") ")) {
            return Some(body);
        }
    }
    None
}

/// 把一篇 Markdown 拆成可链接的块，规则与 `pageBlocks.ts` 一致。
pub fn collect_blocks(markdown: &str) -> Vec<UiBlock> {
    let text = markdown.replace("\r\n", "\n");
    let lines: Vec<&str> = text.split('\n').collect();
    let mut start = 0usize;
    if lines.first().map(|line| line.trim() == "---").unwrap_or(false) {
        for (index, line) in lines.iter().enumerate().skip(1) {
            if line.trim() == "---" {
                start = index + 1;
                break;
            }
        }
    }
    let mut blocks: Vec<UiBlock> = Vec::new();
    let mut fence = String::new();
    let mut paragraph_open = false;
    for (index, raw) in lines.iter().enumerate().skip(start) {
        let trimmed = raw.trim();
        if trimmed.starts_with("```") || trimmed.starts_with("~~~") {
            let marker = &trimmed[..3];
            if fence.is_empty() {
                fence = marker.to_string();
            } else if fence == marker {
                fence.clear();
            }
            paragraph_open = false;
            continue;
        }
        if !fence.is_empty() || trimmed.is_empty() {
            paragraph_open = false;
            continue;
        }
        let line = index + 1;
        let mut push = |kind: &str, body: &str| {
            let (cleaned, explicit) = strip_block_id(body);
            if cleaned.is_empty() {
                return;
            }
            let id = if !explicit.is_empty() {
                explicit
            } else {
                format!("t-{}", hash32(&format!("{line}:{cleaned}")))
            };
            blocks.push(UiBlock {
                id,
                kind: kind.to_string(),
                line,
                text: cleaned,
            });
        };
        if let Some((hashes, rest)) = heading_level(trimmed) {
            push(&format!("标题{hashes}"), rest);
            paragraph_open = false;
            continue;
        }
        if let Some(rest) = list_item(trimmed) {
            push("列表", rest);
            paragraph_open = false;
            continue;
        }
        if let Some(rest) = trimmed.strip_prefix('>') {
            push("引用", rest.trim_start());
            paragraph_open = false;
            continue;
        }
        if !paragraph_open {
            push("段落", trimmed);
            paragraph_open = true;
        }
    }
    blocks
}

fn is_markdown(name: &str) -> bool {
    let lower = name.to_lowercase();
    lower.ends_with(".md") || lower.ends_with(".markdown")
}

fn skip_dir(name: &str) -> bool {
    name.starts_with('.') || matches!(name, "node_modules" | "target" | "dist" | "$RECYCLE.BIN")
}

fn page_title(path: &str) -> String {
    let base = path.rsplit('/').next().unwrap_or(path);
    let lower = base.to_lowercase();
    for ext in [".markdown", ".md"] {
        if lower.ends_with(ext) && base.len() > ext.len() {
            return base[..base.len() - ext.len()].to_string();
        }
    }
    base.to_string()
}

fn push_pages(dir: &Path, vault: &Path, out: &mut Vec<(String, u64)>, depth: usize) {
    if depth > 24 || out.len() > 20_000 {
        return;
    }
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        let name = entry.file_name().to_string_lossy().to_string();
        if file_type.is_dir() {
            if skip_dir(&name) {
                continue;
            }
            push_pages(&entry.path(), vault, out, depth + 1);
            continue;
        }
        if !is_markdown(&name) {
            continue;
        }
        let path = entry.path();
        let Ok(rel) = path.strip_prefix(vault) else {
            continue;
        };
        let rel = rel.to_string_lossy().replace('\\', "/");
        let mtime = fs::metadata(&path)
            .and_then(|meta| meta.modified())
            .ok()
            .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
            .map(|span| span.as_millis() as u64)
            .unwrap_or(0);
        out.push((rel, mtime));
    }
}

/// 库内页面清单：`{query, limit}` 过滤标题/路径，按修改时间倒序。
pub fn list_pages(vault: &Path, query: &str, limit: usize) -> Vec<Value> {
    let mut pages: Vec<(String, u64)> = Vec::new();
    push_pages(vault, vault, &mut pages, 0);
    let needle = query.trim().to_lowercase();
    pages.retain(|(path, _)| {
        if needle.is_empty() {
            return true;
        }
        let title = page_title(path).to_lowercase();
        title.contains(&needle) || path.to_lowercase().contains(&needle)
    });
    pages.sort_by(|left, right| right.1.cmp(&left.1).then_with(|| left.0.cmp(&right.0)));
    pages.truncate(limit.clamp(1, 2000));
    pages
        .into_iter()
        .map(|(path, mtime)| {
            let dir = match path.rfind('/') {
                Some(index) => path[..index].to_string(),
                None => String::new(),
            };
            json!({
                "path": path,
                "title": page_title(&path),
                "dir": dir,
                "mtime": mtime,
            })
        })
        .collect()
}

/// 单页块清单；页面不存在时返回错误字符串。
pub fn page_blocks(vault: &Path, page_rel: &str) -> Result<Vec<Value>, String> {
    let page = normalize_rel(page_rel).ok_or_else(|| format!("页面路径不合法：{page_rel}"))?;
    let abs = vault.join(&page);
    let text = fs::read_to_string(&abs).map_err(|error| format!("读页面失败：{error}"))?;
    Ok(collect_blocks(&text)
        .into_iter()
        .map(|block| {
            json!({
                "id": block.id,
                "kind": block.kind,
                "line": block.line,
                "text": block.text,
                "page": page,
            })
        })
        .collect())
}

/// 目录清单：给「新建笔记」的上级目录下拉用（只到两层，避免过长）。
pub fn list_dirs(vault: &Path, limit: usize) -> Vec<String> {
    let mut pages: Vec<(String, u64)> = Vec::new();
    push_pages(vault, vault, &mut pages, 0);
    let mut dirs: Vec<String> = pages
        .into_iter()
        .filter_map(|(path, _)| path.rfind('/').map(|index| path[..index].to_string()))
        .filter(|dir| !dir.is_empty())
        .collect();
    dirs.sort();
    dirs.dedup();
    dirs.truncate(limit.clamp(1, 500));
    dirs
}

/// 给窗口用的入口：按 `mode` 返回该窗口需要的第一批数据。
pub fn bootstrap(vault: &Path, mode: &str) -> Value {
    match mode {
        "block" => json!({
            "ok": true,
            "mode": "block",
            "pages": list_pages(vault, "", 400),
        }),
        _ => json!({
            "ok": true,
            "mode": "doc",
            "pages": list_pages(vault, "", 400),
            "dirs": list_dirs(vault, 200),
        }),
    }
}

/// 新建一篇空 Markdown：`{folder, title}` → `{path}`。
pub fn create_page(vault: &Path, folder: &str, title: &str) -> Result<String, String> {
    let title = title.trim();
    if title.is_empty() {
        return Err("标题不能为空".to_string());
    }
    let mut name = title.to_string();
    for ch in ['\\', '/', ':', '*', '?', '"', '<', '>', '|'] {
        name = name.replace(ch, "_");
    }
    let folder = folder.trim().trim_matches('/');
    let rel = if folder.is_empty() {
        format!("{name}.md")
    } else {
        format!("{folder}/{name}.md")
    };
    let rel = normalize_rel(&rel).ok_or_else(|| format!("路径不合法：{rel}"))?;
    let abs = vault.join(&rel);
    if abs.exists() {
        return Err(format!("已存在同名笔记：{rel}"));
    }
    if let Some(parent) = abs.parent() {
        fs::create_dir_all(parent).map_err(|error| format!("建目录失败：{error}"))?;
    }
    fs::write(&abs, b"").map_err(|error| format!("建文件失败：{error}"))?;
    Ok(rel)
}

/// 路径显示成「库名/相对路径」时用得上。
pub fn absolute_display(vault: &Path, rel: &str) -> String {
    let mut path = PathBuf::from(vault);
    path.push(rel);
    path.to_string_lossy().replace('\\', "/")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn collects_headings_lists_quotes_and_paragraphs() {
        let md = "---\ntitle: x\n---\n# 一级\n\n- 列表项 ^blk-1\n> 引用\n普通段落\n续行不应重复\n\n## 二级 ^abc\n```\n代码块里的不算\n```\n";
        let blocks = collect_blocks(md);
        let kinds: Vec<&str> = blocks.iter().map(|block| block.kind.as_str()).collect();
        assert_eq!(kinds, vec!["标题1", "列表", "引用", "段落", "标题2"]);
        assert_eq!(blocks[0].text, "一级");
        assert_eq!(blocks[1].id, "blk-1");
        assert_eq!(blocks[4].id, "abc");
        assert!(blocks.iter().all(|block| !block.text.contains("代码块")));
    }

    #[test]
    fn anonymous_blocks_get_stable_ids() {
        let md = "第一段\n\n第二段\n";
        let first = collect_blocks(md);
        let again = collect_blocks(md);
        assert_eq!(first[0].id, again[0].id);
        assert!(first[0].id.starts_with("t-"));
        assert_eq!(first[0].id.len(), 10);
        assert_ne!(first[0].id, first[1].id);
    }

    #[test]
    fn heading_requires_space_and_fence_is_respected() {
        let blocks = collect_blocks("#没有空格\n~~~\n# 围栏里\n~~~\n# 正常\n");
        let texts: Vec<&str> = blocks.iter().map(|block| block.text.as_str()).collect();
        assert_eq!(texts, vec!["#没有空格", "正常"]);
    }

    #[test]
    fn skips_dot_directories_when_listing() {
        let root = std::env::temp_dir().join(format!("tine-ui-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(root.join(".obsidian")).unwrap();
        fs::create_dir_all(root.join("笔记/子目录")).unwrap();
        fs::write(root.join(".obsidian/隐藏.md"), "x").unwrap();
        fs::write(root.join("笔记/索引.md"), "# 索引\n").unwrap();
        fs::write(root.join("笔记/子目录/子页.md"), "正文\n").unwrap();
        let pages = list_pages(&root, "", 50);
        let paths: Vec<String> = pages
            .iter()
            .filter_map(|page| page.get("path").and_then(Value::as_str).map(str::to_string))
            .collect();
        assert!(paths.contains(&"笔记/索引.md".to_string()));
        assert!(paths.contains(&"笔记/子目录/子页.md".to_string()));
        assert!(!paths.iter().any(|path| path.contains(".obsidian")));
        let filtered = list_pages(&root, "索引", 50);
        assert_eq!(filtered.len(), 1);
        let dirs = list_dirs(&root, 50);
        assert!(dirs.contains(&"笔记".to_string()));
        assert!(dirs.contains(&"笔记/子目录".to_string()));
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn creates_page_under_folder() {
        let root = std::env::temp_dir().join(format!("tine-ui-create-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        let rel = create_page(&root, "收集/待办", "新 笔记:1").unwrap();
        assert_eq!(rel, "收集/待办/新 笔记_1.md");
        assert!(root.join(&rel).is_file());
        assert!(create_page(&root, "收集/待办", "新 笔记:1").is_err());
        let _ = fs::remove_dir_all(&root);
    }
}