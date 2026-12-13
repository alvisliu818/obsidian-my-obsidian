//! Headless port of Tine's native `owner::seen::last_changed` walk.
//!
//! Input : argv[1] = graph root, argv[2] = graph-relative page path,
//!         stdin = current working text.
//! Output: JSON [{ block_path: [..], changed: {kind, time?} }].
//!
//! The structural parse/alignment and attribution are copied from
//! src-tauri/src/owner/seen.rs (Tine fork), so the answer matches the native
//! bullet-history popover instead of a line-number approximation.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::io::Read;
use std::path::{Component, Path, PathBuf};

use git2::{ErrorCode, Oid, Repository};
use serde::Serialize;
use tine_core::doc::{DocBlock, Document};
use tine_core::model::Format;
use tine_core::sync_diff::{diff_blocks, diff_blocks_trimmed, DiffRow, PersistedIds};

type BlockPath = Vec<usize>;

#[derive(Clone, Debug, Serialize)]
#[serde(tag = "kind", content = "time", rename_all = "snake_case")]
enum Changed {
    Committed(i64),
    Uncommitted,
    HistoryLimit,
    Unknown,
}

#[derive(Serialize)]
struct BlockChanged {
    block_path: BlockPath,
    changed: Changed,
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if args.len() < 3 {
        eprintln!("usage: tine-seen <root> <relative-page>  (current text on stdin)");
        std::process::exit(2);
    }
    let root = PathBuf::from(&args[1]);
    let path = args[2].replace('\\', "/");
    let mut current = String::new();
    if std::io::stdin().read_to_string(&mut current).is_err() {
        std::process::exit(2);
    }
    match read_page_dates(&root, &path, &current) {
        Ok(rows) => println!("{}", serde_json::to_string(&rows).unwrap_or_else(|_| "[]".into())),
        Err(reason) => {
            if std::env::var_os("TINE_SEEN_DEBUG").is_some() {
                eprintln!("tine-seen: {reason}");
            }
            println!("[]");
        }
    }
}

fn read_page_dates(root: &Path, path: &str, current: &str) -> Result<Vec<BlockChanged>, String> {
    relative(path)?;
    let (repo, prefix) = open(root)?;
    let tip = head(&repo)?;
    let (doc, dates, at_head) = match derive_page_dates(
        &repo,
        &prefix.join(path),
        Format::from_path(Path::new(path)) == Format::Org,
        tip,
        current,
    ) {
        Ok(value) => {
            if std::env::var_os("TINE_SEEN_DEBUG").is_some() {
                eprintln!(
                    "tine-seen: tip={:?} doc={} at_head={} dates={}",
                    tip,
                    value.0.is_some(),
                    value.2,
                    value.1.len()
                );
            }
            value
        }
        Err(reason) if reason == NOT_UTF8 => {
            if std::env::var_os("TINE_SEEN_DEBUG").is_some() {
                eprintln!("tine-seen: not utf8");
            }
            return Ok(Vec::new());
        }
        Err(reason) => return Err(reason),
    };
    let Some(head_doc) = doc else {
        return Ok(Vec::new());
    };
    if at_head {
        let mut result = Vec::new();
        each(&head_doc.roots, &[], &mut |p| {
            result.push(BlockChanged {
                changed: dates.get(&p).cloned().unwrap_or(Changed::Unknown),
                block_path: p,
            });
        });
        return Ok(result);
    }
    // Working text differs from HEAD (or only in file formatting): map current
    // blocks through the same structural aligner. Changed blocks are
    // uncommitted; unchanged blocks inherit the HEAD block's last commit.
    let org = Format::from_path(Path::new(path)) == Format::Org;
    let mut working_doc = parse(current, org);
    normalize(&mut working_doc.roots, org);
    let mut ids = PersistedIds::new();
    let working = align(&head_doc.roots, &working_doc.roots, &mut ids);
    let mut result = Vec::new();
    each(&working_doc.roots, &[], &mut |p| {
        let changed = if working.changed.contains(&p) {
            Changed::Uncommitted
        } else {
            working
                .back(&p)
                .and_then(|old| dates.get(&old))
                .cloned()
                .unwrap_or(Changed::Unknown)
        };
        result.push(BlockChanged {
            block_path: p,
            changed,
        });
    });
    Ok(result)
}

