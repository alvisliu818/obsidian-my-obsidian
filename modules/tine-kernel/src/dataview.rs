//! Dataview `parsePage` 的 Rust 原生实现。
//!
//! 输入是 markdown 原文 + 文件 stat，输出与 dataview renderer 的
//! `Transferable.transferable(parsePage(...))` + `dehydrateValue()` 完全同形：
//!  - `Map`  → `{ "___dv-map": [[k, v], ...] }`
//!  - `Set`  → `{ "___dv-set": [...] }`
//!  - `DateTime` / `Link` / `Duration` → `___transfer-type` 标记对象
//!
//! `parsePage` 的语义按 `modules/dataview/src/data-import/markdown-file.ts`
//! 与旧 daemon 的 `dvMeta.ts` 对齐；这里不再经过 JS worker。

use regex::Regex;
use serde_json::{json, Map, Value};
use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;

/// 与 dataview descriptor 的 manifest.version 必须一致。
pub const DV_PARSE_VERSION: &str = "0.5.70";

fn re_fence() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^\s*(`{3,}|~{3,})").unwrap())
}

fn re_heading() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^(#{1,6})\s+(.+?)\s*#*\s*$").unwrap())
}

fn re_ruling() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^\s*(-{3,}|\*{3,}|_{3,})\s*$").unwrap())
}

fn re_list_item() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        // 列表标记后的空白与正文可整体省略：裸 `*` 也是 Dataview/Obsidian
        // 认可的列表项（`*[text](url)` 这类强调仍因标记后紧跟 `[` 不匹配）。
        Regex::new(r"^[\s>]*(\d+\.|\d+\)|\*|-|\+)(?:\s(?:(\[.{0,1}\])?\s*(.*))?)?$").unwrap()
    })
}

fn re_block_id() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"\s\^([A-Za-z0-9][\w-]*)\s*$").unwrap())
}

fn re_link_scan() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r#"(!?)\[\[([^\[\]]+)\]\]|(!?)\[([^\[\]]*)\]\(([^()]*(?:\s+"[^"]*")?[^()]*)\)"#)
            .unwrap()
    })
}

fn re_tag() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"#([\p{L}\p{N}_][\p{L}\p{N}_\-/]*)").unwrap())
}

fn re_page_tag() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(^|[\s(\[【（])#([\p{L}\p{N}_][\p{L}\p{N}_\-/]*)").unwrap())
}

fn re_inline_code() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"`[^`]*`").unwrap())
}

fn re_md_link_strip() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"!?\[[^\[\]]*\]\([^)]*\)").unwrap())
}

fn re_wikilink_strip() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"!?\[\[[^\[\]]*\]\]").unwrap())
}

fn re_date() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(
            r"(?i)^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{3}))?)?)?(Z|[+-]\d{1,2}(?::\d{2})?|\[[0-9A-Za-z+./-]+\])?$",
        )
        .unwrap()
    })
}

fn re_duration() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(
            r"^(\d+(?:\.\d+)?)\s*(years?|yrs?|y|months?|mos?|mo|weeks?|wks?|w|days?|d|hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s|milliseconds?|ms)$",
        )
        .unwrap()
    })
}

fn re_emoji_date(key: &str) -> Option<Regex> {
    let pattern = match key {
        "created" => r"➕\s*(\d{4}-\d{2}-\d{2})",
        "start" => r"🛫\s*(\d{4}-\d{2}-\d{2})",
        "scheduled" => r"[⏳⌛]\s*(\d{4}-\d{2}-\d{2})",
        "due" => r"(?:📅|📆|🗓️?)\s*(\d{4}-\d{2}-\d{2})",
        "completion" => r"✅\s*(\d{4}-\d{2}-\d{2})",
        _ => return None,
    };
    Regex::new(pattern).ok()
}

fn re_file_date() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(\d{4})-(\d{2})-(\d{2})").unwrap())
}

fn re_file_date_compact() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(\d{4})(\d{2})(\d{2})").unwrap())
}

#[derive(Clone, Debug)]
struct Heading {
    text: String,
    line: usize,
}

#[derive(Clone, Debug)]
struct LinkHit {
    link: String,
    display: Option<String>,
    embed: bool,
    line: usize,
}

#[derive(Clone, Debug)]
struct TagHit {
    tag: String,
}

#[derive(Clone, Debug)]
struct ListItemCache {
    start: usize,
    end: usize,
    parent: i64,
    id: Option<String>,
    task: Option<String>,
}

#[derive(Clone, Debug)]
struct Section {
    kind: &'static str,
    start: usize,
    end: usize,
}

#[derive(Default)]
struct CachedMetadata {
    frontmatter: Option<Map<String, Value>>,
    frontmatter_links: Vec<LinkHit>,
    headings: Vec<Heading>,
    links: Vec<LinkHit>,
    embeds: Vec<LinkHit>,
    tags: Vec<TagHit>,
    list_items: Vec<ListItemCache>,
    sections: Vec<Section>,
}

/// 生成 `dv_pages.data` 的 JSON 文本。
pub fn page_json(
    path: &str,
    content: &str,
    ctime: i64,
    mtime: i64,
    size: i64,
) -> Result<String, String> {
    let page = parse_page(path, content, ctime, mtime, size);
    serde_json::to_string(&page).map_err(|error| format!("serialize dv page: {error}"))
}

