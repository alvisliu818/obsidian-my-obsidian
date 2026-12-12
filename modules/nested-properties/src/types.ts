/** A path inside a property value. Object keys are strings; array indices are numbers. */
export type NestedPath = ReadonlyArray<string | number>;

export type NestedKind =
	| "object"
	| "array"
	| "string"
	| "number"
	| "boolean"
	| "null"
	| "date";

/** One visible row of a parsed property value. */
export interface NestedNode {
	/** Object key, or the decimal index for an array item. */
	key: string;
	/** Path from the property value's root (the root itself has an empty path). */
	path: NestedPath;
	value: unknown;
	kind: NestedKind;
	children: NestedNode[];
}

export interface ParsedNestedProperty {
	ok: true;
	/** The key as spelled in the YAML fragment (may differ from the requested spelling). */
	key: string;
	value: unknown;
	root: NestedNode;
}

export interface NestedPropertyError {
	ok: false;
	error: string;
}

export type ParseNestedPropertyResult = ParsedNestedProperty | NestedPropertyError;
