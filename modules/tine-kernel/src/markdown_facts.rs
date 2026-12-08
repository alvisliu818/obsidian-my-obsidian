//! Markdown / Canvas -> index facts，对应旧内核的
//! `modules/md-editor/src/index/fileFacts.ts`。
//!
//! 只做「块索引需要的语义」：Logseq outline、块属性、`#tag`、`[[link]]`、
//! `((block-ref))`、卡片答案、页面属性。解析结果与旧内核同表、同 bkey 规则，
//! 因此旧 `.sqlite` 可以原地继续用，不需要迁数据。

use regex::Regex;
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};
use std::sync::OnceLock;

const QUERY_PROPS: [&str; 3] = ["priority", "scheduled", "deadline"];

#[derive(Clone, Debug)]
pub struct BlockFact {
    pub bkey: String,
    pub id: String,
    pub ord: usize,
    pub depth: usize,
    pub parent_key: String,
    pub parent_id: String,
    pub text: String,
    pub marker: Option<String>,
    pub page: String,
    pub tags: Vec<String>,
    pub links: Vec<String>,
    pub refs: Vec<String>,
    pub props: BTreeMap<String, String>,
    pub block_props: BTreeMap<String, String>,
    pub is_card: bool,
    pub answer: String,
}

#[derive(Clone, Debug)]
pub struct FileFacts {
    pub path: String,
    pub page: String,
    pub page_props: BTreeMap<String, String>,
    pub blocks: Vec<BlockFact>,
    pub tags: Vec<String>,
}

#[derive(Debug, Clone)]
struct Node {
    text: String,
    marker: Option<String>,
    props: BTreeMap<String, String>,
    children: Vec<Node>,
    bare: bool,
    frontmatter: bool,
    depth: usize,
}

impl Node {
    fn new(text: String, marker: Option<String>) -> Self {
        Self {
            text,
            marker,
            props: BTreeMap::new(),
            children: Vec::new(),
            bare: false,
            frontmatter: false,
            depth: 0,
        }
    }
}

fn tag_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?:^|[\s(])#([\p{L}\d][\p{L}\d_/-]*)").unwrap())
}

fn wiki_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"\[\[([^\]]+)\]\]").unwrap())
}

fn inline_link_strip_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"!?\[[^\]]*\]\([^)]*\)").unwrap())
}

fn ref_use_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"!?\[([^\]]*)\]\[([^\]]*)\]").unwrap())
}

fn ref_def_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(
            r#"(?m)^[ \t]{0,3}\[([^\]]+)\]:[ \t]*(?:<([^>\n]*)>|(\S+))(?:[ \t]+["'(].*)?$"#,
        )
        .unwrap()
    })
}

fn html_link_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(
            r#"(?i)<\s*(?:img|a|video|audio|source|iframe|embed)\b[^>]*?\b(?:src|href)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))"#,
        )
        .unwrap()
    })
}

fn block_ref_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(
            r"\(\(([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})\)\)\}?",
        )
        .unwrap()
    })
}

fn property_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^([A-Za-z][A-Za-z0-9_-]*)::\s*(.*)$").unwrap())
}

fn frontmatter_prop_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^([A-Za-z][A-Za-z0-9_-]*):(.*)$").unwrap())
}

fn marker_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^(TODO|DOING|DONE)\s+(.*)$").unwrap())
}

fn task_prefix_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^\[[ xX]\]\s?(.*)$").unwrap())
}