/// 生成 dataview 可消费的 `PageMetadata` 形状（已 transferable + dehydrate）。
pub fn parse_page(path: &str, content: &str, ctime: i64, mtime: i64, size: i64) -> Value {
    let meta = extract_cached_metadata(content);
    let lines: Vec<&str> = content.split('\n').collect();

    // ---- tags / aliases ----
    let mut tags: Vec<String> = meta.tags.iter().map(|tag| tag.tag.clone()).collect();
    let mut aliases: Vec<String> = Vec::new();
    let mut fields: Vec<(String, Vec<Value>)> = Vec::new();

    if let Some(frontmatter) = meta.frontmatter.as_ref() {
        for (key, value) in frontmatter {
            let lower = key.to_lowercase();
            if lower == "tag" || lower == "tags" {
                for tag in split_frontmatter(value, true) {
                    tags.push(if tag.starts_with('#') {
                        tag
                    } else {
                        format!("#{tag}")
                    });
                }
            }
            if lower == "alias" || lower == "aliases" {
                for alias in split_frontmatter(value, false) {
                    aliases.push(alias);
                }
            }
            if key != "position" {
                let parsed = parse_frontmatter(value);
                add_field(&mut fields, key, parsed);
            }
        }
    }

    // ---- links ----
    let mut links: Vec<Value> = Vec::new();
    let mut links_by_line: HashMap<usize, Vec<Value>> = HashMap::new();
    for hit in &meta.frontmatter_links {
        let value = link_value(&hit.link, Some(hit.embed), hit.display.as_deref());
        links.push(value);
    }
    for hit in meta.links.iter().chain(meta.embeds.iter()) {
        let value = link_value(&hit.link, Some(hit.embed), hit.display.as_deref());
        links.push(value.clone());
        links_by_line.entry(hit.line).or_default().push(value);
    }

    // ---- lists ----
    let items = parse_lists(path, &lines, &meta, &links_by_line);
    // 非 task 列表项的字段向上合并到页面字段（dataview 的既有语义）。
    for item in items.iter().filter(|item| item.task.is_none()) {
        for (key, values) in &item.fields {
            for value in values {
                add_field(&mut fields, key, value.clone());
            }
        }
    }

    // ---- 段/标题/引用中的 inline fields ----
    let skip_lines = list_item_lines(&meta);
    let frontmatter_end = meta
        .frontmatter
        .as_ref()
        .map(|_| frontmatter_body_start(content))
        .unwrap_or(0);
    for (lineno, line) in lines.iter().enumerate().skip(frontmatter_end) {
        if skip_lines.contains(&lineno) {
            continue;
        }
        let trimmed = line.trim();
        if trimmed.len() > 32768 || !trimmed.contains("::") {
            continue;
        }
        let found = extract_inline_fields(trimmed, false);
        if found.is_empty() {
            if let Some(field) = extract_full_line_field(trimmed) {
                add_field(&mut fields, &field.0, field.1);
            }
        } else {
            for field in found {
                add_field(&mut fields, &field.0, field.1);
            }
        }
    }

    let fields = finalize_fields(fields);
    let day = find_day(path, &fields);

    // ---- 序列化 PageMetadata ----
    let mut page = Map::new();
    page.insert("path".into(), json!(path));
    page.insert("ctime".into(), date_marker(ctime));
    page.insert("mtime".into(), date_marker(mtime));
    page.insert("size".into(), json!(size));
    if let Some(day) = day {
        page.insert("day".into(), day);
    }
    page.insert("tags".into(), set_marker(tags));
    page.insert("aliases".into(), set_marker(aliases));
    page.insert("links".into(), Value::Array(links));
    page.insert(
        "lists".into(),
        Value::Array(items.iter().map(item_value).collect()),
    );
    page.insert("fields".into(), map_marker(fields));
    page.insert(
        "frontmatter".into(),
        meta.frontmatter
            .as_ref()
            .map(frontmatter_value)
            .unwrap_or_else(|| json!({})),
    );
    Value::Object(page)
}

#[derive(Clone)]
struct ParsedItem {
    symbol: String,
    link: Value,
    section: Value,
    text: String,
    tags: Vec<String>,
    links: Vec<Value>,
    line: usize,
    line_count: usize,
    list: i64,
    parent: Option<usize>,
    children: Vec<usize>,
    block_id: Option<String>,
    task: Option<TaskInfo>,
    fields: Vec<(String, Vec<Value>)>,
}

#[derive(Clone)]
struct TaskInfo {
    status: String,
    checked: bool,
    completed: bool,
    fully_completed: bool,
}

fn item_value(item: &ParsedItem) -> Value {
    let mut out = Map::new();
    out.insert("symbol".into(), json!(item.symbol));
    out.insert("link".into(), item.link.clone());
    out.insert("section".into(), item.section.clone());
    out.insert("text".into(), json!(item.text));
    out.insert("tags".into(), set_marker(item.tags.clone()));
    out.insert("links".into(), Value::Array(item.links.clone()));
    out.insert("line".into(), json!(item.line));
    out.insert("lineCount".into(), json!(item.line_count));
    out.insert("list".into(), json!(item.list));
    out.insert(
        "children".into(),
        Value::Array(item.children.iter().map(|l| json!(l)).collect()),
    );
    out.insert(
        "position".into(),
        json!({ "start": { "line": item.line }, "end": { "line": item.line + item.line_count - 1 } }),
    );
    if let Some(parent) = item.parent {
        out.insert("parent".into(), json!(parent));
    }
    if let Some(block_id) = &item.block_id {
        out.insert("blockId".into(), json!(block_id));
    }
    out.insert(
        "fields".into(),
        map_marker(
            item.fields
                .iter()
                .map(|(key, values)| (key.clone(), Value::Array(values.clone())))
                .collect(),
        ),
    );
    if let Some(task) = &item.task {
        out.insert(
            "task".into(),
            json!({
                "status": task.status,
                "checked": task.checked,
                "completed": task.completed,
                "fullyCompleted": task.fully_completed,
            }),
        );
    }
    Value::Object(out)
}

