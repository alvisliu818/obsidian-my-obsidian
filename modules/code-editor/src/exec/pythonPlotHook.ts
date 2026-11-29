/**
 * Markdown 代码块里的 matplotlib 图形输出。
 *
 * 子进程是 headless 的：后端只能是 Agg，`plt.show()` 在 Agg 上只发
 * "FigureCanvasAgg is non-interactive" 警告，图根本不会出现在本面板里。
 * 这里在用户代码前插一小段引导：强制 Agg、把 `pyplot.show` 换成“把当前所有
 * figure 存成 PNG data URI 哨兵写到 stdout 并关闭”，退出时再兜底收一次
 * （用户忘了 show 也能看到图）。面板侧由 runOutput.ts 解析哨兵渲染 <img>。
 *
 * 为什么走 stdout 哨兵而不是写图片文件再回传路径：代码块每次都是临时进程、
 * 临时目录，图片生命周期跟输出面板绑定最自然；data URI 不依赖工作目录，
 * 分块输出也能靠正则拼回来。
 */

/** 用户代码里出现这些痕迹才注入，避免每次运行都白付 matplotlib 的 import 开销。 */
export function needsPlotHook(code: string): boolean {
  return /matplotlib|pyplot|plt\s*\./i.test(code);
}

export const PLOT_HOOK_PY = String.raw`
# --- Obsidian 代码块 matplotlib 图形采集（自动注入，用户代码无需改动）---
try:
    import sys as _lgp_sys
    import io as _lgp_io
    import base64 as _lgp_base64
    import atexit as _lgp_atexit
    import matplotlib as _lgp_mpl
    _lgp_mpl.use('Agg', force=True)
    import matplotlib.pyplot as _lgp_plt

    def _lgp_emit_figures(*_args, **_kwargs):
        try:
            _nums = list(_lgp_plt.get_fignums())
        except Exception:
            return
        for _num in _nums:
            try:
                _fig = _lgp_plt.figure(_num)
                _buf = _lgp_io.BytesIO()
                _fig.savefig(_buf, format='png', bbox_inches='tight')
                _lgp_sys.stdout.write(
                    '<<<LGP_IMAGE:data:image/png;base64,'
                    + _lgp_base64.b64encode(_buf.getvalue()).decode('ascii')
                    + '>>>\n'
                )
                _lgp_sys.stdout.flush()
                _lgp_plt.close(_fig)
            except Exception:
                pass

    _lgp_plt.show = _lgp_emit_figures
    _lgp_atexit.register(_lgp_emit_figures)
except Exception:
    # 没装 matplotlib / 环境损坏：静默跳过，让用户代码按原样报错或运行。
    pass
# --- 注入结束 ---
`;
