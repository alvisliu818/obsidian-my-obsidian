/**
 * Three-way LAN sync engine.
 *
 * Safety boundaries (same spirit as EasySync's OneDrive planner):
 *  - local deletion propagates only when the remote side is unchanged;
 *  - remote deletion never deletes a local file automatically;
 *  - both sides changed -> conflict copy, never silent overwrite;
 *  - a missing baseline on either side is treated as a new file.
 *
 * The engine is transport agnostic; `LanRemoteFs` is implemented by the HTTP
 * client and by the test fakes.
 */

import {
  changedSince,
  conflictCopyPath,
  isAllowedByRules,
} from "./paths";
import type {
  LanBaselineEntry,
  LanConflictPolicy,
  LanFileMeta,
  LanPlanChoice,
  LanPlanItem,
  LanSyncReport,
  LanTask,
} from "./types";
import { emptyLanSyncReport, LAN_SYNC_DEFAULT_MAX_FILE_BYTES } from "./types";
import type { LanLocalFs } from "./local-fs";
import { detailLog, logSkipOnce } from "./detail-log";

const CONFLICT_MAX_INLINE = 64 * 1024 * 1024;

/**
 * Resolve the metadata-driven policies before touching files. A tie is a
 * "skip": neither side is clearly newer/larger, so silently picking one would
 * be another coin flip, not a decision.
 */
export function effectiveConflictPolicy(
  policy: LanConflictPolicy,
  local: LanFileMeta,
  remote: LanFileMeta,
): LanConflictPolicy {
  if (policy === "newer") {
    if (remote.mtimeMs > local.mtimeMs) return "keepRemote";
    if (local.mtimeMs > remote.mtimeMs) return "keepLocal";
    return "skip";
  }
  if (policy === "larger") {
    if (remote.size > local.size) return "keepRemote";
    if (local.size > remote.size) return "keepLocal";
    return "skip";
  }
  return policy;
}

function policyFromChoice(
  choice: LanPlanChoice | undefined,
  fallback: LanConflictPolicy,
): LanConflictPolicy {
  if (
    choice === "keepLocal"
    || choice === "keepRemote"
    || choice === "keepBoth"
    || choice === "skip"
    || choice === "newer"
    || choice === "larger"
  ) {
    return choice;
  }
  return fallback;
}

export interface LanRemoteFs {
  list(): Promise<Record<string, LanFileMeta>>;
  read(rel: string): Promise<{ dataBase64: string; size: number; mtimeMs: number }>;
  write(rel: string, dataBase64: string, mtimeMs: number): Promise<{ size: number; mtimeMs: number }>;
  remove(rel: string): Promise<void>;
}

export interface LanThreeWayOptions {
  task: LanTask;
  localRoot: string;
  localFs: LanLocalFs;
  remote: LanRemoteFs;
  baseline: Record<string, LanBaselineEntry>;
  preview?: boolean;
  skipPaths?: ReadonlySet<string>;
  /** When set, only these paths are considered (used by the plan modal). */
  onlyPaths?: ReadonlySet<string>;
  /** Overrides the task's own conflict policy for this run. */
  conflictPolicy?: LanConflictPolicy;
  /** Per-path overrides from the plan modal (conflicts / remote-deleted). */
  choices?: Readonly<Record<string, LanPlanChoice>>;
  signal?: AbortSignal;
  onProgress?: (message: string, completed: number, total: number) => void;
  onCommit?: (rel: string, entry: LanBaselineEntry | null) => void;
}

export interface LanThreeWayResult {
  report: LanSyncReport;
  /** Only meaningful for preview; execution commits entries as it goes. */
  baseline: Record<string, LanBaselineEntry>;
}