fn fence_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^(\s*)(`{3,}|~{3,})(.*)$").unwrap())
}

fn math_fence_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^(\s*)\$\$[ \t]*$").unwrap())
}

fn list_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^(\s*)-(?:\s(.*))?$").unwrap())
}

fn structural_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"^(?:#{1,6}\s|#\+|>|\||<|%|\$\$|:|\d{1,9}[.)]\s|[*+]\s|(?:=+|\*+|_+|~+|\++)\s*$)")
            .unwrap()
    })
}

fn depth_of(line: &str) -> usize {
    let mut tabs = 0usize;
    let mut spaces = 0usize;
    for ch in line.chars() {
        match ch {
            '\t' => tabs += 1,
            ' ' => spaces += 1,
            _ => break,
        }
    }
    tabs + spaces / 2
}

fn strip_indent(line: &str, mut depth: usize) -> String {
    let mut rest = line.to_string();
    while depth > 0 {
        if let Some(next) = rest.strip_prefix('\t') {
            rest = next.to_string();
        } else if let Some(next) = rest.strip_prefix("  ") {
            rest = next.to_string();
        } else if let Some(next) = rest.strip_prefix(' ') {
            rest = next.to_string();
        } else {
            break;
        }
        depth -= 1;
    }
    rest
}

fn parse_marker(content: &str) -> (Option<String>, String) {
    if let Some(caps) = marker_re().captures(content) {
        return (
            Some(caps.get(1).unwrap().as_str().to_string()),
            caps.get(2).unwrap().as_str().to_string(),
        );
    }
    (None, content.to_string())
}

fn strip_task_prefix(text: &str) -> String {
    task_prefix_re()
        .captures(text)
        .and_then(|caps| caps.get(1))
        .map(|m| m.as_str().to_string())
        .unwrap_or_else(|| text.to_string())
}

fn decode_uri_component(raw: &str) -> String {
    percent_encoding::percent_decode_str(raw)
        .decode_utf8_lossy()
        .to_string()
}

fn normalize_link_target(raw: &str) -> String {
    let mut s = raw.split('|').next().unwrap_or("").trim().to_string();
    if let Some(hash) = s.find('#') {
        if hash > 0 {
            s.truncate(hash);
        }
    }
    s = s.trim().to_string();
    let lower = s.to_ascii_lowercase();
    for ext in [".md", ".canvas"] {
        if lower.ends_with(ext) {
            s.truncate(s.len() - ext.len());
            break;
        }
    }
    if let Some(pos) = s.rfind(['/', '\\']) {
        s = s[pos + 1..].to_string();
    }
    s.to_lowercase()
}

fn normalize_raw_target(raw: &str) -> String {
    let mut s = decode_uri_component(raw.trim());
    if s.is_empty() || s.starts_with('#') {
        return String::new();
    }
    let lower = s.to_ascii_lowercase();
    if lower.starts_with("http://")
        || lower.starts_with("https://")
        || lower.starts_with("mailto:")
        || lower.starts_with("tel:")
        || lower.starts_with("obsidian:")
        || lower.starts_with("data:")
        || lower.starts_with("javascript:")
    {
        return String::new();
    }
    if lower.starts_with("file://") {
        s = s["file://".len()..].to_string();
    }
    normalize_link_target(&s)
}

fn collect_tags(text: &str) -> Vec<String> {
    let bare = wiki_re()
        .replace_all(text, " ")
        .to_string();
    let bare = inline_link_strip_re().replace_all(&bare, " ").to_string();
    let bare = ref_use_re().replace_all(&bare, " ").to_string();
    let bare = html_link_re().replace_all(&bare, " ").to_string();
    let mut out = BTreeSet::new();
    for caps in tag_re().captures_iter(&bare) {
        out.insert(caps.get(1).unwrap().as_str().to_lowercase());
    }
    out.into_iter().collect()
}

fn scan_inline_links(text: &str, out: &mut Vec<String>) {
    let mut i = 0usize;
    let bytes = text.as_bytes();
    while i < bytes.len() {
        let Some(open) = text[i..].find("](") else {
            break;
        };
        let open = i + open;
        let mut j = open + 2;
        while j < bytes.len() && (bytes[j] == b' ' || bytes[j] == b'\t') {
            j += 1;
        }
        if j < bytes.len() && bytes[j] == b'<' {
            if let Some(end_rel) = text[j + 1..].find('>') {
                let end = j + 1 + end_rel;
                out.push(text[j + 1..end].to_string());
                i = end + 1;
                continue;
            }
            i = open + 2;
            continue;
        }
        let mut depth = 0i32;
        let mut quote: Option<u8> = None;
        let mut k = j;
        while k < bytes.len() {
            let ch = bytes[k];
            if ch == b'\\' {
                k += 2;
                continue;
            }
            if let Some(q) = quote {
                if ch == q {
                    quote = None;
                }
                k += 1;
                continue;
            }
            if ch == b'"' || ch == b'\'' {
                quote = Some(ch);
                k += 1;
                continue;
            }
            if ch == b'(' {
                depth += 1;
            } else if ch == b')' {
                if depth == 0 {
                    break;
                }
                depth -= 1;
            }
            if ch == b'\n' {
                break;
            }
            k += 1;
        }
        let raw = text[j..k.min(bytes.len())].trim();
        let cleaned = Regex::new(r#"\s+(?:"[^"]*"|'[^']*')\s*$"#)
            .unwrap()
            .replace(raw, "")
            .trim()
            .to_string();
        out.push(cleaned);
        i = k + 1;
    }
}

fn collect_links(text: &str, defs: &BTreeMap<String, String>) -> Vec<String> {
    let mut raw_targets = Vec::new();
    for caps in wiki_re().captures_iter(text) {
        raw_targets.push(caps.get(1).unwrap().as_str().to_string());
    }
    scan_inline_links(text, &mut raw_targets);
    for caps in ref_use_re().captures_iter(text) {
        let label = caps
            .get(2)
            .map(|m| m.as_str())
            .filter(|s| !s.is_empty())
            .or_else(|| caps.get(1).map(|m| m.as_str()))
            .unwrap_or("")
            .trim()
            .to_lowercase();
        if let Some(raw) = defs.get(&label) {
            raw_targets.push(raw.clone());
        }
    }
    for caps in html_link_re().captures_iter(text) {
        if let Some(m) = caps.get(1).or_else(|| caps.get(2)).or_else(|| caps.get(3)) {
            raw_targets.push(m.as_str().to_string());
        }
    }
    let mut out = BTreeSet::new();
    for raw in raw_targets {
        let normalized = normalize_raw_target(&raw);
        if !normalized.is_empty() {
            out.insert(normalized);
        }
    }
    out.into_iter().collect()
}

fn parse_reference_defs(content: &str) -> BTreeMap<String, String> {
    let mut out = BTreeMap::new();
    // 文件从磁盘读出来通常是 CRLF，`$` 不会匹配到 \r 前，必须先归一化。
    let normalized = content.replace("\r\n", "\n").replace('\r', "\n");
    for caps in ref_def_re().captures_iter(&normalized) {
        let label = caps.get(1).unwrap().as_str().trim().to_lowercase();
        let raw = caps
            .get(2)
            .or_else(|| caps.get(3))
            .map(|m| m.as_str().trim())
            .unwrap_or("");
        if !label.is_empty() && !raw.is_empty() {
            out.insert(label, raw.to_string());
        }
    }
    out
}

fn collect_refs(text: &str, self_id: &str) -> Vec<String> {
    let mut out = Vec::new();
    for caps in block_ref_re().captures_iter(text) {
        let id = caps.get(1).unwrap().as_str();
        if id.eq_ignore_ascii_case(self_id) {
            continue;
        }
        if !out.iter().any(|item: &String| item.eq_ignore_ascii_case(id)) {
            out.push(id.to_string());
        }
    }
    out
}

fn bkey_of(path: &str, ord: usize, id: &str) -> String {
    if id.is_empty() {
        format!("~{path}#{ord}")
    } else {
        format!("~{id}@{path}#{ord}")
    }
}

fn serialize_block(node: &Node, depth: usize) -> String {
    let pad = "\t".repeat(depth);
    let mut out = Vec::new();
    let marker = node
        .marker
        .as_ref()
        .map(|m| format!("{m} "))
        .unwrap_or_default();
    let lines: Vec<&str> = node.text.split('\n').collect();
    out.push(format!("{pad}- {marker}{}", lines.first().copied().unwrap_or("")));
    for line in lines.iter().skip(1) {
        out.push(format!("{}{line}", "\t".repeat(depth + 1)));
    }
    for (key, value) in &node.props {
        out.push(format!("{}{key}:: {value}", "\t".repeat(depth + 1)));
    }
    for child in &node.children {
        out.push(serialize_block(child, depth + 1));
    }
    out.join("\n")
}

fn walk_node(
    node: &Node,
    depth: usize,
    parent_key: &str,
    parent_id: &str,
    path: &str,
    page: &str,
    defs: &BTreeMap<String, String>,
    facts: &mut Vec<BlockFact>,
    tag_set: &mut BTreeSet<String>,
    ord: &mut usize,
) {
    if node.bare && node.text.is_empty() {
        return;
    }
    let id = node.props.get("id").cloned().unwrap_or_default();
    let bkey = bkey_of(path, *ord, &id);
    let text = node.text.split('\n').next().unwrap_or("").to_string();
    let tags = collect_tags(&node.text);
    let mut props = BTreeMap::new();
    for key in QUERY_PROPS {
        if let Some(value) = node.props.get(key) {
            props.insert(key.to_string(), value.clone());
        }
    }
    let is_card = tags.iter().any(|tag| tag == "card");
    let answer = if is_card {
        node.children
            .iter()
            .map(|child| {
                serialize_block(child, 0)
                    .split('\n')
                    .map(|line| format!("\t{line}"))
                    .collect::<Vec<_>>()
                    .join("\n")
            })
            .collect::<Vec<_>>()
            .join("\n")
    } else {
        String::new()
    };
    facts.push(BlockFact {
        bkey: bkey.clone(),
        id: id.clone(),
        ord: *ord,
        depth: node.depth,
        parent_key: parent_key.to_string(),
        parent_id: parent_id.to_string(),
        text,
        marker: node.marker.clone(),
        page: page.to_string(),
        tags: tags.clone(),
        links: collect_links(&node.text, defs),
        refs: collect_refs(&node.text, &id),
        props,
        block_props: node.props.clone(),
        is_card,
        answer,
    });
    *ord += 1;
    for tag in tags {
        tag_set.insert(tag);
    }
    for child in &node.children {
        walk_node(child, depth + 1, &bkey, &id, path, page, defs, facts, tag_set, ord);
    }
}

fn node_at_mut<'a>(nodes: &'a mut Vec<Node>, path: &[usize]) -> Option<&'a mut Node> {
    let first = *path.first()?;
    let node = nodes.get_mut(first)?;
    if path.len() == 1 {
        Some(node)
    } else {
        node_at_mut(&mut node.children, &path[1..])
    }
}

fn node_depth(nodes: &Vec<Node>, path: &[usize]) -> usize {
    let mut cursor = nodes;
    let mut depth = 0usize;
    for (idx, part) in path.iter().enumerate() {
        let Some(node) = cursor.get(*part) else {
            break;
        };
        depth = node.depth;
        if idx + 1 == path.len() {
            return depth;
        }
        cursor = &node.children;
    }
    depth
}

fn parse_markdown_nodes(md: &str) -> (Vec<Node>, BTreeMap<String, String>) {
    let normalized = md.replace("\r\n", "\n").replace('\r', "\n");
    let lines: Vec<&str> = normalized.split('\n').collect();
    let mut nodes: Vec<Node> = Vec::new();
    let mut page_props = BTreeMap::new();
    let mut i = 0usize;

    // frontmatter：旧内核把它当第一个 frontmatter 块，保留 YAML 原文。
    if lines.first().map(|line| line.trim()) == Some("---") {
        let mut j = 1usize;
        while j < lines.len() && lines[j].trim() != "---" {
            j += 1;
        }
        if j < lines.len() {
            let body = lines[1..j].join("\n");
            let mut node = Node::new(body, None);
            node.frontmatter = true;
            for line in &lines[1..j] {
                if let Some(caps) = frontmatter_prop_re().captures(line) {
                    node.props.insert(
                        caps.get(1).unwrap().as_str().to_string(),
                        caps.get(2).unwrap().as_str().trim_start().to_string(),
                    );
                }
            }
            nodes.push(node);
            i = j + 1;
        }
    }

    // 文件顶部连续的 `key:: value`：旧内核的 page-props 首块。
    let mut page_prop_lines: Vec<(String, String)> = Vec::new();
    while i < lines.len() {
        let line = lines[i];
        if line.trim().is_empty() {
            break;
        }
        let trimmed = line.trim();
        if depth_of(line) == 0 && !page_prop_lines.is_empty() {
            if let Some(caps) = property_re().captures(trimmed) {
                page_prop_lines.push((
                    caps.get(1).unwrap().as_str().to_string(),
                    caps.get(2).unwrap().as_str().to_string(),
                ));
                i += 1;
                continue;
            }
        }
        if page_prop_lines.is_empty() && depth_of(line) == 0 {
            if let Some(caps) = property_re().captures(trimmed) {
                page_prop_lines.push((
                    caps.get(1).unwrap().as_str().to_string(),
                    caps.get(2).unwrap().as_str().to_string(),
                ));
                i += 1;
                continue;
            }
        }
        break;
    }
    if !page_prop_lines.is_empty() {
        let mut node = Node::new(String::new(), None);
        for (key, value) in &page_prop_lines {
            node.props.insert(key.clone(), value.clone());
            page_props.insert(key.clone(), value.clone());
        }
        nodes.push(node);
    }

    let mut stack: Vec<usize> = Vec::new();
    let mut last_list_path: Option<Vec<usize>> = None;
    let mut raw_buf: Vec<String> = Vec::new();
    let mut bare_buf: Vec<String> = Vec::new();

    let push_child = |nodes: &mut Vec<Node>, parent: Option<&[usize]>, node: Node| -> Vec<usize> {
        if let Some(path) = parent {
            let len = {
                let parent_node = node_at_mut(nodes, path).expect("list parent");
                parent_node.children.push(node);
                parent_node.children.len() - 1
            };
            let mut out = path.to_vec();
            out.push(len);
            return out;
        }
        nodes.push(node);
        vec![nodes.len() - 1]
    };

    let flush_raw = |nodes: &mut Vec<Node>, raw_buf: &mut Vec<String>| {
        if raw_buf.is_empty() {
            return;
        }
        let text = raw_buf.join("\n");
        raw_buf.clear();
        nodes.push(Node {
            text,
            marker: None,
            props: BTreeMap::new(),
            children: Vec::new(),
            bare: false,
            frontmatter: false,
            depth: 0,
        });
    };
    let flush_bare = |nodes: &mut Vec<Node>,
                      bare_buf: &mut Vec<String>,
                      last_block: &mut Option<Vec<usize>>| {
        if bare_buf.is_empty() {
            return;
        }
        let (marker, first) = parse_marker(&bare_buf[0]);
        let mut text = first;
        for line in bare_buf.iter().skip(1) {
            text.push('\n');
            text.push_str(line);
        }
        bare_buf.clear();
        nodes.push(Node {
            text,
            marker,
            props: BTreeMap::new(),
            children: Vec::new(),
            bare: true,
            frontmatter: false,
            depth: 0,
        });
        *last_block = Some(vec![nodes.len() - 1]);
    };

    let last_node_depth = |nodes: &Vec<Node>, path: &[usize]| -> usize {
        node_depth(nodes, path)
    };

    while i < lines.len() {
        let line = lines[i];
        if line.trim().is_empty() {
            if !bare_buf.is_empty() {
                flush_bare(&mut nodes, &mut bare_buf, &mut last_list_path);
            }
            if !raw_buf.is_empty() {
                // 与旧 parser 一致：空行只在「下一个非空行开启新的顶层结构」
                // 时结束 raw 区；否则它是 raw 内容里的空行。
                let mut j = i + 1;
                while j < lines.len() && lines[j].trim().is_empty() {
                    j += 1;
                }
                let next = lines.get(j).copied().unwrap_or("");
                let next_trim = next.trim();
                let starts_structure = structural_re().is_match(next_trim) || fence_re().is_match(next);
                // 顶层 raw 区在空行后按下一条顶层行收口：标题/表格/围栏各自
                // 成块，不能因为下一行是普通段落就把标题吞进 bare 块后面。
                // （围栏体与数学体的空行已在各自分支内消费，不会走到这里。）
                if !next.is_empty()
                    && depth_of(next) == 0
                    && !property_re().is_match(next_trim)
                {
                    let _ = starts_structure;
                    flush_raw(&mut nodes, &mut raw_buf);
                } else {
                    raw_buf.push(line.to_string());
                }
            }
            i += 1;
            continue;
        }
        let trimmed = line.trim();
        let depth = depth_of(line);

        // 多行 HTML 元素：`<img src="..."` 下一行才是 `style=... />`。
        // 这类续行属于同一个 raw 块，不能提前 flush 成裸文本块。
        if !raw_buf.is_empty()
            && raw_buf
                .last()
                .map(|last| last.trim_start().starts_with('<') && !last.contains('>'))
                .unwrap_or(false)
        {
            raw_buf.push(line.to_string());
            i += 1;
            continue;
        }

        if let Some(caps) = fence_re().captures(line) {
            // Logseq 导出的行内围栏：`- ```bash` 已经是列表块文本，真正的
            // 闭合行 `      ``` ` 是缩进软行，不能当顶层围栏重新开区——否则
            // 它会把下一条 `- ...` 兄弟块吞进围栏体（旧 parser 的块数差异）。
            let closing = caps.get(3).map(|m| m.as_str().trim().is_empty()).unwrap_or(false);
            if closing {
                if let Some(path) = last_list_path.as_ref() {
                    let last_depth = last_node_depth(&nodes, path);
                    if depth >= last_depth {
                        if let Some(node) = node_at_mut(&mut nodes, path) {
                            node.text.push('\n');
                            node.text.push_str(&strip_indent(line, last_depth + 1));
                        }
                        i += 1;
                        continue;
                    }
                }
            }
            // 代码围栏：作为原始块/已有块的软行，围栏内部不解析结构。
            if let Some(path) = last_list_path.as_ref() {
                let last_depth = last_node_depth(&nodes, path);
                if depth >= last_depth + 1 {
                    if let Some(node) = node_at_mut(&mut nodes, path) {
                        node.text.push('\n');
                        node.text.push_str(&strip_indent(line, last_depth + 1));
                    }
                    i += 1;
                    let run = caps.get(2).unwrap().as_str();
                    while i < lines.len() {
                        let body = lines[i];
                        let closing = fence_re()
                            .captures(body)
                            .map(|c| {
                                let c_run = c.get(2).unwrap().as_str();
                                c_run.starts_with(run.chars().next().unwrap())
                                    && c_run.len() >= run.len()
                                    && c.get(3).unwrap().as_str().trim().is_empty()
                            })
                            .unwrap_or(false);
                        if let Some(node) = node_at_mut(&mut nodes, path) {
                            node.text.push('\n');
                            node.text.push_str(&strip_indent(body, last_depth + 1));
                        }
                        i += 1;
                        if closing {
                            break;
                        }
                    }
                    continue;
                }
            }
            raw_buf.push(line.to_string());
            i += 1;
            let run = caps.get(2).unwrap().as_str();
            while i < lines.len() {
                let body = lines[i];
                raw_buf.push(body.to_string());
                i += 1;
                if let Some(c) = fence_re().captures(body) {
                    let c_run = c.get(2).unwrap().as_str();
                    if c_run.starts_with(run.chars().next().unwrap())
                        && c_run.len() >= run.len()
                        && c.get(3).unwrap().as_str().trim().is_empty()
                    {
                        break;
                    }
                }
            }
            continue;
        }

        if math_fence_re().is_match(line) {
            // `- $$` 开启的数学块：缩进的闭合 `$$` 属于最后一个列表块，
            // 不能再当顶层 raw 块——否则一个数学块会被拆成 `$$` + `\t$$`
            // 两条记录，闭合符之后的兄弟列表块还会被 raw 分支吞掉。
            if let Some(path) = last_list_path.as_ref() {
                let last_depth = last_node_depth(&nodes, path);
                if depth >= last_depth + 1 {
                    // 该列表块里已经有未闭合的 `$$`（例如 `- $$` + 正文）时，
                    // 这一行是闭合符，只追加、不吞后面的兄弟块。
                    let already_open = node_at_mut(&mut nodes, path)
                        .map(|node| {
                            node.text.lines().filter(|line| line.trim() == "$$").count() % 2 == 1
                        })
                        .unwrap_or(false);
                    if let Some(node) = node_at_mut(&mut nodes, path) {
                        node.text.push('\n');
                        node.text.push_str(&strip_indent(line, last_depth + 1));
                    }
                    i += 1;
                    if already_open {
                        continue;
                    }
                    while i < lines.len() {
                        let body = lines[i];
                        if let Some(node) = node_at_mut(&mut nodes, path) {
                            node.text.push('\n');
                            node.text.push_str(&strip_indent(body, last_depth + 1));
                        }
                        i += 1;
                        if math_fence_re().is_match(body) {
                            break;
                        }
                    }
                    continue;
                }
            }
            raw_buf.push(line.to_string());
            i += 1;
            while i < lines.len() {
                let body = lines[i];
                raw_buf.push(body.to_string());
                i += 1;
                if math_fence_re().is_match(body) {
                    break;
                }
            }
            continue;
        }

        if let Some(caps) = list_re().captures(line) {
            flush_raw(&mut nodes, &mut raw_buf);
            flush_bare(&mut nodes, &mut bare_buf, &mut last_list_path);
            let content = caps.get(2).map(|m| m.as_str()).unwrap_or("");
            let (marker, text) = parse_marker(content);
            let text = strip_task_prefix(&text);
            let mut node = Node::new(text, marker);
            node.depth = depth;
            let parent_path = if depth > 0 && !stack.is_empty() {
                let idx = (depth - 1).min(stack.len() - 1);
                Some(stack[..=idx].to_vec())
            } else {
                None
            };
            let path = push_child(&mut nodes, parent_path.as_deref(), node);
            stack.truncate(depth.min(stack.len()));
            stack.push(path[path.len() - 1]);
            last_list_path = Some(path);
            i += 1;
            continue;
        }

        if let Some(caps) = property_re().captures(trimmed) {
            let key = caps.get(1).unwrap().as_str().to_string();
            let value = caps.get(2).unwrap().as_str().to_string();
            if let Some(path) = last_list_path.as_ref() {
                let d = last_node_depth(&nodes, path);
                if depth >= d + 1 {
                    if let Some(node) = node_at_mut(&mut nodes, path) {
                        node.props.insert(key, value);
                    }
                    i += 1;
                    continue;
                }
            }
            if depth == 0 && nodes.is_empty() && page_props.is_empty() {
                page_props.insert(key, value);
                i += 1;
                continue;
            }
            raw_buf.push(line.to_string());
            i += 1;
            continue;
        }

        if let Some(path) = last_list_path.as_ref() {
            let d = last_node_depth(&nodes, path);
            if depth >= d + 1 {
                if let Some(node) = node_at_mut(&mut nodes, path) {
                    node.text.push('\n');
                    node.text.push_str(&strip_indent(line, d + 1));
                }
                i += 1;
                continue;
            }
        }

        if structural_re().is_match(trimmed) || depth > 0 {
            flush_bare(&mut nodes, &mut bare_buf, &mut last_list_path);
            raw_buf.push(line.to_string());
            i += 1;
            continue;
        }

        bare_buf.push(trimmed.to_string());
        i += 1;
    }
    flush_raw(&mut nodes, &mut raw_buf);
    flush_bare(&mut nodes, &mut bare_buf, &mut last_list_path);
    (nodes, page_props)
}

