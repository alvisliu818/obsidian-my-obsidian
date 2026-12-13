import { For, Show, createEffect, createMemo, createSignal, onMount, type JSX } from "solid-js";
import {
	formatScalarInput,
	formatValueSummary,
	parseLiteral,
	parseScalarInput,
	addArrayItem,
	addObjectChild,
	deleteAtPath,
	moveArrayItem,
	serializeNestedProperty,
	setAtPath,
	type NestedNode,
	type NestedPath,
} from "../nestedProperties";
import { pagePropertiesReadOnly } from "../pagePropertiesReadOnly";
import { FloatingPortal } from "./FloatingPortal";
import { flushPage, setPageProperty } from "../document";
import { decodeYamlKeyAlias } from "../yamlKeyAlias";
import { validateRawYaml, validateRawYamlWithHost } from "./yamlPropertyValidation";

/** The draft a page-property row hands to the nested editor. `value` is the
 *  parsed property value; the row keeps it outside its own DOM so a page save
 *  cannot close the editor mid-edit. */
export interface NestedEditorState {
	page: string;
	key: string;
	raw: string;
	value: unknown;
}

type Edit =
	| { type: "set"; path: NestedPath; value: unknown }
	| { type: "delete"; path: NestedPath }
	| { type: "add-object"; path: NestedPath; key: string; value: unknown }
	| { type: "add-array"; path: NestedPath; value: unknown }
	| { type: "move"; path: NestedPath; index: number; delta: number };

/** A tree editor for one complex frontmatter entry. It is deliberately a
 *  modal: a nested object can be taller than the page header, and the page
 *  row stays a single readable line. */
export function NestedPropertyModal(props: {
	state: NestedEditorState;
	onChange: (value: unknown) => void;
	onClose: () => void;
}): JSX.Element {
	let root!: HTMLDivElement;
	const [error, setError] = createSignal<string | null>(null);
	const [expanded, setExpanded] = createSignal<ReadonlySet<string>>(new Set());
	const key = () => decodeYamlKeyAlias(props.state.key) ?? props.state.key;
	const readOnly = () => pagePropertiesReadOnly();
	const dirty = createMemo(() => serializeNestedProperty(key(), props.state.value) !== props.state.raw.trimEnd());

	onMount(() => root.focus());

	const toggle = (path: NestedPath) => {
		const next = new Set(expanded());
		const id = pathKey(path);
		if (next.has(id)) next.delete(id);
		else next.add(id);
		setExpanded(next);
	};

	const apply = (edit: Edit): string | null => {
		try {
			props.onChange(applyEdit(props.state.value, edit));
			setError(null);
			return null;
		} catch (failure) {
			const message = String((failure as Error)?.message ?? failure);
			setError(message);
			return message;
		}
	};

	const save = async () => {
		if (readOnly()) return;
		if (!props.state.page) {
			setError("当前没有可写入的页面");
			return;
		}
		const serialized = serializeNestedProperty(key(), props.state.value);
		const invalid = validateRawYaml(props.state.key, serialized)
			?? await validateRawYamlWithHost(serialized);
		if (invalid) {
			setError(invalid);
			return;
		}
		setPageProperty(props.state.page, props.state.key, JSON.stringify({ yaml: serialized }));
		await flushPage(props.state.page).catch(() => undefined);
		props.onClose();
	};

	return (
		<FloatingPortal>
		<div class="modal-overlay nested-property-overlay" onClick={(event) => { event.stopPropagation(); props.onClose(); }}>
			<div
				ref={root}
				class="settings-modal nested-property-modal"
				role="dialog"
				aria-modal="true"
				aria-label={`页面属性 ${key()}`}
				tabIndex={-1}
				onClick={(event) => event.stopPropagation()}
				onKeyDown={(event) => {
					if (event.key === "Escape") props.onClose();
					if (event.key === "Tab") trapTab(event, root);
				}}
			>
				<div class="nested-property-head">
					<div>
						<h2>页面属性</h2>
						<div class="nested-property-subtitle">
							<code>{key()}</code>
							<span>Nested Properties 树形编辑</span>
						</div>
					</div>
					<button type="button" class="nested-property-close" onClick={props.onClose} aria-label="关闭">×</button>
				</div>
				<div class="nested-property-body">
					<Show when={readOnly()}>
						<p class="nested-property-readonly">页面属性只读已开启，这里只能查看。关闭只读后可逐项编辑。</p>
					</Show>
					<Show when={props.state.value && typeof props.state.value === "object" && Object.keys(props.state.value as object).length > 0}
						fallback={<p class="nested-property-empty">这个属性还是空的。</p>}>
						<For each={rootChildren(props.state.value)}>
							{(node) => <NestedRow node={node} depth={0} readOnly={readOnly()} expanded={expanded()} toggle={toggle} apply={apply} />}
						</For>
					</Show>
				</div>
				<div class="nested-property-foot">
					<Show when={error()}>{(message) => <span class="nested-property-error">{message()}</span>}</Show>
					<div class="nested-property-actions">
						<button type="button" onClick={props.onClose}>{readOnly() ? "关闭" : "取消"}</button>
						<Show when={!readOnly()}>
							<button type="button" class="mod-cta" disabled={!dirty()} onClick={() => void save()}>保存</button>
						</Show>
					</div>
				</div>
			</div>
		</div>
		</FloatingPortal>
	);
}

