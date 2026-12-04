import { describe, expect, it } from 'vitest';
import {
	actionToTaskTitle,
	buildMeetingNote,
	extractActions,
	parseTranscript,
} from '../src/meetingNotes';

describe('会议记录文本层', () => {
	it('解析带时间戳与说话人的行', () => {
		const lines = parseTranscript(
			['[00:12:34] 张三: 我们先过一下进度', '00:15 李四：好的', '王五 00:20: 补充一句', '一句没有前缀的话'].join('\n'),
		);
		expect(lines).toHaveLength(4);
		expect(lines[0]).toEqual({ at: '00:12:34', speaker: '张三', text: '我们先过一下进度' });
		expect(lines[1]).toEqual({ at: '00:15', speaker: '李四', text: '好的' });
		expect(lines[2]).toEqual({ at: '00:20', speaker: '王五', text: '补充一句' });
		expect(lines[3]).toEqual({ at: '', speaker: '', text: '一句没有前缀的话' });
	});

	it('空行与纯空白行被丢掉', () => {
		expect(parseTranscript('a\n\n   \nb')).toHaveLength(2);
	});

	it('「待办：」「结论：」这类段落标签不被当成说话人', () => {
		const lines = parseTranscript('待办：把模板写进 README\n结论：先发测试库');
		expect(lines[0]).toEqual({ at: '', speaker: '', text: '待办：把模板写进 README' });
		expect(lines[1]).toEqual({ at: '', speaker: '', text: '结论：先发测试库' });
	});

	it('抽行动项：复选框、TODO/待办前缀、@开头', () => {
		const text = [
			'- [ ] 写周报 @张三 截止 2026-12-10',
			'TODO: 补一版测试',
			'待办：和设计对一下',
			'@李四 把会议纪要发群里',
			'普通的一句话不算',
			'## 行动项',
		].join('\n');
		const actions = extractActions(text);
		expect(actions.map((a) => a.text)).toEqual([
			'写周报',
			'补一版测试',
			'和设计对一下',
			'把会议纪要发群里',
		]);
		expect(actions[0].owner).toBe('张三');
		expect(actions[0].due).toBe('2026-12-10');
		expect(actions[1].owner).toBe('');
	});

	it('已有完成状态的复选框仍算行动项，但不会重复成两条', () => {
		const actions = extractActions('- [x] 已经做了\n- [ ] 还没做');
		expect(actions).toHaveLength(2);
		expect(actions[1].text).toBe('还没做');
	});

	it('行动项写进任务的标题带负责人', () => {
		expect(actionToTaskTitle({ text: '写周报', owner: '张三', due: '' })).toBe('写周报（张三）');
		expect(actionToTaskTitle({ text: '写周报', owner: '', due: '' })).toBe('写周报');
	});

	it('buildMeetingNote 输出 frontmatter、纪要、行动项表', () => {
		const note = buildMeetingNote({
			title: '周会',
			date: '2026-12-04',
			source: '[[录音/周会.m4a]]',
			lines: [
				{ at: '00:01', speaker: '张三', text: '开始' },
				{ at: '00:02', speaker: '李四', text: '收到' },
			],
			actions: [{ text: '写周报', owner: '张三', due: '2026-12-10' }],
		});
		expect(note.startsWith('---\ntype: meeting\ndate: 2026-12-04')).toBe(true);
		expect(note).toContain('participants: [张三, 李四]');
		expect(note).toContain('- **00:01 张三**：开始');
		expect(note).toContain('| 写周报 | 张三 | 2026-12-10 |');
	});

	it('没有转写内容时给出可执行提示', () => {
		const note = buildMeetingNote({ title: '空会', date: '2026-12-04', lines: [], actions: [] });
		expect(note).toContain('还没有转写内容');
		expect(note).toContain('没有识别到行动项');
	});
});