fn extract_canvas(path: &str, content: &str) -> FileFacts {
    let page = normalize_link_target(path);
    let doc: Value = serde_json::from_str(content).unwrap_or(Value::Null);
    let mut blocks = Vec::new();
    let nodes = doc.get("nodes").and_then(Value::as_array).cloned().unwrap_or_default();
    for (ord, raw) in nodes.iter().enumerate() {
        let kind = raw.get("type").and_then(Value::as_str).unwrap_or("");
        let text = match kind {
            "text" => raw.get("text").and_then(Value::as_str).unwrap_or("").to_string(),
            "file" => raw.get("file").and_then(Value::as_str).unwrap_or("").to_string(),
            "link" => raw.get("url").and_then(Value::as_str).unwrap_or("").to_string(),
            "group" => raw.get("label").and_then(Value::as_str).unwrap_or("").to_string(),
            _ => kind.to_string(),
        };
        let links = if kind == "file" {
            let normalized = normalize_raw_target(&text);
            if normalized.is_empty() {
                Vec::new()
            } else {
                vec![normalized]
            }
        } else {
            collect_links(&text, &BTreeMap::new())
        };
        let tags = collect_tags(&text);
        let refs = collect_refs(&text, "");
        blocks.push(BlockFact {
            bkey: bkey_of(path, ord, ""),
            id: String::new(),
            ord,
            depth: 0,
            parent_key: String::new(),
            parent_id: String::new(),
            text,
            marker: None,
            page: page.clone(),
            tags,
            links,
            refs,
            props: BTreeMap::new(),
            block_props: BTreeMap::new(),
            is_card: false,
            answer: String::new(),
        });
    }
    let tags = blocks
        .iter()
        .flat_map(|block| block.tags.clone())
        .collect::<BTreeSet<_>>()
        .into_iter()
        .collect();
    FileFacts {
        path: path.to_string(),
        page,
        page_props: BTreeMap::new(),
        blocks,
        tags,
    }
}