/// `parseLists` 的 Rust 版本。
fn parse_lists(
    path: &str,
    lines: &[&str],
    meta: &CachedMetadata,
    links_by_line: &HashMap<usize, Vec<Value>>,
) -> Vec<ParsedItem> {
    let mut items: Vec<ParsedItem> = Vec::new();
    let cache: HashMap<usize, usize> = meta
        .list_items
        .iter()
        .enumerate()
        .map(|(idx, item)| (item.start, idx))
        .collect();

    for (idx, raw) in meta.list_items.iter().enumerate() {
        let Some(caps) = re_list_item().captures(lines.get(raw.start).copied().unwrap_or(""))
        else {
            continue;
        };
        let symbol = caps.get(1).map(|m| m.as_str()).unwrap_or("-").to_string();
        let first = caps.get(3).map(|m| m.as_str()).unwrap_or("");
        let mut text_parts = vec![first.trim().to_string()];
        for line in lines.iter().take(raw.end + 1).skip(raw.start + 1).copied() {
            text_parts.push(line.trim().to_string());
        }
        let text = text_parts.join("\n");
        let text_no_newline = text_parts.join(" ");

        let list = meta
            .sections
            .iter()
            .find(|section| {
                section.kind == "list" && section.start <= raw.start && section.end >= raw.start
            })
            .map(|section| section.start as i64)
            .unwrap_or(-1);
        let section_name = find_previous_header(raw.start, &meta.headings);
        let section_link = match &section_name {
            Some(name) => header_link(path, name),
            None => file_link(path),
        };
        let link = match &raw.id {
            Some(id) => block_link(path, id),
            None => section_link.clone(),
        };
        let mut item_links = Vec::new();
        for line in raw.start..=raw.end {
            if let Some(extra) = links_by_line.get(&line) {
                item_links.extend(extra.iter().cloned());
            }
        }
        let mut fields: Vec<(String, Vec<Value>)> = Vec::new();
        for field in extract_inline_fields(&text_no_newline, true) {
            add_field(&mut fields, &field.0, field.1);
        }
        if raw.task.is_none() && fields.is_empty() {
            if let Some((key, value)) = extract_full_line_field(&text_no_newline) {
                add_field(&mut fields, &key, value);
            }
        }
        let task = raw.task.as_ref().map(|status| TaskInfo {
            status: status.clone(),
            checked: status != "" && status != " ",
            completed: status.eq_ignore_ascii_case("x"),
            fully_completed: status.eq_ignore_ascii_case("x"),
        });
        let item = ParsedItem {
            symbol,
            link,
            section: section_link,
            text,
            tags: common_tags(&text_no_newline),
            links: item_links,
            line: raw.start,
            line_count: raw.end.saturating_sub(raw.start) + 1,
            list,
            parent: if raw.parent >= 0 {
                Some(raw.parent as usize)
            } else {
                None
            },
            children: Vec::new(),
            block_id: raw.id.clone(),
            task,
            fields,
        };
        if idx < items.len() {
            // 理论上不会发生；保持顺序。
            items[idx] = item;
        } else {
            items.push(item);
        }
    }

    // Pass 1: children
    for idx in 0..items.len() {
        if let Some(parent) = items[idx].parent {
            if let Some(parent_idx) = cache.get(&parent).copied() {
                let line = items[idx].line;
                if parent_idx < items.len() {
                    items[parent_idx].children.push(line);
                }
            }
        }
    }

    // Pass 3: fullyCompleted 向上传播
    for idx in 0..items.len() {
        if !items[idx].task.is_some() {
            continue;
        }
        let completed = items[idx]
            .task
            .as_ref()
            .map(|t| t.completed)
            .unwrap_or(false);
        let mut current = Some(idx);
        let mut guard = 0usize;
        while let Some(pos) = current {
            if guard > items.len() {
                break;
            }
            guard += 1;
            let parent = items[pos].parent.and_then(|line| cache.get(&line).copied());
            if let Some(task) = items[pos].task.as_mut() {
                task.fully_completed = task.fully_completed && completed;
            }
            current = parent;
        }
    }

    items
}

