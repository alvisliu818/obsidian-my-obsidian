import { describe, expect, it } from "vitest";
import {
	cycleTaskStatus,
	dueState,
	parseTaskLine,
	parseTasks,
	setDueDate,
	setPriority,
	setTaskStatus,
	sortTasks,
	toggleTaskLine,
} from "../src/taskUtils";

describe("task parser", () => {
	it("parses Tasks metadata, tags and headings", () => {
		const content = `# Project

- [ ] 写报告 📅 2026-12-20 ⏫ #work
  - [/] 收集资料 📅 2026-12-18
- [x] 已完成 ✅ 2026-12-10
`;
		const tasks = parseTasks(content, "Project.md");
		expect(tasks).toHaveLength(3);
		const first = tasks[0];
		expect(first?.description).toBe("写报告");
		expect(first?.due).toBe("2026-12-20");
		expect(first?.priority).toBe("high");
		expect(first?.tags).toEqual(["work"]);
		expect(first?.heading).toBe("Project");
		expect(tasks[1]?.status).toBe("in-progress");
		expect(tasks[2]?.completed).toBe(true);
		expect(tasks[2]?.done).toBe("2026-12-10");
	});

	it("skips tasks inside fenced code and frontmatter", () => {
		const content = `---
tags: [x]
---
\`\`\`md
- [ ] 代码里的任务
\`\`\`
- [ ] 真正的任务
`;
		const tasks = parseTasks(content, "A.md");
		expect(tasks).toHaveLength(1);
		expect(tasks[0]?.description).toBe("真正的任务");
	});

	it("parses dependency, recurrence and id", () => {
		const task = parseTaskLine(
			"- [ ] 发布 🔁 every week 📅 2026-12-20 🆔 abc123 ⛔ abc122,abc121",
			3,
			"Deploy.md",
		);
		expect(task?.recurrence).toBe("every week");
		expect(task?.taskId).toBe("abc123");
		expect(task?.dependsOn).toEqual(["abc122", "abc121"]);
	});
});

describe("task editing", () => {
	it("toggles completion and writes done date", () => {
		const line = "- [ ] 写报告 📅 2026-12-20";
		const done = toggleTaskLine(line, "2026-12-13");
		expect(done).toBe("- [x] 写报告 📅 2026-12-20 ✅ 2026-12-13");
		expect(toggleTaskLine(done, "2026-12-13")).toBe("- [ ] 写报告 📅 2026-12-20");
	});

	it("sets status, due date and priority without touching other metadata", () => {
		const line = "- [ ] 写报告 📅 2026-12-20 #work";
		expect(setTaskStatus(line, "/")).toBe("- [/] 写报告 📅 2026-12-20 #work");
		expect(setDueDate(line, "2026-12-24")).toBe("- [ ] 写报告 📅 2026-12-24 #work");
		expect(setDueDate(line, null)).toBe("- [ ] 写报告  #work");
		expect(setPriority(line, "highest")).toBe("- [ ] 写报告 📅 2026-12-20 🔺 #work");
	});

	it("cycles status", () => {
		const line = "- [ ] A";
		expect(cycleTaskStatus(line)).toBe("- [/] A");
		expect(cycleTaskStatus("- [/] A")).toBe("- [x] A");
		expect(cycleTaskStatus("- [x] A")).toBe("- [-] A");
		expect(cycleTaskStatus("- [-] A")).toBe("- [ ] A");
	});
});

describe("task sorting and due state", () => {
	const today = new Date(2026, 11, 13);

	it("classifies due states", () => {
		const tasks = parseTasks(
			"- [ ] 逾期 📅 2026-12-12\n- [ ] 今天 📅 2026-12-13\n- [ ] 即将 📅 2026-12-15\n- [ ] 以后 📅 2027-01-01\n- [ ] 无日期\n",
			"Tasks.md",
		);
		expect(dueState(tasks[0]!, today)).toBe("overdue");
		expect(dueState(tasks[1]!, today)).toBe("today");
		expect(dueState(tasks[2]!, today)).toBe("upcoming");
		expect(dueState(tasks[3]!, today)).toBe("later");
		expect(dueState(tasks[4]!, today)).toBe("none");
	});

	it("sorts overdue first and completed last", () => {
		const tasks = parseTasks(
			"- [ ] 以后 📅 2027-01-01\n- [ ] 逾期 📅 2026-12-12\n- [x] 完成 📅 2026-12-01\n",
			"Tasks.md",
		);
		expect(sortTasks(tasks, today).map((task) => task.description)).toEqual(["逾期", "以后", "完成"]);
	});
});
