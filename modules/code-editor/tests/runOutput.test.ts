/** 代码块富文本输出：matplotlib PNG 哨兵的解析与注入判定。 */
import { describe, expect, it } from 'vitest';
import { parseRunOutput, stripRunImages } from '../src/exec/runOutput';
import { needsPlotHook } from '../src/exec/pythonPlotHook';

const marker = (b64: string) => `<<<LGP_IMAGE:data:image/png;base64,${b64}>>>`;

describe('parseRunOutput', () => {
  it('纯文本原样返回一段', () => {
    expect(parseRunOutput('hello\nworld\n')).toEqual([{ kind: 'text', text: 'hello\nworld\n' }]);
  });

  it('图片哨兵前后文本各自保留', () => {
    const raw = `before\n${marker('AAAA')}\nafter\n`;
    expect(parseRunOutput(raw)).toEqual([
      { kind: 'text', text: 'before\n' },
      { kind: 'image', src: 'data:image/png;base64,AAAA' },
      { kind: 'text', text: '\nafter\n' },
    ]);
  });

  it('多张图 + 紧贴文本都能解析', () => {
    const raw = `${marker('AAA+BB/CC==')}${marker('DDDD')}tail`;
    const parts = parseRunOutput(raw);
    expect(parts.filter((p) => p.kind === 'image')).toHaveLength(2);
    expect(parts[0]).toEqual({ kind: 'image', src: 'data:image/png;base64,AAA+BB/CC==' });
    expect(parts[parts.length - 1]).toEqual({ kind: 'text', text: 'tail' });
  });

  it('不完整哨兵不会被误判成图片', () => {
    expect(parseRunOutput('<<<LGP_IMAGE:data:image/png;base64,AAA')[0].kind).toBe('text');
  });
});

describe('stripRunImages', () => {
  it('复制纯文本时丢掉图片哨兵，保留前后换行', () => {
    expect(stripRunImages(`a\n${marker('AAAA')}\nb\n`)).toBe('a\n\nb\n');
  });
});

describe('needsPlotHook', () => {
  it('matplotlib / pyplot / plt. 才注入', () => {
    expect(needsPlotHook('import matplotlib.pyplot as plt\nplt.show()')).toBe(true);
    expect(needsPlotHook('from matplotlib import pyplot\npyplot.show()')).toBe(true);
    expect(needsPlotHook('print(1+1)')).toBe(false);
  });
});