fn extract_cached_metadata(content: &str) -> CachedMetadata {
    let mut meta = CachedMetadata::default();
    let lines: Vec<&str> = content.split('\n').collect();
    let n = lines.len();
    let mut idx = 0usize;

    // ---- frontmatter ----
    if lines.first().map(|line| line.trim()) == Some("---") {
        let mut close = None;
        for (j, line) in lines.iter().enumerate().skip(1) {
            let trimmed = line.trim();
            if trimmed == "---" || trimmed == "..." {
                close = Some(j);
                break;
            }
        }
        if let Some(close) = close {
            let raw = lines[1..close].join("\n");
            if let Ok(parsed) = serde_yaml::from_str::<Value>(&raw) {
                if parsed.is_object() {
                    meta.frontmatter = parsed.as_object().cloned();
                }
            }
            meta.frontmatter_links = extract_links_in_lines(&raw)
                .into_iter()
                .filter(|hit| !hit.embed)
                .map(|mut hit| {
                    hit.line = 0;
                    hit
                })
                .collect();
            idx = close + 1;
        }
    }

    let mut parent_stack: Vec<(usize, usize)> = Vec::new();
    let mut para_start: Option<usize> = None;
    let mut quote_start: Option<usize> = None;

    let flush_paragraph =
        |meta: &mut CachedMetadata, para_start: &mut Option<usize>, end: usize| {
            if let Some(start) = para_start.take() {
                meta.sections.push(Section {
                    kind: "paragraph",
                    start,
                    end,
                });
            }
        };
    let flush_quote = |meta: &mut CachedMetadata, quote_start: &mut Option<usize>, end: usize| {
        if let Some(start) = quote_start.take() {
            meta.sections.push(Section {
                kind: "quote",
                start,
                end,
            });
        }
    };

    while idx < n {
        let line = lines[idx];
        if let Some(caps) = re_fence().captures(line) {
            flush_paragraph(&mut meta, &mut para_start, idx.saturating_sub(1));
            flush_quote(&mut meta, &mut quote_start, idx.saturating_sub(1));
            let marker = caps.get(1).map(|m| m.as_str()).unwrap_or("```");
            let mut close = None;
            for (j, candidate) in lines.iter().enumerate().skip(idx + 1) {
                if candidate.trim_start().starts_with(marker) {
                    close = Some(j);
                    break;
                }
            }
            let end = close.unwrap_or(n.saturating_sub(1));
            meta.sections.push(Section {
                kind: "code",
                start: idx,
                end,
            });
            idx = end + 1;
            continue;
        }

        if let Some(caps) = re_heading().captures(line) {
            flush_paragraph(&mut meta, &mut para_start, idx.saturating_sub(1));
            flush_quote(&mut meta, &mut quote_start, idx.saturating_sub(1));
            meta.sections.push(Section {
                kind: "heading",
                start: idx,
                end: idx,
            });
            meta.headings.push(Heading {
                text: caps.get(2).map(|m| m.as_str()).unwrap_or("").to_string(),
                line: idx,
            });
            record_line(&mut meta, line, idx, false);
            idx += 1;
            continue;
        }

        if re_ruling().is_match(line) {
            flush_paragraph(&mut meta, &mut para_start, idx.saturating_sub(1));
            flush_quote(&mut meta, &mut quote_start, idx.saturating_sub(1));
            meta.sections.push(Section {
                kind: "ruling",
                start: idx,
                end: idx,
            });
            idx += 1;
            continue;
        }

        if line.trim_start().starts_with('>') {
            flush_paragraph(&mut meta, &mut para_start, idx.saturating_sub(1));
            if quote_start.is_none() {
                quote_start = Some(idx);
            }
            if let Some(caps) = re_list_item().captures(line) {
                let end = list_span_end(idx, &caps, &lines);
                record_line(&mut meta, line, idx, true);
                push_list_item(&mut meta, &mut parent_stack, idx, end, &caps, &lines);
                idx = end + 1;
                continue;
            }
            record_line(&mut meta, line, idx, false);
            idx += 1;
            continue;
        }
        flush_quote(&mut meta, &mut quote_start, idx.saturating_sub(1));

        if line.trim().is_empty() {
            flush_paragraph(&mut meta, &mut para_start, idx.saturating_sub(1));
            idx += 1;
            continue;
        }

        if re_list_item().is_match(line) {
            flush_paragraph(&mut meta, &mut para_start, idx.saturating_sub(1));
            let run_start = idx;
            let mut run_end = idx;
            let mut cursor = idx;
            while cursor < n {
                let candidate = lines[cursor];
                if let Some(item_caps) = re_list_item().captures(candidate) {
                    let span_end = list_span_end(cursor, &item_caps, &lines);
                    record_line(&mut meta, candidate, cursor, true);
                    push_list_item(
                        &mut meta,
                        &mut parent_stack,
                        cursor,
                        span_end,
                        &item_caps,
                        &lines,
                    );
                    run_end = run_end.max(span_end);
                    cursor += 1;
                    continue;
                }
                if candidate.trim().is_empty() {
                    let mut next = cursor + 1;
                    while next < n && lines[next].trim().is_empty() {
                        next += 1;
                    }
                    if next < n && re_list_item().is_match(lines[next]) {
                        run_end = run_end.max(next - 1);
                        cursor = next;
                        continue;
                    }
                    break;
                }
                if re_fence().is_match(candidate)
                    || re_heading().is_match(candidate)
                    || candidate.trim_start().starts_with('>')
                {
                    break;
                }
                let top = parent_stack.last().copied();
                if let Some((_, top_line)) = top {
                    if leading_spaces(candidate) > leading_spaces(lines[top_line]) {
                        run_end = run_end.max(cursor);
                        cursor += 1;
                        continue;
                    }
                }
                break;
            }
            meta.sections.push(Section {
                kind: "list",
                start: run_start,
                end: run_end,
            });
            parent_stack.clear();
            idx = run_end + 1;
            continue;
        }

        if para_start.is_none() {
            para_start = Some(idx);
        }
        record_line(&mut meta, line, idx, false);
        idx += 1;
    }
    flush_paragraph(&mut meta, &mut para_start, n.saturating_sub(1));
    flush_quote(&mut meta, &mut quote_start, n.saturating_sub(1));
    meta
}

fn record_line(meta: &mut CachedMetadata, line: &str, lineno: usize, in_list: bool) {
    // 与旧 daemon 的取景一致：列表项内部的 tag/link 不进入 page 级
    // CachedMetadata（列表项自己的 tags/links 由 dataview parseLists 另行处理）。
    if in_list {
        return;
    }
    for tag in extract_tags_in_line(line) {
        meta.tags.push(TagHit { tag });
    }
    for hit in extract_links_in_line(line) {
        let mut hit = hit;
        hit.line = lineno;
        if hit.embed {
            meta.embeds.push(hit);
        } else {
            meta.links.push(hit);
        }
    }
}

fn list_span_end(start: usize, _caps: &regex::Captures, lines: &[&str]) -> usize {
    let indent = leading_spaces(lines.get(start).copied().unwrap_or(""));
    let n = lines.len();
    let mut end = start;
    for (j, line) in lines.iter().enumerate().skip(start + 1) {
        if line.trim().is_empty() {
            break;
        }
        if re_list_item().is_match(line) {
            break;
        }
        if re_fence().is_match(line)
            || re_heading().is_match(line)
            || line.trim_start().starts_with('>')
        {
            break;
        }
        if leading_spaces(line) <= indent {
            break;
        }
        end = j;
        if j + 1 >= n {
            break;
        }
    }
    end
}

fn push_list_item(
    meta: &mut CachedMetadata,
    stack: &mut Vec<(usize, usize)>,
    line: usize,
    end: usize,
    _caps: &regex::Captures,
    lines: &[&str],
) {
    let indent = leading_spaces(lines.get(line).copied().unwrap_or(""));
    while stack.last().map(|(i, _)| *i >= indent).unwrap_or(false) {
        stack.pop();
    }
    let parent = stack.last().map(|(_, l)| *l as i64).unwrap_or(-1);
    stack.push((indent, line));

    let task = _caps.get(2).map(|m| {
        m.as_str()
            .trim_matches(|c| c == '[' || c == ']')
            .to_string()
    });
    let mut id = None;
    for j in (line..=end).rev() {
        if let Some(caps) = re_block_id().captures(lines.get(j).copied().unwrap_or("")) {
            id = caps.get(1).map(|m| m.as_str().to_string());
            break;
        }
    }
    meta.list_items.push(ListItemCache {
        start: line,
        end,
        parent,
        id,
        task,
    });
}

fn leading_spaces(line: &str) -> usize {
    line.chars().take_while(|c| *c == ' ' || *c == '\t').count()
}

