#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
split_out.py —— 按正则把一个目录里的文件/文件夹“拆”到另一个目录。

特点：
  * 保持相对目录结构：目标端目录与源端一致
  * 支持文件名正则 (-r) 和目录名正则 (-R)
  * 默认复制；加 --move 改为移动
  * 目标端不为命中项创建无关空目录；复制/移动后自动清理空目录
  * 移动后可清理源端变空的目录（--keep-empty-dirs 可关闭）
  * --dry-run 只预览，不改动任何文件

用法示例（PowerShell）：
  # 复制所有视频，保持目录结构，先预览
  python split_out.py -s "E:\\课程" -d "D:\\视频" -r "\\.(mp4|mkv|mov)$" --dry-run -t

  # 实际移动视频
  python split_out.py -s "E:\\课程" -d "D:\\视频" -r "\\.(mp4|mkv|mov)$" --move -t

  # 把名字叫“视频”的整个目录搬走
  python split_out.py -s "E:\\课程" -d "D:\\视频" -R "^视频$" --move

正则默认使用 re.search；加 -f 使用 re.fullmatch，加 -i 忽略大小写。
"""
from __future__ import annotations

import argparse
import os
import re
import shutil
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Callable, Iterator, Optional


# ----------------------------- 数据结构 -----------------------------
@dataclass(frozen=True)
class Match:
    """一个命中的文件或目录。"""

    path: Path
    is_dir: bool


Matcher = Callable[[str], bool]


# ----------------------------- 参数 -----------------------------
def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(
        prog="split_out.py",
        description="按正则把源目录中的文件/文件夹拆分到目标目录（保持目录结构、不产生空文件夹）",
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog=(
            "示例:\n"
            "  python split_out.py -s \"E:\\\\课程\" -d \"D:\\\\视频\" -r \"\\\\.(mp4|mkv)$\" --dry-run -t\n"
            "  python split_out.py -s \"E:\\\\课程\" -d \"D:\\\\视频\" -r \"\\\\.(mp4|mkv)$\" --move -t\n"
            "  python split_out.py -s \"E:\\\\课程\" -d \"D:\\\\视频\" -R \"^视频$\" --move\n"
        ),
    )
    p.add_argument("-s", "--src", required=True, help="源根目录")
    p.add_argument("-d", "--dst", required=True, help="目标根目录（不存在会自动创建）")
    p.add_argument(
        "-r",
        "--regex",
        default=None,
        help='文件名匹配正则（re.search 语义），例如 "\\\\.(mp4|mkv)$"',
    )
    p.add_argument(
        "-R",
        "--dir-regex",
        default=None,
        help="目录名匹配正则；命中则整个目录（含内容）被拆走，不再向下递归",
    )
    p.add_argument(
        "-m",
        "--move",
        action="store_true",
        help="移动而不是复制（默认复制）",
    )
    p.add_argument(
        "-n",
        "--dry-run",
        action="store_true",
        help="只预览，不改动任何文件",
    )
    p.add_argument(
        "-f",
        "--full-match",
        action="store_true",
        help="使用 re.fullmatch 而非 re.search",
    )
    p.add_argument(
        "-i",
        "--ignore-case",
        action="store_true",
        help="正则忽略大小写",
    )
    p.add_argument(
        "-o",
        "--overwrite",
        action="store_true",
        help="目标已存在时覆盖",
    )
    p.add_argument(
        "-k",
        "--keep-empty-dirs",
        action="store_true",
        help="移动后不清理源目录中变空的文件夹（目标端仍会清理空目录）",
    )
    p.add_argument(
        "-t",
        "--tree",
        action="store_true",
        help="结束后打印目标目录结构；dry-run 时打印命中项",
    )
    p.add_argument(
        "-v",
        "--verbose",
        action="store_true",
        help="输出更多信息",
    )
    return p


# ----------------------------- 工具 -----------------------------
def compile_matcher(pattern: str, full_match: bool, ignore_case: bool) -> Matcher:
    """把正则字符串编译成匹配函数。"""
    flags = re.IGNORECASE if ignore_case else 0
    try:
        rx = re.compile(pattern, flags)
    except re.error as exc:
        raise SystemExit(f"[ERR] 无效正则 {pattern!r}: {exc}") from exc
    if full_match:
        return lambda s: rx.fullmatch(s) is not None
    return lambda s: rx.search(s) is not None


def iter_matches(
    src: Path,
    file_match: Optional[Matcher],
    dir_match: Optional[Matcher],
) -> Iterator[Match]:
    """
    遍历 src，产出命中的文件/目录。

    - 目录名被 dir_match 命中 -> 产出该目录，且不再深入；
    - 文件名被 file_match 命中 -> 产出该文件。
    """
    def on_walk_error(exc: OSError) -> None:
        print(f"[WARN] 无法读取目录: {exc}", file=sys.stderr)

    for root, dirs, files in os.walk(src, topdown=True, onerror=on_walk_error):
        root_p = Path(root)

        # 先排序，再过滤要递归的目录；命中整目录的直接产出，不再向下走。
        kept_dirs: list[str] = []
        for name in sorted(dirs, key=str.lower):
            if dir_match and dir_match(name):
                yield Match(root_p / name, True)
            else:
                kept_dirs.append(name)
        dirs[:] = kept_dirs

        if file_match:
            for name in sorted(files, key=str.lower):
                if file_match(name):
                    yield Match(root_p / name, False)


def is_relative_to(path: Path, parent: Path) -> bool:
    """判断 path 是否位于 parent 之下（含 path == parent 的情况）。"""
    try:
        path.relative_to(parent)
        return True
    except ValueError:
        return False


def remove_path(path: Path) -> None:
    """删除文件或目录（供 --overwrite 使用）。"""
    if path.is_dir() and not path.is_symlink():
        shutil.rmtree(path)
    else:
        path.unlink()


def prune_empty_dirs(root: Path) -> list[Path]:
    """自底向上删除 root 下的空目录（不删除 root 本身）。"""
    removed: list[Path] = []
    for dirpath, _dirnames, _filenames in os.walk(root, topdown=False):
        p = Path(dirpath)
        if p == root or p.is_symlink():
            continue
        try:
            if not any(p.iterdir()):
                p.rmdir()
                removed.append(p)
        except OSError:
            pass
    return removed


def prune_empty_branch(start: Path, stop: Path) -> list[Path]:
    """
    从 start 开始向上删除连续的空目录，直到 stop（不含 stop）。

    用于处理复制空目录、跳过/失败后留下的空父目录等情况；不会删除目标根目录。
    """
    removed: list[Path] = []
    p = start
    while p != stop:
        if p.is_symlink() or not p.is_dir():
            break
        try:
            if any(p.iterdir()):
                break
            p.rmdir()
            removed.append(p)
        except OSError:
            break
        if p == p.parent:
            break
        p = p.parent
    return removed


def print_tree(root: Path) -> None:
    """以树形打印目录结构。"""
    def walk(p: Path, prefix: str) -> None:
        try:
            entries = sorted(p.iterdir(), key=lambda x: (x.is_file(), x.name.lower()))
        except OSError:
            return
        for i, entry in enumerate(entries):
            last = i == len(entries) - 1
            print(f"{prefix}{'└── ' if last else '├── '}{entry.name}{'/' if entry.is_dir() else ''}")
            if entry.is_dir():
                walk(entry, prefix + ("    " if last else "│   "))

    print(f"{root}{os.sep}")
    walk(root, "")


def print_dry_run(matches: list[Match], src: Path) -> None:
    """dry-run 时打印命中项，不伪装成真实的目标树。"""
    print("\n命中项：")
    for m in matches:
        rel = m.path.relative_to(src)
        print(f"  {rel}{os.sep if m.is_dir else ''}")


# ----------------------------- 主流程 -----------------------------
def main(argv: Optional[list[str]] = None) -> int:
    args = build_parser().parse_args(argv)

    src = Path(args.src).expanduser().resolve()
    dst = Path(args.dst).expanduser().resolve()

    # ---- 校验 ----
    if not src.is_dir():
        sys.exit(f"[ERR] 源目录不存在或不是目录: {src}")
    if not args.regex and not args.dir_regex:
        sys.exit("[ERR] 至少需要提供 -r（文件名正则）或 -R（目录名正则）之一")

    # 目标与源不能相同，也不能互相包含，避免把输出写回源目录或覆盖源文件。
    if src == dst or is_relative_to(dst, src) or is_relative_to(src, dst):
        sys.exit("[ERR] 目标目录不能等于源目录，也不能与源目录互相包含")

    file_match = (
        compile_matcher(args.regex, args.full_match, args.ignore_case)
        if args.regex
        else None
    )
    dir_match = (
        compile_matcher(args.dir_regex, args.full_match, args.ignore_case)
        if args.dir_regex
        else None
    )

    if args.verbose:
        print(f"源目录: {src}")
        print(f"目标目录: {dst}")
        print(f"模式: {'MOVE' if args.move else 'COPY'}{'（预览）' if args.dry_run else ''}")

    matches = list(iter_matches(src, file_match, dir_match))
    if not matches:
        print("[INFO] 没有命中任何文件或文件夹。")
        return 0

    if not args.dry_run:
        dst.mkdir(parents=True, exist_ok=True)

    action = "MOVE" if args.move else "COPY"
    stats = {"done": 0, "skip": 0, "fail": 0}

    # ---- 逐个处理命中的条目 ----
    for m in matches:
        rel = m.path.relative_to(src)
        target = dst / rel
        label = f"{rel}{os.sep if m.is_dir else ''}"

        if args.dry_run:
            print(f"[DRY-{action}] {label}")
            stats["done"] += 1
            continue

        try:
            target.parent.mkdir(parents=True, exist_ok=True)

            if target.exists() or target.is_symlink():
                if not args.overwrite:
                    print(f"[SKIP] 目标已存在: {label}")
                    stats["skip"] += 1
                    prune_empty_branch(target.parent, dst)
                    continue
                remove_path(target)

            if m.is_dir:
                if args.move:
                    shutil.move(str(m.path), str(target))
                else:
                    # symlinks=True：不跟随符号链接，避免把链接目标的内容复制进来。
                    shutil.copytree(m.path, target, symlinks=True)

                # 复制/移动过来的目录内部也可能带空文件夹，逐个清掉；
                # 如果整个目录最终为空，再把它和刚创建的空父目录一起删掉。
                prune_empty_dirs(target)
                prune_empty_branch(target, dst)
            else:
                if args.move:
                    shutil.move(str(m.path), str(target))
                else:
                    shutil.copy2(m.path, target)

                # 文件写入成功后父目录非空；若复制失败/被跳过才可能留下空父目录。
                prune_empty_branch(target.parent, dst)

            print(f"[{action}] {label}")
            stats["done"] += 1

        except Exception as exc:  # noqa: BLE001
            print(f"[FAIL] {label}: {exc}")
            stats["fail"] += 1
            # 失败后清理本次可能创建的空目录；不删除可能已经写入一半的文件。
            try:
                if target.exists() and not target.is_symlink() and target.is_dir():
                    # 目录复制失败时，目标可能是半成品；保留给用户检查，
                    # 这里只清掉其中完全空的目录。
                    prune_empty_dirs(target)
                prune_empty_branch(target.parent, dst)
            except OSError:
                pass

    # ---- 移动后清理源端空目录 ----
    if args.move and not args.dry_run and not args.keep_empty_dirs:
        removed = prune_empty_dirs(src)
        if removed:
            print(f"\n[清理] 源目录中删除空文件夹 {len(removed)} 个：")
            for p in removed:
                print(f"  - {p.relative_to(src)}")

    # ---- 汇总 ----
    print()
    if args.dry_run:
        print(f"[预览] 命中 {stats['done']} 项，未做任何改动（去掉 --dry-run 即执行）")
    else:
        print(f"完成：{action} {stats['done']} 项，跳过 {stats['skip']} 项，失败 {stats['fail']} 项")
        print(f"目标目录：{dst}")

    if args.tree:
        if args.dry_run:
            print_dry_run(matches, src)
        elif dst.exists():
            print("\n目标目录结构：")
            print_tree(dst)

    return 0 if stats["fail"] == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