export async function runLanThreeWaySync(
  options: LanThreeWayOptions,
): Promise<LanThreeWayResult> {
  const {
    task,
    localRoot,
    localFs,
    remote,
    baseline,
    preview = false,
    skipPaths,
    onlyPaths,
    conflictPolicy,
    choices,
    signal,
    onProgress,
    onCommit,
  } = options;
  const taskId = task.id || task.name || "lan";
  const report = emptyLanSyncReport();
  const policy: LanConflictPolicy = conflictPolicy ?? task.conflictPolicy ?? "keepLocal";
  const cap =
    typeof task.maxFileBytes === "number" && task.maxFileBytes > 0
      ? task.maxFileBytes
      : LAN_SYNC_DEFAULT_MAX_FILE_BYTES;
  const pushable = task.direction !== "pull";
  const pullable = task.direction !== "push";
  const allowPath = (rel: string): boolean =>
    isAllowedByRules(rel, task.includeRules, task.excludeRules);

  // 同一路径只保留一条跳过记录：计划与执行阶段可能各跳过一次，重复堆在
  // 「跳过 25」里会让人以为有 25 个不同文件，其实只是同一批被数了两遍。
  const skipIndex = new Map<string, number>();
  const fail = (rel: string, message: string): void => {
    const reason = String(message || "跳过");
    const existing = skipIndex.get(rel);
    if (existing !== undefined) {
      report.skipped[existing] = `${rel}(${reason})`;
      const detail = report.skippedDetail[existing];
      if (detail) detail.reason = reason;
      return;
    }
    skipIndex.set(rel, report.skipped.length);
    report.skipped.push(`${rel}(${reason})`);
    report.skippedDetail.push({ rel, reason });
    logSkipOnce(taskId, rel, reason);
  };

  const plan = (
    rel: string,
    kind: LanPlanItem["kind"],
    local?: LanFileMeta,
    remoteMeta?: LanFileMeta,
    reason?: string,
  ): void => {
    report.plan.push({
      path: rel,
      kind,
      ...(local ? { size: local.size } : {}),
      ...(remoteMeta ? { remoteSize: remoteMeta.size } : {}),
      ...(reason ? { reason } : {}),
    });
    const data = {
      ...(local ? { local: local.size } : {}),
      ...(remoteMeta ? { remote: remoteMeta.size } : {}),
      ...(preview ? { preview: true } : {}),
    };
    // 每条计划留痕：详细日志里能直接看到「这个文件为什么不动」；skip 连续
    // 多轮重复出现，按 任务+路径+原因 30 分钟去重，每轮另有 summary 汇总。
    if (kind === "skip") {
      if (!skipIndex.has(rel)) fail(rel, reason || "跳过");
      else logSkipOnce(taskId, rel, reason || "跳过", "plan:skip", data);
    } else {
      detailLog(taskId, "info", `plan:${kind}`, reason || kind, { rel, data });
    }
  };

  const commit = (rel: string, entry: LanBaselineEntry | null): void => {
    if (preview) return;
    if (entry) baseline[rel] = entry;
    else delete baseline[rel];
    onCommit?.(rel, entry);
  };

  const checkAbort = (): boolean => {
    if (!signal?.aborted) return false;
    report.cancelled = true;
    return true;
  };

  onProgress?.("扫描本地与对端…", 0, 0);
  detailLog(taskId, "info", "scan:start", preview ? "预演扫描本端与对端" : "扫描本端与对端", {
    data: {
      localRoot,
      direction: task.direction,
      policy,
      ...(Object.keys(choices ?? {}).length > 0
        ? { choices: Object.keys(choices ?? {}).length }
        : {}),
    },
  });
  const [localAll, remoteAll] = await Promise.all([
    localFs.scan(localRoot, allowPath),
    remote.list(),
  ]);
  if (checkAbort()) return { report, baseline };
  detailLog(taskId, "info", "scan:done", `扫描完成：本端 ${Object.keys(localAll).length} 项 · 对端 ${Object.keys(remoteAll).length} 项`, {
    data: { local: Object.keys(localAll).length, remote: Object.keys(remoteAll).length },
  });

  const local: Record<string, LanFileMeta> = {};
  for (const [rel, meta] of Object.entries(localAll)) {
    if (allowPath(rel)) local[rel] = meta;
  }
  const remoteMap: Record<string, LanFileMeta> = {};
  for (const [rel, meta] of Object.entries(remoteAll)) {
    if (allowPath(rel)) remoteMap[rel] = meta;
  }

  const rels = Array.from(
    new Set([...Object.keys(local), ...Object.keys(remoteMap), ...Object.keys(baseline)]),
  ).sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));

  function rank(rel: string): number {
    const l = local[rel];
    const r = remoteMap[rel];
    const b = baseline[rel];
    if (!l && r) return b ? 2 : 0;
    if (l && !r) return b ? 2 : 1;
    if (l && r) {
      const localChanged = !b || changedSince(l, { size: b.size, mtimeMs: b.localMtime });
      const remoteChanged = !b || changedSince(r, { size: b.remoteSize, mtimeMs: b.remoteMtime });
      if (!localChanged && remoteChanged) return 0;
      if (localChanged && !remoteChanged) return 1;
    }
    return 3;
  }

  const reserved = new Set<string>();
  const existsCandidate = (candidate: string): boolean =>
    !!local[candidate] || !!remoteMap[candidate] || reserved.has(candidate) || !!baseline[candidate];

  const readRemote = async (rel: string): Promise<{ dataBase64: string; size: number; mtimeMs: number }> => {
    return remote.read(rel);
  };

  const doPush = async (rel: string, meta: LanFileMeta): Promise<void> => {
    if (meta.size > cap) {
      fail(rel, `超过上限 ${(cap / 1024 / 1024).toFixed(0)}MB`);
      plan(rel, "skip", meta, remoteMap[rel], "超过单文件上限");
      return;
    }
    detailLog(taskId, "info", "push:start", `上传 ${rel}`, { rel, data: { size: meta.size } });
    const localData = await localFs.read(localRoot, rel);
    const written = await remote.write(rel, localData.dataBase64, meta.mtimeMs);
    const stat = await localFs.stat(localRoot, rel);
    commit(rel, {
      size: stat?.size ?? meta.size,
      localMtime: stat?.mtimeMs ?? meta.mtimeMs,
      remoteSize: written.size > 0 ? written.size : meta.size,
      remoteMtime: written.mtimeMs > 0 ? written.mtimeMs : meta.mtimeMs,
    });
    report.pushed.push(rel);
    detailLog(taskId, "info", "push:done", `已上传 ${rel}`, {
      rel,
      data: { size: stat?.size ?? meta.size },
    });
  };

  const doPull = async (rel: string, remoteMeta: LanFileMeta): Promise<void> => {
    if (remoteMeta.size > cap) {
      fail(rel, `超过上限 ${(cap / 1024 / 1024).toFixed(0)}MB`);
      plan(rel, "skip", local[rel], remoteMeta, "超过单文件上限");
      return;
    }
    detailLog(taskId, "info", "pull:start", `下载 ${rel}`, { rel, data: { size: remoteMeta.size } });
    const remoteData = await readRemote(rel);
    if (remoteData.size !== remoteMeta.size) {
      throw new Error("对端文件在传输过程中发生变化");
    }
    await localFs.write(localRoot, rel, remoteData.dataBase64, remoteData.mtimeMs || remoteMeta.mtimeMs);
    const stat = await localFs.stat(localRoot, rel);
    if (!stat || (remoteMeta.size > 0 && stat.size !== remoteMeta.size)) {
      throw new Error(`写入后校验失败（期望 ${remoteMeta.size}，实际 ${stat?.size ?? "无"}）`);
    }
    commit(rel, {
      size: remoteMeta.size,
      localMtime: stat.mtimeMs,
      remoteSize: remoteMeta.size,
      remoteMtime: remoteMeta.mtimeMs,
    });
    report.pulled.push(rel);
    detailLog(taskId, "info", "pull:done", `已下载 ${rel}`, {
      rel,
      data: { size: remoteMeta.size },
    });
  };

  const resolveConflict = async (
    rel: string,
    localMeta: LanFileMeta,
    remoteMeta: LanFileMeta,
    policyUsed: LanConflictPolicy = policy,
  ): Promise<void> => {
    if (localMeta.size > CONFLICT_MAX_INLINE || remoteMeta.size > CONFLICT_MAX_INLINE) {
      throw new Error(`冲突文件超过 ${(CONFLICT_MAX_INLINE / 1024 / 1024).toFixed(0)}MB，需手动处理`);
    }
    const mode = effectiveConflictPolicy(policyUsed, localMeta, remoteMeta);
    if (mode === "skip") {
      detailLog(taskId, "warn", "conflict:skip", "冲突没有明确胜出方，已跳过", {
        rel,
        data: { local: localMeta.size, remote: remoteMeta.size, policy: policyUsed },
      });
      return;
    }

    detailLog(taskId, "warn", "conflict:resolve", `处理冲突（${policyUsed} → ${mode}）`, {
      rel,
      data: {
        local: localMeta.size,
        remote: remoteMeta.size,
        localMtime: localMeta.mtimeMs,
        remoteMtime: remoteMeta.mtimeMs,
        policy: policyUsed,
        mode,
      },
    });
    const remoteData = await readRemote(rel);

    // Keep both originals and write one labelled copy on each side. Nothing
    // is overwritten, so this is the safe choice when the user is unsure.
    if (mode === "keepBoth") {
      if (pullable) {
        const localCopy = conflictCopyPath(rel, remoteMeta.mtimeMs, existsCandidate, "对端");
        reserved.add(localCopy);
        await localFs.write(
          localRoot,
          localCopy,
          remoteData.dataBase64,
          remoteData.mtimeMs || remoteMeta.mtimeMs,
        );
        report.conflictCopies.push(`${rel} → ${localCopy}`);
      }
      if (pushable) {
        const localData = await localFs.read(localRoot, rel);
        const remoteCopy = conflictCopyPath(rel, localMeta.mtimeMs, existsCandidate, "本机");
        reserved.add(remoteCopy);
        await remote.write(remoteCopy, localData.dataBase64, localMeta.mtimeMs);
        report.conflictCopies.push(`${rel} → ${remoteCopy}`);
      }
      return;
    }

    if (mode === "keepRemote") {
      if (pullable) {
        const localData = await localFs.read(localRoot, rel);
        const copyRel = conflictCopyPath(rel, localMeta.mtimeMs, existsCandidate, "本机");
        reserved.add(copyRel);
        await localFs.write(localRoot, copyRel, localData.dataBase64, localMeta.mtimeMs);
        report.conflictCopies.push(`${rel} → ${copyRel}`);
        await doPull(rel, remoteMeta);
        return;
      }
      // Push-only cannot replace the local file with the remote one. Keep the
      // remote original and put the local version beside it instead.
      if (pushable) {
        const localData = await localFs.read(localRoot, rel);
        const copyRel = conflictCopyPath(rel, localMeta.mtimeMs, existsCandidate, "本机");
        reserved.add(copyRel);
        await remote.write(copyRel, localData.dataBase64, localMeta.mtimeMs);
        report.conflictCopies.push(`${rel} → ${copyRel}`);
      }
      return;
    }

    // keepLocal (default): keep the remote version as a copy, then let the
    // local version win the original path.
    if (pushable) {
      const copyRel = conflictCopyPath(rel, remoteMeta.mtimeMs, existsCandidate);
      reserved.add(copyRel);
      await remote.write(copyRel, remoteData.dataBase64, remoteData.mtimeMs || remoteMeta.mtimeMs);
      report.conflictCopies.push(`${rel} → ${copyRel}`);
      await doPush(rel, localMeta);
      return;
    }
    // Pull-only cannot push the local version. Preserve the remote version as
    // a local copy and leave the local original untouched.
    if (pullable) {
      const copyRel = conflictCopyPath(rel, remoteMeta.mtimeMs, existsCandidate);
      reserved.add(copyRel);
      await localFs.write(
        localRoot,
        copyRel,
        remoteData.dataBase64,
        remoteData.mtimeMs || remoteMeta.mtimeMs,
      );
      report.conflictCopies.push(`${rel} → ${copyRel}`);
    }
  };

  for (let index = 0; index < rels.length; index++) {
    const rel = rels[index]!;
    if (checkAbort()) break;
    if (index === 0 || index % 20 === 0 || index === rels.length - 1) {
      onProgress?.(`同步中 ${index + 1}/${rels.length}：${rel}`, index + 1, rels.length);
    }
    if (onlyPaths && !onlyPaths.has(rel)) continue;
    if (skipPaths?.has(rel)) {
      fail(rel, "用户跳过");
      plan(rel, "skip", local[rel], remoteMap[rel], "用户跳过");
      continue;
    }
    const choice = choices?.[rel];
    if (choice === "skip" && choices?.[rel] !== undefined) {
      // 计划里冲突条目的逐项「跳过」由冲突分支处理（保留 conflicts 计数）；
      // 其他类型这里按用户跳过处理。
      const b0 = baseline[rel];
      const l0 = local[rel];
      const r0 = remoteMap[rel];
      const conflictPair =
        !!l0 && !!r0 && !!b0
        && changedSince(l0, { size: b0.size, mtimeMs: b0.localMtime })
        && changedSince(r0, { size: b0.remoteSize, mtimeMs: b0.remoteMtime });
      if (!conflictPair) {
        fail(rel, "用户跳过");
        plan(rel, "skip", l0, r0, "用户跳过");
        continue;
      }
    }

    const l = local[rel];
    const r = remoteMap[rel];
    const b = baseline[rel];

    if (!l && !r) {
      commit(rel, null);
      continue;
    }

    if (l && !r) {
      if (!b) {
        if (!pushable) {
          plan(rel, "skip", l, undefined, "仅拉取模式，本机文件不上传");
          continue;
        }
        if (l.size > cap) {
          fail(rel, `超过上限 ${(cap / 1024 / 1024).toFixed(0)}MB`);
          plan(rel, "skip", l, undefined, "超过单文件上限");
          continue;
        }
        plan(rel, "push", l, undefined, "本机新增");
        if (preview) {
          report.pushed.push(rel);
        } else {
          try {
            await doPush(rel, l);
          } catch (error) {
            fail(rel, `推送失败: ${messageOf(error)}`);
          }
        }
        continue;
      }
      const localChanged = changedSince(l, { size: b.size, mtimeMs: b.localMtime });
      if (localChanged) {
        if (!pushable) {
          plan(rel, "skip", l, undefined, "仅拉取模式，不重建对端文件");
          continue;
        }
        if (l.size > cap) {
          fail(rel, `超过上限 ${(cap / 1024 / 1024).toFixed(0)}MB`);
          plan(rel, "skip", l, undefined, "超过单文件上限");
          continue;
        }
        plan(rel, "push", l, undefined, "对端已删除，本机已修改，重建对端");
        if (preview) {
          report.pushed.push(rel);
        } else {
          try {
            await doPush(rel, l);
          } catch (error) {
            fail(rel, `重建对端失败: ${messageOf(error)}`);
          }
        }
      } else if (choice === "deleteLocal") {
        plan(rel, "remoteDeleted", l, undefined, "对端已删除，用户选择删除本机");
        report.remoteDeleted.push(rel);
        if (preview) {
          report.deletedLocal.push(rel);
        } else {
          try {
            await localFs.remove(localRoot, rel);
            commit(rel, null);
            report.deletedLocal.push(rel);
            detailLog(taskId, "info", "delete:local", `已删除本机 ${rel}`, { rel });
          } catch (error) {
            fail(rel, `删除本机失败: ${messageOf(error)}`);
          }
        }
      } else {
        plan(rel, "remoteDeleted", l, undefined, "对端已删除，本机保留");
        report.remoteDeleted.push(rel);
      }
      continue;
    }

    if (!l && r) {
      if (!b) {
        if (!pullable) {
          plan(rel, "skip", undefined, r, "仅推送模式，对端文件不下载");
          continue;
        }
        if (r.size > cap) {
          fail(rel, `超过上限 ${(cap / 1024 / 1024).toFixed(0)}MB`);
          plan(rel, "skip", undefined, r, "超过单文件上限");
          continue;
        }
        plan(rel, "pull", undefined, r, "对端新增");
        if (preview) {
          report.pulled.push(rel);
        } else {
          try {
            await doPull(rel, r);
          } catch (error) {
            fail(rel, `拉取失败: ${messageOf(error)}`);
          }
        }
        continue;
      }
      const remoteChanged = changedSince(r, { size: b.remoteSize, mtimeMs: b.remoteMtime });
      if (remoteChanged) {
        // Local deletion conflicts with a remote edit. Do not delete the
        // remote copy; surface the conflict for a human decision.
        plan(rel, "conflict", undefined, r, "本机已删除，但对端已修改");
        report.conflicts.push(rel);
        continue;
      }
      if (!pushable) {
        plan(rel, "skip", undefined, r, "仅拉取模式不传播删除");
        continue;
      }
      plan(rel, "deleteRemote", undefined, r, "本机已删除");
      if (preview) {
        report.deletedRemote.push(rel);
      } else {
        try {
          await remote.remove(rel);
          commit(rel, null);
          report.deletedRemote.push(rel);
        } catch (error) {
          fail(rel, `删除对端失败: ${messageOf(error)}`);
        }
      }
      continue;
    }

    // Both sides exist.
    if (!b) {
      plan(rel, "conflict", l, r, "首次同步两侧都有，需保留副本");
      report.conflicts.push(rel);
      if (!preview) {
        try {
          await resolveConflict(rel, l!, r!, policyFromChoice(choice, policy));
        } catch (error) {
          fail(rel, `冲突处理失败: ${messageOf(error)}`);
        }
      }
      continue;
    }

    const localChanged = changedSince(l!, { size: b.size, mtimeMs: b.localMtime });
    const remoteChanged = changedSince(r!, { size: b.remoteSize, mtimeMs: b.remoteMtime });
    if (!localChanged && !remoteChanged) {
      continue;
    }
    if (localChanged && !remoteChanged) {
      if (!pushable) {
        plan(rel, "skip", l, r, "仅拉取模式，本机修改不上传");
        continue;
      }
      if (l!.size > cap) {
        fail(rel, `超过上限 ${(cap / 1024 / 1024).toFixed(0)}MB`);
        plan(rel, "skip", l, r, "超过单文件上限");
        continue;
      }
      plan(rel, "push", l, r, "本机已修改");
      if (preview) {
        report.pushed.push(rel);
      } else {
        try {
          await doPush(rel, l!);
        } catch (error) {
          fail(rel, `推送失败: ${messageOf(error)}`);
        }
      }
      continue;
    }
    if (!localChanged && remoteChanged) {
      if (!pullable) {
        plan(rel, "skip", l, r, "仅推送模式，对端修改不下载");
        continue;
      }
      if (r!.size > cap) {
        fail(rel, `超过上限 ${(cap / 1024 / 1024).toFixed(0)}MB`);
        plan(rel, "skip", l, r, "超过单文件上限");
        continue;
      }
      plan(rel, "pull", l, r, "对端已修改");
      if (preview) {
        report.pulled.push(rel);
      } else {
        try {
          await doPull(rel, r!);
        } catch (error) {
          fail(rel, `拉取失败: ${messageOf(error)}`);
        }
      }
      continue;
    }

    plan(rel, "conflict", l, r, "两侧都已修改");
    report.conflicts.push(rel);
    const policyUsed: LanConflictPolicy = policyFromChoice(choice, policy);
    if (!preview) {
      try {
        await resolveConflict(rel, l!, r!, policyUsed);
      } catch (error) {
        fail(rel, `冲突处理失败: ${messageOf(error)}`);
      }
    }
  }

  detailLog(
    taskId,
    report.skipped.length > 0 ? "warn" : "info",
    preview ? "scan:preview" : "run:done",
    preview
      ? `计划完成：${report.plan.length} 项`
      : `同步完成：上传 ${report.pushed.length} · 下载 ${report.pulled.length} · 删除对端 ${report.deletedRemote.length} · 删除本机 ${report.deletedLocal.length} · 冲突 ${report.conflicts.length} · 跳过 ${report.skipped.length}`,
    {
      data: {
        pushed: report.pushed.length,
        pulled: report.pulled.length,
        deletedRemote: report.deletedRemote.length,
        deletedLocal: report.deletedLocal.length,
        conflicts: report.conflicts.length,
        skipped: report.skipped.length,
        cancelled: report.cancelled === true,
      },
    },
  );
  return { report, baseline };
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