fn relative(path: &str) -> Result<(), String> {
    if path.is_empty()
        || path.contains('\\')
        || !Path::new(path)
            .components()
            .all(|p| matches!(p, Component::Normal(_)))
    {
        return Err("a graph-relative page path is required".into());
    }
    Ok(())
}

fn open(root: &Path) -> Result<(Repository, PathBuf), String> {
    let repo = Repository::discover(root).map_err(|e| {
        if e.code() == ErrorCode::NotFound {
            "The graph is not in a git repository.".to_string()
        } else {
            e.to_string()
        }
    })?;
    let workdir = repo
        .workdir()
        .ok_or_else(|| "bare repository has no work tree".to_string())?
        .canonicalize()
        .map_err(|e| e.to_string())?;
    let root = root.canonicalize().map_err(|e| e.to_string())?;
    // A `.git` file that points at a separate gitdir makes libgit2 report the
    // gitdir's parent as workdir (e.g. .../Runtime instead of the vault). The
    // repository tree is still rooted at the graph, so use an empty prefix.
    if root.join(".git").exists() {
        return Ok((repo, PathBuf::new()));
    }
    let prefix = match root.strip_prefix(&workdir) {
        Ok(prefix) => prefix.to_path_buf(),
        Err(_) => {
            // Windows may report the work tree with a different drive-letter or
            // 8.3 spelling than canonicalize; compare components case-folded.
            let work_components: Vec<_> = workdir.components().collect();
            let root_components: Vec<_> = root.components().collect();
            if root_components.len() >= work_components.len()
                && work_components
                    .iter()
                    .zip(&root_components)
                    .all(|(a, b)| a.as_os_str().eq_ignore_ascii_case(b.as_os_str()))
            {
                root_components[work_components.len()..]
                    .iter()
                    .collect::<PathBuf>()
            } else {
                return Err(format!(
                    "graph is not inside the repository work tree: root={root:?} workdir={workdir:?}"
                ));
            }
        }
    };
    Ok((repo, prefix))
}