fn list_item_lines(meta: &CachedMetadata) -> HashSet<usize> {
    let mut out = HashSet::new();
    for item in &meta.list_items {
        for line in item.start..=item.end {
            out.insert(line);
        }
    }
    out
}

fn frontmatter_body_start(content: &str) -> usize {
    let lines: Vec<&str> = content.split('\n').collect();
    if lines.first().map(|line| line.trim()) != Some("---") {
        return 0;
    }
    for (j, line) in lines.iter().enumerate().skip(1) {
        let trimmed = line.trim();
        if trimmed == "---" || trimmed == "..." {
            return j + 1;
        }
    }
    0
}

fn find_previous_header(line: usize, headings: &[Heading]) -> Option<String> {
    let first = headings.first()?;
    if first.line > line {
        return None;
    }
    headings
        .iter()
        .filter(|heading| heading.line <= line)
        .last()
        .map(|heading| heading.text.clone())
}

fn common_tags(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    for caps in re_tag().captures_iter(text) {
        if let Some(tag) = caps.get(1) {
            // Dataview `parseLists` 的 common.extractTags 走 EXPRESSION.tag，
            // 纯数字 tag（`#6`）合法；与 CachedMetadata 的 page 级 tags 不同。
            out.push(format!("#{}", tag.as_str()));
        }
    }
    out
}

fn extract_tags_in_line(line: &str) -> Vec<String> {
    let bare = re_inline_code().replace_all(line, " ");
    let bare = re_md_link_strip().replace_all(&bare, " ");
    let bare = re_wikilink_strip().replace_all(&bare, " ");
    let mut out = Vec::new();
    for caps in re_page_tag().captures_iter(&bare) {
        if let Some(tag) = caps.get(2) {
            if !tag.as_str().chars().all(|c| c.is_ascii_digit()) {
                out.push(format!("#{}", tag.as_str()));
            }
        }
    }
    out
}

fn extract_links_in_lines(raw: &str) -> Vec<LinkHit> {
    let mut out = Vec::new();
    for (line_no, line) in raw.split('\n').enumerate() {
        for hit in extract_links_in_line(line) {
            out.push(LinkHit {
                line: line_no,
                ..hit
            });
        }
    }
    out
}

fn extract_links_in_line(line: &str) -> Vec<LinkHit> {
    let mut out = Vec::new();
    for caps in re_link_scan().captures_iter(line) {
        if let Some(wiki) = caps.get(2) {
            let raw = wiki.as_str();
            let (link, display) = split_display(raw);
            if link.trim().is_empty() {
                continue;
            }
            out.push(LinkHit {
                link: link.trim().to_string(),
                display,
                embed: caps.get(1).map(|m| m.as_str() == "!").unwrap_or(false),
                line: 0,
            });
        } else if let Some(target) = caps.get(5) {
            let target = target
                .as_str()
                .trim()
                .trim_matches(|c| c == '<' || c == '>');
            let link = target.split_whitespace().next().unwrap_or("");
            if link.is_empty() {
                continue;
            }
            out.push(LinkHit {
                link: link.to_string(),
                display: caps
                    .get(4)
                    .map(|m| m.as_str().to_string())
                    .filter(|s| !s.is_empty()),
                embed: caps.get(3).map(|m| m.as_str() == "!").unwrap_or(false),
                line: 0,
            });
        }
    }
    out
}

fn split_display(raw: &str) -> (String, Option<String>) {
    match raw.split_once('|') {
        Some((link, display)) => (link.trim().to_string(), Some(display.trim().to_string())),
        None => (raw.trim().to_string(), None),
    }
}

fn split_frontmatter(value: &Value, whitespace: bool) -> Vec<String> {
    match value {
        Value::Array(items) => items
            .iter()
            .flat_map(|item| split_frontmatter(item, whitespace))
            .collect(),
        Value::Null => Vec::new(),
        Value::String(text) => {
            let mut parts: Vec<String> = if whitespace {
                text.split(|c: char| c == ',' || c.is_whitespace())
                    .filter(|part| !part.is_empty())
                    .map(|part| part.trim().to_string())
                    .collect()
            } else {
                text.split(',')
                    .map(|part| part.trim().to_string())
                    .collect()
            };
            parts.retain(|part| !part.is_empty());
            parts
        }
        other => vec![other.to_string()],
    }
}

fn parse_frontmatter(value: &Value) -> Value {
    match value {
        Value::String(text) => parse_inline_value(text),
        Value::Array(items) => Value::Array(items.iter().map(parse_frontmatter).collect()),
        Value::Object(map) => Value::Object(
            map.iter()
                .map(|(key, value)| (key.clone(), parse_frontmatter(value)))
                .collect(),
        ),
        _ => value.clone(),
    }
}

fn frontmatter_value(value: &Map<String, Value>) -> Value {
    Value::Object(
        value
            .iter()
            .filter(|(key, _)| key.as_str() != "position")
            .map(|(key, value)| (key.clone(), value.clone()))
            .collect(),
    )
}

fn add_field(fields: &mut Vec<(String, Vec<Value>)>, key: &str, value: Value) {
    if let Some((_, values)) = fields.iter_mut().find(|(existing, _)| existing == key) {
        values.push(value);
    } else {
        fields.push((key.to_string(), vec![value]));
    }
}

fn finalize_fields(fields: Vec<(String, Vec<Value>)>) -> Vec<(String, Value)> {
    let existing: HashSet<String> = fields.iter().map(|(key, _)| key.clone()).collect();
    let mut normalized: Vec<(String, Vec<Value>)> = Vec::new();
    for (key, values) in &fields {
        let norm = canonicalize_var_name(key);
        if norm.is_empty() || existing.contains(&norm) {
            continue;
        }
        if let Some((_, target)) = normalized
            .iter_mut()
            .find(|(existing, _)| existing == &norm)
        {
            target.extend(values.iter().cloned());
        } else {
            normalized.push((norm, values.clone()));
        }
    }
    let mut merged: Vec<(String, Vec<Value>)> = Vec::new();
    for (key, values) in fields.into_iter().chain(normalized) {
        if let Some((_, target)) = merged.iter_mut().find(|(existing, _)| existing == &key) {
            target.extend(values);
        } else {
            merged.push((key, values));
        }
    }
    merged
        .into_iter()
        .map(|(key, mut values)| {
            if values.len() == 1 {
                (key, values.remove(0))
            } else {
                (key, Value::Array(values))
            }
        })
        .collect()
}