function NestedRow(props: {
	node: NestedNode;
	depth: number;
	readOnly: boolean;
	expanded: ReadonlySet<string>;
	toggle: (path: NestedPath) => void;
	apply: (edit: Edit) => string | null;
}): JSX.Element {
	const container = () => props.node.kind === "object" || props.node.kind === "array";
	const open = () => props.expanded.has(pathKey(props.node.path));
	const isArrayItem = () => typeof props.node.path.at(-1) === "number";
	const [adding, setAdding] = createSignal(false);
	return (
		<>
			<div class="nested-property-row" style={{ "padding-left": `${props.depth * 16}px` }}>
				<Show when={container()} fallback={<span class="nested-property-chevron-space" />}>
					<button
						type="button"
						class="nested-property-chevron"
						onClick={() => props.toggle(props.node.path)}
						aria-label={open() ? "收起" : "展开"}
					>{open() ? "▾" : "▸"}</button>
				</Show>
				<span class="nested-property-key">{props.node.key}</span>
				<span class="nested-property-colon">:</span>
				<Show when={!container() || !open()} fallback={<span class="nested-property-empty-value" />}>
					<Show when={container()} fallback={
						<LeafValue node={props.node} readOnly={props.readOnly} apply={props.apply} />
					}>
						<span class="nested-property-summary">{formatValueSummary(props.node.value)}</span>
					</Show>
				</Show>
				<Show when={!props.readOnly}>
					<span class="nested-property-row-actions">
						<Show when={container()}>
							<button type="button" title="添加子项" onClick={() => setAdding(!adding())}>＋</button>
						</Show>
						<Show when={isArrayItem()}>
							<button
								type="button"
								title="上移"
								onClick={() => props.apply({
									type: "move",
									path: props.node.path.slice(0, -1),
									index: Number(props.node.path.at(-1)),
									delta: -1,
								})}
							>↑</button>
							<button
								type="button"
								title="下移"
								onClick={() => props.apply({
									type: "move",
									path: props.node.path.slice(0, -1),
									index: Number(props.node.path.at(-1)),
									delta: 1,
								})}
							>↓</button>
						</Show>
						<Show when={props.node.path.length > 0}>
							<button type="button" title="删除" onClick={() => props.apply({ type: "delete", path: props.node.path })}>×</button>
						</Show>
					</span>
				</Show>
			</div>
			<Show when={container() && open()}>
				<For each={props.node.children}>
					{(child) => <NestedRow node={child} depth={props.depth + 1} readOnly={props.readOnly} expanded={props.expanded} toggle={props.toggle} apply={props.apply} />}
				</For>
				<Show when={adding()}>
					<AddRow node={props.node} depth={props.depth + 1} apply={props.apply} done={() => setAdding(false)} />
				</Show>
			</Show>
		</>
	);
}

function LeafValue(props: {
	node: NestedNode;
	readOnly: boolean;
	apply: (edit: Edit) => string | null;
}): JSX.Element {
	const [editing, setEditing] = createSignal(false);
	const [text, setText] = createSignal("");
	let input: HTMLInputElement | undefined;
	createEffect(() => {
		if (editing()) input?.focus();
	});
	const begin = () => {
		if (props.readOnly) return;
		setText(formatScalarInput(props.node.value));
		setEditing(true);
	};
	const commit = () => {
		if (!editing()) return;
		setEditing(false);
		props.apply({
			type: "set",
			path: props.node.path,
			value: parseScalarInput(text(), props.node.kind),
		});
	};
	const valueText = () => {
		const text = formatScalarInput(props.node.value);
		return text === "" ? '""' : text;
	};
	return (
		<Show when={editing()} fallback={
			<button
				type="button"
				class="nested-property-value"
				classList={{ "is-null": props.node.kind === "null", "is-readonly": props.readOnly }}
				onClick={begin}
				title={props.readOnly ? undefined : "点击编辑"}
			>{valueText()}</button>
		}>
			<input
				ref={input}
				class="nested-property-value-input"
				value={text()}
				onInput={(event) => setText(event.currentTarget.value)}
				onBlur={commit}
				onKeyDown={(event) => {
					event.stopPropagation();
					if (event.key === "Enter") commit();
					if (event.key === "Escape") setEditing(false);
				}}
			/>
		</Show>
	);
}

