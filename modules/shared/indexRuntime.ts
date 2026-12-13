/**
 * 索引运行状态（2026-12-13）。
 *
 * 惰性索引的队列在内核客户端（md-editor）里跑，运行情况面板在 diagnostics
 * 模块里渲染；两边只共享这份纯数据快照，不互相 import 实现模块。
 */

export interface IndexRuntimeSnapshot {
  /** 当前平台 / 配置是否支持索引（桌面 + sqliteIndexEnabled） */
  supported: boolean;
  /** 设置里的 SQLite 索引总开关 */
  enabled: boolean;
  /** 惰性索引开关 */
  lazy: boolean;
  /** 内核是否在线 */
  kernelRunning: boolean;
  /** 内核协议/版本号；未知为 0 */
  kernelVersion: number;
  /** 内核 files 表行数 */
  indexedFiles: number;
  /** 内核 blocks 表行数 */
  indexedBlocks: number;
  /** 库里 Markdown 文件总数（用于对比已索引比例） */
  vaultMarkdown: number;
  /** 惰性队列里还没处理的文件数 */
  queuePending: number;
  /** 本轮队列已处理 / 总入队数 */
  queueProcessed: number;
  queueTotal: number;
  /** 是否有批次正在写内核 */
  active: boolean;
  /** 队列是否被用户暂停 */
  paused: boolean;
  /** 当前批次标签（路径摘要 / 「全部 Markdown」） */
  currentLabel: string;
  /** 最近一次队列或手动索引完成时间（Date.now） */
  lastFinishedAt: number | null;
  /** 最近一次错误摘要 */
  lastError?: string;
}

export interface IndexJobResult {
  /** 实际写入/更新的文件数 */
  files: number;
  /** 内核跳过的文件数（超大 / 已最新） */
  skipped: number;
  /** 本次任务用时（ms） */
  ms: number;
  /** 加入惰性队列的文件数（手动索引为 0） */
  queued: number;
}

export function emptyIndexSnapshot(): IndexRuntimeSnapshot {
  return {
    supported: false,
    enabled: false,
    lazy: false,
    kernelRunning: false,
    kernelVersion: 0,
    indexedFiles: 0,
    indexedBlocks: 0,
    vaultMarkdown: 0,
    queuePending: 0,
    queueProcessed: 0,
    queueTotal: 0,
    active: false,
    paused: false,
    currentLabel: '',
    lastFinishedAt: null,
  };
}