pub fn extract_file(path: &str, content: &str) -> FileFacts {
    if path.to_ascii_lowercase().ends_with(".canvas") {
        return extract_canvas(path, content);
    }
    let (nodes, page_props) = parse_markdown_nodes(content);
    let defs = parse_reference_defs(content);
    let page = normalize_link_target(path);
    let mut facts = Vec::new();
    let mut tag_set = BTreeSet::new();
    let mut ord = 0usize;
    for node in &nodes {
        walk_node(node, 0, "", "", path, &page, &defs, &mut facts, &mut tag_set, &mut ord);
    }
    // 旧内核只在第一个块是 props-only 时把 pageProps 归给页面。
    let page_props = if nodes
        .first()
        .map(|node| !node.frontmatter && node.text.is_empty() && !node.props.is_empty())
        .unwrap_or(false)
    {
        page_props
    } else {
        BTreeMap::new()
    };
    FileFacts {
        path: path.to_string(),
        page,
        page_props,
        blocks: facts,
        tags: tag_set.into_iter().collect(),
    }
}

/// FNV-1a over UTF-16 code units，与 JS `hashText(text)` 逐位一致。
pub fn hash_text(text: &str) -> u32 {
    let mut hash: u32 = 0x811c_9dc5;
    for unit in text.encode_utf16() {
        let code = unit as u32;
        hash ^= code & 0xffff;
        hash = hash.wrapping_mul(0x0100_0193);
    }
    hash
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reference_links_resolve_from_definitions() {
        let facts = extract_file("page.md", "- see [x][r]\r\n\r\n[r]: other-note.md\r\n");
        let block = facts
            .blocks
            .iter()
            .find(|b| b.text.contains("see"))
            .expect("block");
        assert_eq!(block.links, vec!["other-note".to_string()]);
    }

    #[test]
    fn list_math_fence_stays_in_one_block() {
        let (nodes, _) = parse_markdown_nodes("- $$\n\ta/b\n\t$$\n- next\n");
        assert_eq!(nodes.len(), 2, "{:#?}", nodes);
        let math = &nodes[0];
        assert!(math.text.contains("a/b"), "math body missing: {:?}", math.text);
        assert_eq!(
            math.text.matches("$$").count(),
            2,
            "math fences: {:?}",
            math.text
        );
        assert_eq!(nodes[1].text, "next");
    }

    #[test]
    fn top_level_fence_does_not_swallow_following_blocks() {
        let (nodes, _) =
            parse_markdown_nodes("```python\nprint(1)\n```\n\n背景：\n\n问题：\n\n要求：\n");
        assert_eq!(nodes.len(), 4, "{:#?}", nodes);
        assert!(nodes[0].text.starts_with("```python"));
        assert_eq!(nodes[1].text, "背景：");
        assert_eq!(nodes[2].text, "问题：");
        assert_eq!(nodes[3].text, "要求：");
    }
}