fn head(repo: &Repository) -> Result<Option<Oid>, String> {
    match repo.head() {
        Ok(r) => Ok(r.target()),
        Err(e) if matches!(e.code(), ErrorCode::UnbornBranch | ErrorCode::NotFound) => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

fn blob_id(repo: &Repository, commit: Oid, path: &Path) -> Result<Option<Oid>, String> {
    let tree = repo
        .find_commit(commit)
        .and_then(|c| c.tree())
        .map_err(|e| e.to_string())?;
    match tree.get_path(path) {
        Ok(e) if e.kind() == Some(git2::ObjectType::Blob) => Ok(Some(e.id())),
        Ok(_) => Err("page is not a regular git blob".into()),
        Err(e) if e.code() == ErrorCode::NotFound => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

fn parse(text: &str, org: bool) -> Document {
    if org {
        tine_core::org::parse_org(text)
    } else {
        tine_core::doc::parse(text)
    }
}

fn normalize(blocks: &mut [DocBlock], org: bool) {
    for block in blocks {
        let collapsed = block.raw().to_ascii_lowercase().contains("collapsed");
        let spaces = block.raw().lines().any(|line| line.trim_end() != line);
        if collapsed || spaces {
            let raw = if collapsed {
                tine_core::block_regions::parse(block.raw(), org)
                    .apply(
                        block.raw(),
                        org,
                        tine_core::block_regions::Edit::Property {
                            key: "collapsed".into(),
                            value: None,
                            exact: false,
                        },
                    )
                    .unwrap_or_else(|_| block.raw().to_owned())
            } else {
                block.raw().to_owned()
            };
            block.set_raw(
                raw.lines()
                    .map(str::trim_end)
                    .collect::<Vec<_>>()
                    .join("\n"),
            );
        }
        normalize(&mut block.children, org);
    }
}

#[derive(Default)]
struct Alignment {
    head: usize,
    tail: usize,
    old_len: usize,
    new_len: usize,
    pairs: HashMap<BlockPath, BlockPath>,
    back: HashMap<BlockPath, BlockPath>,
    changed: HashSet<BlockPath>,
    removed: HashSet<BlockPath>,
}

impl Alignment {
    fn carry(&self, p: &[usize], forward: bool) -> Option<BlockPath> {
        let (from_len, to_len, window) = if forward {
            (self.old_len, self.new_len, &self.pairs)
        } else {
            (self.new_len, self.old_len, &self.back)
        };
        let root = p[0];
        if root < self.head {
            Some(p.to_vec())
        } else if root >= from_len - self.tail {
            let mut q = p.to_vec();
            q[0] = root + to_len - from_len;
            Some(q)
        } else {
            window.get(p).cloned()
        }
    }
    fn fwd(&self, old: &[usize]) -> Option<BlockPath> {
        self.carry(old, true)
    }
    fn back(&self, new: &[usize]) -> Option<BlockPath> {
        self.carry(new, false)
    }
}

fn each(blocks: &[DocBlock], parent: &[usize], f: &mut impl FnMut(BlockPath)) {
    for (i, block) in blocks.iter().enumerate() {
        let mut path = parent.to_vec();
        path.push(i);
        f(path.clone());
        each(&block.children, &path, f);
    }
}

fn equal(old: &DocBlock, a: BlockPath, b: BlockPath, out: &mut Alignment) {
    for (i, child) in old.children.iter().enumerate() {
        let mut ca = a.clone();
        ca.push(i);
        let mut cb = b.clone();
        cb.push(i);
        equal(child, ca, cb, out);
    }
    out.pairs.insert(a, b);
}

fn align(old: &[DocBlock], new: &[DocBlock], ids: &mut PersistedIds) -> Alignment {
    fn walk(
        rows: &[DiffRow],
        old: &[DocBlock],
        new: &[DocBlock],
        op: &[usize],
        np: &[usize],
        offset: usize,
        out: &mut Alignment,
    ) {
        let (mut oi, mut ni) = (0, 0);
        for row in rows {
            let mut a = op.to_vec();
            a.push(offset + oi);
            let mut b = np.to_vec();
            b.push(offset + ni);
            match (&row.theirs, &row.mine) {
                (Some(_), Some(_)) => {
                    if old[oi].raw() != new[ni].raw() {
                        out.changed.insert(b.clone());
                    }
                    if row.children.is_empty() && old[oi] == new[ni] {
                        equal(&old[oi], a, b, out);
                    } else {
                        out.pairs.insert(a.clone(), b.clone());
                        walk(&row.children, &old[oi].children, &new[ni].children, &a, &b, 0, out);
                    }
                    oi += 1;
                    ni += 1;
                }
                (Some(_), None) => {
                    out.removed.insert(a.clone());
                    each(&old[oi].children, &a, &mut |p| {
                        out.removed.insert(p);
                    });
                    oi += 1;
                }
                (None, Some(_)) => {
                    out.changed.insert(b.clone());
                    each(&new[ni].children, &b, &mut |p| {
                        out.changed.insert(p);
                    });
                    ni += 1;
                }
                _ => {}
            }
        }
    }
    let head = old.iter().zip(new).take_while(|(a, b)| a == b).count();
    let room = old.len().min(new.len()) - head;
    let tail = old
        .iter()
        .rev()
        .zip(new.iter().rev())
        .take(room)
        .take_while(|(a, b)| a == b)
        .count();
    let (head, tail, rows) = match diff_blocks_trimmed(new, old, head, tail, ids) {
        Some(trimmed) => (trimmed.head, trimmed.tail, trimmed.rows),
        None => (0, 0, diff_blocks(new, old)),
    };
    let mut out = Alignment {
        head,
        tail,
        old_len: old.len(),
        new_len: new.len(),
        ..Alignment::default()
    };
    let (old_mid, new_mid) = (&old[head..old.len() - tail], &new[head..new.len() - tail]);
    walk(&rows, old_mid, new_mid, &[], &[], head, &mut out);
    out.back = out.pairs.iter().map(|(a, b)| (b.clone(), a.clone())).collect();
    out
}

fn block_at<'a>(blocks: &'a [DocBlock], path: &[usize]) -> &'a DocBlock {
    let block = &blocks[path[0]];
    if path.len() == 1 {
        block
    } else {
        block_at(&block.children, &path[1..])
    }
}

fn may_contain(text: &str, body: &str) -> bool {
    body.lines()
        .filter(|line| !line.is_empty())
        .all(|line| text.contains(line))
}

struct History<'r> {
    repo: &'r Repository,
    org: bool,
    blobs: Vec<Option<Oid>>,
    texts: Vec<Option<String>>,
    docs: Vec<Option<Document>>,
    steps: Vec<Option<Alignment>>,
    ids: PersistedIds,
}

impl<'r> History<'r> {
    fn new(repo: &'r Repository, org: bool, blobs: Vec<Option<Oid>>) -> Self {
        let n = blobs.len();
        Self {
            repo,
            org,
            blobs,
            texts: (0..n).map(|_| None).collect(),
            docs: (0..n).map(|_| None).collect(),
            steps: (0..n).map(|_| None).collect(),
            ids: PersistedIds::new(),
        }
    }
    fn last(&self) -> usize {
        self.blobs.len() - 1
    }
    fn snapshot_text(&mut self, i: usize) -> Result<&str, String> {
        if self.texts[i].is_none() {
            let text = match self.blobs[i] {
                None => String::new(),
                Some(oid) => {
                    let blob = self.repo.find_blob(oid).map_err(|e| e.to_string())?;
                    // Historical snapshots may predate UTF-8 normalization
                    // (old binary/UTF-16 saves). Native returns no dates for the
                    // whole page; lossy decoding still lets every valid block
                    // keep its attribution.
                    String::from_utf8_lossy(blob.content()).into_owned()
                }
            };
            self.texts[i] = Some(text);
        }
        Ok(self.texts[i].as_deref().unwrap())
    }
    fn snapshot_doc(&mut self, i: usize) -> Result<&Document, String> {
        if self.docs[i].is_none() {
            let org = self.org;
            let mut doc = parse(self.snapshot_text(i)?, org);
            normalize(&mut doc.roots, org);
            self.docs[i] = Some(doc);
        }
        Ok(self.docs[i].as_ref().unwrap())
    }
    fn snapshot_step(&mut self, i: usize) -> Result<&Alignment, String> {
        if self.steps[i].is_none() {
            self.snapshot_doc(i - 1)?;
            self.snapshot_doc(i)?;
            let (old, new) = (self.docs[i - 1].as_ref(), self.docs[i].as_ref());
            self.steps[i] = Some(align(
                &old.unwrap().roots,
                &new.unwrap().roots,
                &mut self.ids,
            ));
        }
        Ok(self.steps[i].as_ref().unwrap())
    }
    fn last_changed_steps(
        &mut self,
        paths: Vec<BlockPath>,
        retain_steps: bool,
    ) -> Result<HashMap<BlockPath, usize>, String> {
        let mut pending: Vec<_> = paths.into_iter().map(|p| (p.clone(), p)).collect();
        let mut changed = HashMap::new();
        for i in (1..=self.last()).rev() {
            if pending.is_empty() {
                break;
            }
            if pending.len() == 1 {
                let body = block_at(&self.snapshot_doc(i)?.roots, &pending[0].1)
                    .raw()
                    .to_owned();
                if !may_contain(self.snapshot_text(i - 1)?, &body) {
                    changed.insert(pending.pop().unwrap().0, i);
                    break;
                }
            }
            let step = self.snapshot_step(i)?;
            pending = pending
                .into_iter()
                .filter_map(|(origin, path)| {
                    if step.changed.contains(&path) {
                        changed.insert(origin, i);
                        None
                    } else {
                        Some((origin, step.back(&path).expect("an unchanged block is paired")))
                    }
                })
                .collect();
            if !retain_steps {
                self.docs[i] = None;
                self.texts[i] = None;
                self.steps[i] = None;
            }
        }
        Ok(changed)
    }
}

const WALK_LIMIT: usize = 500;
const NOT_UTF8: &str = "A version of this page in the git history is not UTF-8 text.";

struct Link {
    after: Option<Oid>,
    before: Option<Oid>,
    time: i64,
}

struct Walk {
    links: Vec<Link>,
    tip_blob: Option<Oid>,
    root: bool,
}

impl Walk {
    fn new(
        repo: &Repository,
        tip: Option<Oid>,
        tip_blob: Option<Oid>,
        path: &Path,
    ) -> Result<Self, String> {
        let mut walk = Walk {
            links: Vec::new(),
            tip_blob,
            root: false,
        };
        let (mut cursor, mut after) = (tip, tip_blob);
        loop {
            let Some(oid) = cursor else {
                walk.root = true;
                break;
            };
            if walk.links.len() == WALK_LIMIT {
                break;
            }
            let commit = repo.find_commit(oid).map_err(|e| e.to_string())?;
            let parent = if commit.parent_count() == 0 {
                None
            } else {
                Some(commit.parent_id(0).map_err(|e| e.to_string())?)
            };
            let before = parent
                .map(|o| blob_id(repo, o, path))
                .transpose()?
                .flatten();
            walk.links.push(Link {
                after,
                before,
                time: commit.time().seconds(),
            });
            after = before;
            cursor = parent;
        }
        Ok(walk)
    }
    fn blob_at(&self, k: usize) -> Option<Oid> {
        match self.links.get(k) {
            Some(link) => link.after,
            None => self.links.last().map_or(self.tip_blob, |l| l.before),
        }
    }
}

fn derive_page_dates(
    repo: &Repository,
    path: &Path,
    org: bool,
    tip: Option<Oid>,
    current: &str,
) -> Result<(Option<Document>, HashMap<BlockPath, Changed>, bool), String> {
    let tip_blob = tip
        .map(|oid| blob_id(repo, oid, path))
        .transpose()?
        .flatten();
    if std::env::var_os("TINE_SEEN_DEBUG").is_some() {
        eprintln!("tine-seen: derive path={path:?} tip={tip:?} blob={tip_blob:?}");
    }
    if tip_blob.is_none() {
        return Ok((None, HashMap::new(), current.is_empty()));
    }
    let walk = Walk::new(repo, tip, tip_blob, path)?;
    let touching: Vec<_> = walk
        .links
        .iter()
        .filter(|l| l.before != l.after)
        .rev()
        .collect();
    let mut blobs = vec![walk.blob_at(walk.links.len())];
    let mut times = vec![0];
    for link in touching {
        blobs.push(link.after);
        times.push(link.time);
    }
    let mut history = History::new(repo, org, blobs);
    let last = history.last();
    let doc = history.snapshot_doc(last)?.clone();
    let at_head = history.snapshot_text(last)? == current;
    let mut paths = Vec::new();
    each(&doc.roots, &[], &mut |p| paths.push(p));
    let changed = history.last_changed_steps(paths.clone(), false)?;
    let mut dates = HashMap::new();
    for p in paths {
        let date = changed
            .get(&p)
            .map(|i| Changed::Committed(times[*i]))
            .unwrap_or(if walk.root {
                Changed::Unknown
            } else {
                Changed::HistoryLimit
            });
        dates.insert(p, date);
    }
    Ok((Some(doc), dates, at_head))
}