function AddRow(props: {
	node: NestedNode;
	depth: number;
	apply: (edit: Edit) => string | null;
	done: () => void;
}): JSX.Element {
	const array = props.node.kind === "array";
	const [key, setKey] = createSignal("");
	const [value, setValue] = createSignal("");
	const [error, setError] = createSignal<string | null>(null);
	let first!: HTMLInputElement;
	onMount(() => first.focus());
	const commit = () => {
		const error = array
			? props.apply({ type: "add-array", path: props.node.path, value: parseLiteral(value()) })
			: props.apply({ type: "add-object", path: props.node.path, key: key(), value: parseLiteral(value()) });
		if (error) setError(error);
		else props.done();
	};
	return (
		<div class="nested-property-add" style={{ "padding-left": `${props.depth * 16}px` }}>
			<Show when={!array}>
				<input
					ref={first}
					class="nested-property-add-key"
					placeholder="属性名"
					value={key()}
					onInput={(event) => setKey(event.currentTarget.value)}
					onKeyDown={(event) => {
						event.stopPropagation();
						if (event.key === "Enter") commit();
						if (event.key === "Escape") props.done();
					}}
				/>
			</Show>
			<input
				ref={(element) => { if (array) first = element; }}
				class="nested-property-add-value"
				placeholder="值（支持 true / 42 / 文本）"
				value={value()}
				onInput={(event) => setValue(event.currentTarget.value)}
				onKeyDown={(event) => {
					event.stopPropagation();
					if (event.key === "Enter") commit();
					if (event.key === "Escape") props.done();
				}}
			/>
			<button type="button" onClick={commit}>添加</button>
			<button type="button" onClick={props.done}>取消</button>
			<Show when={error()}>{(message) => <span class="nested-property-error">{message()}</span>}</Show>
		</div>
	);
}

function rootChildren(value: unknown): NestedNode[] {
	if (Array.isArray(value)) {
		return value.map((item, index) => nodeAt(String(index), item, [index]));
	}
	if (value && typeof value === "object") {
		return Object.entries(value as Record<string, unknown>)
			.map(([key, item]) => nodeAt(key, item, [key]));
	}
	return [];
}

function nodeAt(key: string, value: unknown, path: NestedPath): NestedNode {
	const children: NestedNode[] = Array.isArray(value)
		? value.map((item, index) => nodeAt(String(index), item, [...path, index]))
		: value && typeof value === "object"
			? Object.entries(value as Record<string, unknown>).map(([childKey, item]) => nodeAt(childKey, item, [...path, childKey]))
			: [];
	const kind: NestedNode["kind"] = value === null || value === undefined ? "null"
		: Array.isArray(value) ? "array"
			: value instanceof Date ? "date"
				: typeof value === "object" ? "object"
					: typeof value === "number" ? "number"
						: typeof value === "boolean" ? "boolean" : "string";
	return { key, path, value, kind, children };
}

function applyEdit(value: unknown, edit: Edit): unknown {
	switch (edit.type) {
		case "set": return setAtPath(value, edit.path, edit.value);
		case "delete": return deleteAtPath(value, edit.path);
		case "add-object": return addObjectChild(value, edit.path, edit.key, edit.value);
		case "add-array": return addArrayItem(value, edit.path, edit.value);
		case "move": return moveArrayItem(value, edit.path, edit.index, edit.delta);
	}
}

function pathKey(path: NestedPath): string {
	return JSON.stringify(path);
}

function trapTab(event: KeyboardEvent, root: HTMLElement): void {
	const focusable = [...root.querySelectorAll<HTMLElement>("button, input, textarea, [tabindex]:not([tabindex='-1'])")]
		.filter((element) => !element.hasAttribute("disabled"));
	if (!focusable.length) return;
	const first = focusable[0];
	const last = focusable.at(-1);
	if (event.shiftKey && document.activeElement === first) {
		event.preventDefault();
		last?.focus();
	} else if (!event.shiftKey && document.activeElement === last) {
		event.preventDefault();
		first?.focus();
	}
}