fn canonicalize_var_name(name: &str) -> String {
    let mut out = String::new();
    for ch in name.chars() {
        if ch.is_alphanumeric() || ch == '_' || ch == '-' || ch == '/' {
            out.extend(ch.to_lowercase());
        } else if ch.is_whitespace() {
            out.push('-');
        }
    }
    out
}

fn find_day(path: &str, fields: &[(String, Value)]) -> Option<Value> {
    for (key, value) in fields {
        if !key.eq_ignore_ascii_case("date") && !key.eq_ignore_ascii_case("day") {
            continue;
        }
        if is_date_marker(value) {
            return Some(value.clone());
        }
        if let Value::Array(items) = value {
            if let Some(first) = items.first() {
                if is_date_marker(first) {
                    return Some(first.clone());
                }
            }
        }
        if let Some(link) = link_path(value) {
            if let Some(date) = parse_date_from_text(&link) {
                return Some(date);
            }
        }
    }
    let file_name = path.rsplit('/').next().unwrap_or(path);
    parse_date_from_text(file_name)
}

fn is_date_marker(value: &Value) -> bool {
    value
        .get("___transfer-type")
        .and_then(Value::as_str)
        .map(|kind| kind == "date")
        .unwrap_or(false)
}

fn link_path(value: &Value) -> Option<String> {
    if value.get("___transfer-type").and_then(Value::as_str) == Some("link") {
        return value
            .get("value")
            .and_then(|v| v.get("path"))
            .and_then(Value::as_str)
            .map(str::to_string);
    }
    None
}

fn parse_date_from_text(text: &str) -> Option<Value> {
    // 与 Dataview `extractDate` 一致：先 `YYYY-MM-DD`，再紧凑 `YYYYMMDD`；
    // 月份/日期越界时 Luxon 返回 invalid DateTime，序列化后 value 为 `{}`。
    let caps = re_file_date()
        .captures(text)
        .or_else(|| re_file_date_compact().captures(text))?;
    let year: i32 = caps.get(1)?.as_str().parse().ok()?;
    let month: u32 = caps.get(2)?.as_str().parse().ok()?;
    let day: u32 = caps.get(3)?.as_str().parse().ok()?;
    Some(date_marker_with_zone(year, month, day, 0, 0, 0, 0, None))
}

fn parse_inline_value(text: &str) -> Value {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return Value::Null;
    }
    if let Some((embed, inner)) = parse_whole_link(trimmed) {
        return link_value(&inner, Some(embed), None);
    }
    if let Some(date) = parse_date_text(trimmed) {
        return date;
    }
    if let Some(duration) = parse_duration_text(trimmed) {
        return duration;
    }
    if trimmed == "true" {
        return json!(true);
    }
    if trimmed == "false" {
        return json!(false);
    }
    if trimmed.eq_ignore_ascii_case("null") {
        return Value::Null;
    }
    if let Ok(number) = trimmed.parse::<i64>() {
        return json!(number);
    }
    if let Ok(number) = trimmed.parse::<f64>() {
        return json!(number);
    }
    json!(trimmed)
}

fn parse_whole_link(text: &str) -> Option<(bool, String)> {
    let (embed, rest) = if let Some(rest) = text.strip_prefix("![[") {
        (true, rest)
    } else if let Some(rest) = text.strip_prefix("[[") {
        (false, rest)
    } else {
        return None;
    };
    let (link, _) = split_display(rest.strip_suffix("]]")?);
    Some((embed, link))
}

fn parse_date_text(text: &str) -> Option<Value> {
    let caps = re_date().captures(text)?;
    let year: i32 = caps.get(1)?.as_str().parse().ok()?;
    let month: u32 = caps.get(2)?.as_str().parse().ok()?;
    let day: u32 = caps.get(3)?.as_str().parse().ok()?;
    let hour: u32 = caps
        .get(4)
        .and_then(|m| m.as_str().parse().ok())
        .unwrap_or(0);
    let minute: u32 = caps
        .get(5)
        .and_then(|m| m.as_str().parse().ok())
        .unwrap_or(0);
    let second: u32 = caps
        .get(6)
        .and_then(|m| m.as_str().parse().ok())
        .unwrap_or(0);
    let millisecond: u32 = caps
        .get(7)
        .and_then(|m| m.as_str().parse().ok())
        .unwrap_or(0);
    let zone = caps.get(8).map(|m| {
        let raw = m.as_str();
        if raw.eq_ignore_ascii_case("Z") {
            "UTC".to_string()
        } else if let Some(name) = raw.strip_prefix('[').and_then(|s| s.strip_suffix(']')) {
            name.to_string()
        } else {
            // Luxon 的 zoneName 会把 +08:00 规范成 UTC+8。
            let sign = &raw[..1];
            let rest = &raw[1..];
            let offset = if let Some((h, m)) = rest.split_once(':') {
                let h: u32 = h.parse().unwrap_or(0);
                let m: u32 = m.parse().unwrap_or(0);
                if m == 0 {
                    format!("{sign}{h}")
                } else {
                    format!("{sign}{h}:{m:02}")
                }
            } else {
                rest.to_string()
            };
            format!("UTC{offset}")
        }
    });
    Some(date_marker_with_zone(
        year,
        month,
        day,
        hour,
        minute,
        second,
        millisecond,
        zone.as_deref(),
    ))
}

