import type { NestedPath } from "./types";
import { isPlainObject } from "./value";

/** Reads the value at an absolute path. Missing keys resolve to undefined. */
export function getAtPath(root: unknown, path: NestedPath): unknown {
	let current = root;
	for (const segment of path) {
		if (Array.isArray(current) && typeof segment === "number") current = current[segment];
		else if (isPlainObject(current) && typeof segment === "string") current = current[segment];
		else return undefined;
	}
	return current;
}

/** Returns a copy of root with the value at path replaced. */
export function setAtPath(root: unknown, path: NestedPath, next: unknown): unknown {
	if (path.length === 0) return next;
	const [head, ...rest] = path;
	if (Array.isArray(root) && typeof head === "number") {
		const copy = root.slice();
		copy[head] = setAtPath(root[head], rest, next);
		return copy;
	}
	if (isPlainObject(root) && typeof head === "string") {
		return { ...root, [head]: setAtPath(root[head], rest, next) };
	}
	throw new Error(`路径 ${JSON.stringify(path)} 的父级不是对象或数组`);
}

/** Returns a copy of root without the value at path. Array items are spliced, not left as holes. */
export function deleteAtPath(root: unknown, path: NestedPath): unknown {
	if (path.length === 0) throw new Error("不能删除属性根节点");
	const parentPath = path.slice(0, -1);
	const parent = getAtPath(root, parentPath);
	const leaf = path[path.length - 1];
	if (Array.isArray(parent) && typeof leaf === "number") {
		const copy = parent.slice();
		if (leaf < 0 || leaf >= copy.length) return root;
		copy.splice(leaf, 1);
		return setAtPath(root, parentPath, copy);
	}
	if (isPlainObject(parent) && typeof leaf === "string") {
		if (!Object.hasOwn(parent, leaf)) return root;
		const copy = { ...parent };
		delete copy[leaf];
		return setAtPath(root, parentPath, copy);
	}
	return root;
}

/** Adds or replaces one key of an object at path. */
export function addObjectChild(root: unknown, path: NestedPath, key: string, value: unknown): unknown {
	const target = getAtPath(root, path);
	if (!isPlainObject(target)) throw new Error("当前节点不是对象");
	if (!key.trim()) throw new Error("属性名不能为空");
	return setAtPath(root, path, { ...target, [key.trim()]: value });
}

/** Appends one item to an array at path. */
export function addArrayItem(root: unknown, path: NestedPath, value: unknown): unknown {
	const target = getAtPath(root, path);
	if (!Array.isArray(target)) throw new Error("当前节点不是数组");
	return setAtPath(root, path, [...target, value]);
}

/** Moves one array item by delta (-1 up, +1 down). */
export function moveArrayItem(root: unknown, path: NestedPath, index: number, delta: number): unknown {
	const target = getAtPath(root, path);
	if (!Array.isArray(target)) throw new Error("当前节点不是数组");
	const next = index + delta;
	if (index < 0 || index >= target.length || next < 0 || next >= target.length) return root;
	const copy = target.slice();
	const [item] = copy.splice(index, 1);
	copy.splice(next, 0, item);
	return setAtPath(root, path, copy);
}