fn parse_duration_text(text: &str) -> Option<Value> {
    let caps = re_duration().captures(text)?;
    let amount: f64 = caps.get(1)?.as_str().parse().ok()?;
    let unit = caps.get(2)?.as_str().to_lowercase();
    let key = if unit.starts_with('y') {
        "years"
    } else if unit.starts_with("mo") {
        "months"
    } else if unit.starts_with('w') {
        "weeks"
    } else if unit == "d" || unit.starts_with("day") {
        "days"
    } else if unit == "h" || unit.starts_with("hour") || unit.starts_with("hr") {
        "hours"
    } else if unit == "m" || unit.starts_with("min") {
        "minutes"
    } else if unit == "s" || unit.starts_with("sec") {
        "seconds"
    } else {
        "milliseconds"
    };
    Some(json!({
        "___transfer-type": "duration",
        "value": { key: amount },
    }))
}

fn date_marker(ms: i64) -> Value {
    use chrono::{Local, TimeZone};
    let Some(dt) = Local.timestamp_millis_opt(ms).single() else {
        return Value::Null;
    };
    date_marker_from_parts(
        chrono::Datelike::year(&dt),
        chrono::Datelike::month(&dt) as u32,
        chrono::Datelike::day(&dt) as u32,
        chrono::Timelike::hour(&dt),
        chrono::Timelike::minute(&dt),
        chrono::Timelike::second(&dt),
        chrono::Timelike::nanosecond(&dt) / 1_000_000,
    )
}

fn date_marker_from_parts(
    year: i32,
    month: u32,
    day: u32,
    hour: u32,
    minute: u32,
    second: u32,
    millisecond: u32,
) -> Value {
    date_marker_with_zone(year, month, day, hour, minute, second, millisecond, None)
}

fn date_marker_with_zone(
    year: i32,
    month: u32,
    day: u32,
    hour: u32,
    minute: u32,
    second: u32,
    millisecond: u32,
    zone: Option<&str>,
) -> Value {
    use chrono::{NaiveDate, NaiveTime};
    let valid = NaiveDate::from_ymd_opt(year, month, day)
        .and_then(|date| {
            NaiveTime::from_hms_milli_opt(hour, minute, second, millisecond)
                .map(|time| (date, time))
        })
        .is_some();
    if !valid {
        // Luxon invalid DateTime 的 toObject() 是空对象。
        return json!({
            "___transfer-type": "date",
            "value": {},
            "options": {},
        });
    }
    let options = match zone {
        Some(zone) => json!({ "zone": zone }),
        None => json!({}),
    };
    json!({
        "___transfer-type": "date",
        "value": {
            "year": year,
            "month": month,
            "day": day,
            "hour": hour,
            "minute": minute,
            "second": second,
            "millisecond": millisecond,
        },
        "options": options,
    })
}

fn link_value(raw: &str, embed: Option<bool>, display: Option<&str>) -> Value {
    let (path, subpath, kind) = if let Some((path, block)) = raw.split_once("#^") {
        (path, Some(block.to_string()), "block")
    } else if let Some((path, header)) = raw.split_once('#') {
        (path, Some(normalize_header(header)), "header")
    } else {
        (raw, None, "file")
    };
    let mut object = Map::new();
    object.insert("path".into(), json!(path));
    object.insert("type".into(), json!(kind));
    if let Some(subpath) = subpath {
        object.insert("subpath".into(), json!(subpath));
    }
    if let Some(display) = display {
        if !display.is_empty() {
            object.insert("display".into(), json!(display));
        }
    }
    if let Some(embed) = embed {
        object.insert("embed".into(), json!(embed));
    }
    json!({ "___transfer-type": "link", "value": object })
}

fn file_link(path: &str) -> Value {
    link_value(path, Some(false), None)
}

fn header_link(path: &str, header: &str) -> Value {
    link_value(&format!("{path}#{header}"), None, None)
}

fn block_link(path: &str, id: &str) -> Value {
    link_value(&format!("{path}#^{id}"), None, None)
}

fn normalize_header(header: &str) -> String {
    let mut out = String::new();
    for ch in header.chars() {
        if ch.is_alphanumeric() || ch == '_' || ch == '-' || is_emoji_char(ch) {
            out.push(ch);
        } else {
            out.push(' ');
        }
    }
    out.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Dataview 的 `HEADER_CANONICALIZER` 先匹配 `emoji-regex`，emoji 原样保留，
/// 不像普通标点那样被归一成空格。
fn is_emoji_char(ch: char) -> bool {
    let code = ch as u32;
    matches!(
        code,
        0x00A9 | 0x00AE | 0x203C | 0x2049 | 0x2122 | 0x2139 | 0x20E3
            | 0x2600..=0x27BF
            | 0x2B00..=0x2BFF
            | 0x3030
            | 0x303D
            | 0x3297
            | 0x3299
            | 0xFE00..=0xFE0F
            | 0x1F000..=0x1FAFF
            | 0x200D
    )
}

fn map_marker(entries: Vec<(String, Value)>) -> Value {
    let pairs: Vec<Value> = entries
        .into_iter()
        .map(|(key, value)| json!([json!(key), value]))
        .collect();
    json!({ "___dv-map": pairs })
}

fn set_marker(values: Vec<String>) -> Value {
    let mut seen = HashSet::new();
    let unique: Vec<Value> = values
        .into_iter()
        .filter(|value| seen.insert(value.clone()))
        .map(|value| json!(value))
        .collect();
    json!({ "___dv-set": unique })
}

// ---- inline fields ----

fn extract_inline_fields(line: &str, include_task_fields: bool) -> Vec<(String, Value)> {
    let mut found = Vec::new();
    for open in ['[', '('] {
        let close = if open == '[' { ']' } else { ')' };
        let mut search = 0;
        while let Some(offset) = line[search..].find(open) {
            let start = search + offset;
            if let Some(field) = parse_inline_field(line, start, open, close) {
                search = field.2;
                found.push((field.0, field.1));
            } else {
                search = start + open.len_utf8();
            }
        }
    }
    if include_task_fields {
        for key in ["created", "start", "scheduled", "due", "completion"] {
            if let Some(regex) = re_emoji_date(key) {
                if let Some(caps) = regex.captures(line) {
                    if let Some(value) = caps.get(1) {
                        found.push((key.to_string(), parse_inline_value(value.as_str())));
                    }
                }
            }
        }
    }
    found
}

fn parse_inline_field(
    line: &str,
    start: usize,
    open: char,
    close: char,
) -> Option<(String, Value, usize)> {
    let rest = &line[start + open.len_utf8()..];
    let sep = rest.find("::")?;
    let key = rest[..sep].trim();
    if key.is_empty()
        || key.contains('[')
        || key.contains(']')
        || key.contains('(')
        || key.contains(')')
    {
        return None;
    }
    let value_start = start + open.len_utf8() + sep + 2;
    let value_end = find_closing(line, value_start, open, close)?;
    let value = line[value_start..value_end].trim();
    Some((
        key.to_string(),
        parse_inline_value(value),
        value_end + close.len_utf8(),
    ))
}

fn find_closing(line: &str, start: usize, open: char, close: char) -> Option<usize> {
    let mut nesting = 0i32;
    let mut escaped = false;
    for (offset, ch) in line[start..].char_indices() {
        let index = start + offset;
        if ch == '\\' {
            escaped = !escaped;
            continue;
        }
        if escaped {
            escaped = false;
            continue;
        }
        if ch == open {
            nesting += 1;
        } else if ch == close {
            nesting -= 1;
            if nesting < 0 {
                return Some(index);
            }
        }
    }
    None
}

fn extract_full_line_field(text: &str) -> Option<(String, Value)> {
    let sep = text.find("::")?;
    let raw_key = text[..sep].trim();
    let key = clean_full_line_key(raw_key)?;
    Some((key, parse_inline_value(text[sep + 2..].trim())))
}

fn clean_full_line_key(raw: &str) -> Option<String> {
    let key = raw.trim_start_matches(|c: char| {
        !(c.is_alphanumeric() || c == '_' || c == '-') && c != ' ' && c != '\t'
    });
    let key = key.trim_end_matches(|c: char| matches!(c, '_' | '*' | '~' | '`'));
    if key.is_empty() {
        // Dataview 的 FULL_LINE_KEY_PARSER 允许零个 key part（`:: v` 会产出
        // 空 key），旧 daemon 的 list item fields 里确有这种条目。
        return Some(String::new());
    }
    if !key.chars().all(|ch| {
        ch.is_alphanumeric()
            || ch == '_'
            || ch == '-'
            || ch == '/'
            || ch.is_whitespace()
            || (ch as u32) >= 0x1F000
    }) {
        return None;
    }
    Some(key.trim().to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn frontmatter_and_inline_fields() {
        let page = parse_page(
            "2026-01-02.md",
            "---\ntags: [a, b]\naliases: [x]\ndate: 2026-01-02\nrating: 5\n---\n\n# Title\n\nkey:: value\n[other:: [[Note|display]]]\n",
            0,
            0,
            1,
        );
        assert!(page.get("frontmatter").unwrap().get("tags").is_some());
        let fields = page.get("fields").unwrap();
        assert!(fields
            .get("___dv-map")
            .unwrap()
            .as_array()
            .unwrap()
            .iter()
            .any(|pair| pair.get(0).unwrap() == "rating"));
        assert!(fields
            .get("___dv-map")
            .unwrap()
            .as_array()
            .unwrap()
            .iter()
            .any(|pair| pair.get(0).unwrap() == "other"));
        assert!(page.get("day").unwrap().get("___transfer-type").is_some());
    }

    #[test]
    fn list_task_and_block_id() {
        let page = parse_page(
            "tasks.md",
            "- [ ] parent\n\t- [x] child ^abc\n- plain:: field\n",
            0,
            0,
            1,
        );
        let lists = page.get("lists").unwrap().as_array().unwrap();
        assert_eq!(lists.len(), 3);
        assert_eq!(
            lists[0]
                .get("task")
                .unwrap()
                .get("status")
                .unwrap()
                .as_str(),
            Some(" ")
        );
        assert_eq!(lists[1].get("blockId").unwrap().as_str(), Some("abc"));
        assert!(lists[1]
            .get("task")
            .unwrap()
            .get("fullyCompleted")
            .unwrap()
            .as_bool()
            .unwrap());
        assert_eq!(
            lists[2]
                .get("fields")
                .unwrap()
                .get("___dv-map")
                .unwrap()
                .as_array()
                .unwrap()[0]
                .get(0)
                .unwrap()
                .as_str(),
            Some("plain")
        );
    }

    #[test]
    fn links_and_tags() {
        let page = parse_page("x.md", "text #tag [[a#h|shown]] ![[b]]\n", 0, 0, 1);
        assert!(page
            .get("tags")
            .unwrap()
            .get("___dv-set")
            .unwrap()
            .as_array()
            .unwrap()
            .iter()
            .any(|v| v == "#tag"));
        let links = page.get("links").unwrap().as_array().unwrap();
        assert_eq!(links.len(), 2);
        assert_eq!(
            links[0].get("___transfer-type").unwrap().as_str(),
            Some("link")
        );
    }

    #[test]
    fn edge_dates_bare_list_and_empty_key() {
        let invalid = parse_page("_probe-1792661189505.md", "*\n- :: v\n", 0, 0, 1);
        assert_eq!(invalid.get("lists").unwrap().as_array().unwrap().len(), 2);
        assert!(invalid.get("lists").unwrap().as_array().unwrap()[1]
            .get("fields")
            .unwrap()
            .get("___dv-map")
            .unwrap()
            .as_array()
            .unwrap()[0]
            .get(0)
            .unwrap()
            .as_str()
            .unwrap()
            .is_empty());
        assert!(invalid
            .get("day")
            .unwrap()
            .get("value")
            .unwrap()
            .as_object()
            .unwrap()
            .is_empty());

        let compact = parse_page("保养报告-20261204.md", "", 0, 0, 1);
        assert_eq!(
            compact
                .get("day")
                .unwrap()
                .get("value")
                .unwrap()
                .get("year")
                .unwrap()
                .as_i64(),
            Some(2026)
        );
        assert_eq!(
            compact
                .get("day")
                .unwrap()
                .get("value")
                .unwrap()
                .get("month")
                .unwrap()
                .as_i64(),
            Some(12)
        );
        assert_eq!(normalize_header("✨ Features"), "✨ Features");
    }
}
