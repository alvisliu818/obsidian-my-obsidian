import { createEffect, createMemo, createSignal, For, Show, useContext, type JSX } from "solid-js";
import type { Format } from "../render/ast";
import {
  isLinkablePropertyKey,
  isQuotedPagePropertyValue,
  propertyKeyNorm,
} from "../render/block";
import { graphMeta } from "../graphSession";
import { InlineText, PageRef } from "../render/inline";
import { linkable_property_names } from "../render/wasm/lsdoc_wasm.js";
import { PAGE_ICON_PROPERTIES } from "../pageIconImage";
import { QueryLocationContext, queryBlockLocation, queryPageLocation } from "../render/queryLocation";
import { flushPage, setPageProperty } from "../document";
import { decodeYamlKeyAlias } from "../yamlKeyAlias";
import { pagePropertiesReadOnly } from "../pagePropertiesReadOnly";
import { formatValueSummary, parseNestedProperty } from "../nestedProperties";
import { NestedPropertyModal, type NestedEditorState } from "./NestedPropertyModal";
import { rawYamlCarrier, validateRawYaml, validateRawYamlWithHost } from "./yamlPropertyValidation";

/** The raw-YAML editor open in the page-properties rows. It lives outside the
 *  row component so a background page reload (the save that follows any edit)
 *  remounts the row without closing the editor mid-keystroke. */
const [rawEditor, setRawEditor] = createSignal<{
  page: string;
  key: string;
  draft: string;
  error?: string;
} | null>(null);

/** The nested tree editor's draft. Kept here for the same reason as the raw
 *  editor: a page save must not unmount an in-progress edit. */
const [nestedEditor, setNestedEditor] = createSignal<NestedEditorState | null>(null);

/** OG's linkable properties (alias/tags and every `:property/separated-by-commas`
 * key) display their parsed reference set, each comma item a page link.
 * Tokenization and plain-member extraction are shared with native property
 * atomization; the stored text stays untouched. Other properties retain their
 * inline text. */
export function PagePropertyValue(props: {
  propertyKey: string;
  value: string;
  format: Format;
  blockId?: string;
  page?: { kind?: string; name?: string };
  macroExpansion?: boolean;
}): JSX.Element {
  const parent = useContext(QueryLocationContext);
  const location = () => {
    const host = parent ?? (props.blockId ? queryBlockLocation(props.blockId)
      : props.page ? queryPageLocation(props.page.kind, props.page.name) : undefined);
    return host && `${host}/property/${JSON.stringify(propertyKeyNorm(props.propertyKey))}`;
  };
  const names = createMemo(() =>
    isLinkablePropertyKey(props.propertyKey, graphMeta()?.linkable_property_keys) && !isQuotedPagePropertyValue(props.value)
      ? linkable_property_names(props.value, props.format === "org")
      : [],
  );
  // A value the Obsidian bridge cannot put on one property line is carried as
  // {"yaml":"<the entry's own YAML lines>"}. Show it as the YAML it is instead
  // of letting markdown turn `__yaml__` into bold and `\n` into a stray `n`.
  const rawYaml = createMemo(() => rawYamlCarrier(props.value));
  const pageName = props.page?.name ?? "";
  const editing = () => rawEditor()?.page === pageName && rawEditor()?.key === props.propertyKey;
  const parsedYaml = createMemo(() => {
    const raw = rawYaml();
    if (!raw) return null;
    return parseNestedProperty(raw, decodeYamlKeyAlias(props.propertyKey) ?? props.propertyKey);
  });
  const yamlSummary = () => {
    const parsed = parsedYaml();
    return parsed?.ok ? formatValueSummary(parsed.value) : rawYaml() ?? "";
  };
  const nested = () => {
    const open = nestedEditor();
    return open?.page === pageName && open.key === props.propertyKey ? open : null;
  };
  createEffect(() => {
    if (pagePropertiesReadOnly()) setRawEditor(null);
  });
  const draft = () => {
    const open = rawEditor();
    return open?.page === pageName && open.key === props.propertyKey ? open.draft : "";
  };
  const beginRawEdit = (event: MouseEvent) => {
    event.stopPropagation();
    if (pagePropertiesReadOnly()) return;
    setNestedEditor(null);
    setRawEditor({ page: pageName, key: props.propertyKey, draft: rawYaml() ?? "" });
  };
  const beginNestedEdit = (event: MouseEvent) => {
    event.stopPropagation();
    const raw = rawYaml();
    if (!raw) return;
    setRawEditor(null);
    const parsed = parsedYaml();
    if (!parsed?.ok) {
      if (!pagePropertiesReadOnly()) setRawEditor({ page: pageName, key: props.propertyKey, draft: raw });
      return;
    }
    setNestedEditor({ page: pageName, key: props.propertyKey, raw, value: parsed.value });
  };
  const commit = async (event: MouseEvent) => {
    event.stopPropagation();
    if (pagePropertiesReadOnly()) return;
    const open = rawEditor();
    if (open?.page === pageName && open.key === props.propertyKey && pageName) {
      const error = validateRawYaml(props.propertyKey, open.draft)
        ?? await validateRawYamlWithHost(open.draft);
      if (error) {
        setRawEditor({ ...open, error });
        return;
      }
      setPageProperty(pageName, props.propertyKey, JSON.stringify({ yaml: open.draft }));
      // A header edit alone only marks the page dirty; ask the host to save it
      // now, the same barrier a closed page-properties panel waits for.
      void flushPage(pageName).catch(() => undefined);
    }
    setRawEditor(null);
  };
  return (
    <>
    <Show when={rawYaml()} fallback={
      <Show when={names().length > 0}
        fallback={<Show when={!PAGE_ICON_PROPERTIES.includes(props.propertyKey.toLowerCase()) && !isQuotedPagePropertyValue(props.value)} fallback={props.value}>
          <QueryLocationContext.Provider value={location()}>
            <InlineText text={props.value} format={props.format} blockId={props.blockId} macroExpansion={props.macroExpansion} />
          </QueryLocationContext.Provider>
        </Show>}>
        <For each={names()}>
          {(name, index) => <>{index() > 0 ? ", " : ""}<PageRef name={name} alias={name} blockId={props.blockId} /></>}
        </For>
      </Show>
    }>
      <span class="yaml-property-value">
        <span class="yaml-property-badge">YAML</span>
        <Show when={!editing()} fallback={
          <span class="yaml-property-editor" onClick={(event) => event.stopPropagation()}>
            <textarea
              class="yaml-property-input"
              data-draft={draft()}
              value={draft()}
              spellcheck={false}
              onInput={(event) => setRawEditor({ page: pageName, key: props.propertyKey, draft: event.currentTarget.value })}
              onKeyDown={(event) => {
                event.stopPropagation();
                if (event.key === "Escape") setRawEditor(null);
              }}
            />
            <span class="yaml-property-actions">
              <button class="yaml-property-save" onClick={commit}>保存</button>
              <button class="yaml-property-cancel" onClick={(event) => { event.stopPropagation(); setRawEditor(null); }}>取消</button>
            </span>
            <Show when={rawEditor()?.error}>
              {(error) => <span class="yaml-property-error">{error()}</span>}
            </Show>
          </span>
        }>
          <button class="yaml-property-summary" title="展开嵌套属性" onClick={beginNestedEdit}>
            <code>{yamlSummary()}</code>
          </button>
          <button
            class="yaml-property-edit"
            title={pagePropertiesReadOnly() ? "查看嵌套属性" : "树形编辑嵌套属性"}
            onClick={beginNestedEdit}
          >{pagePropertiesReadOnly() ? "查看" : "编辑"}</button>
          <Show when={!pagePropertiesReadOnly()}>
            <button class="yaml-property-edit" title="编辑这段原始 YAML" onClick={beginRawEdit}>原文</button>
          </Show>
        </Show>
      </span>
    </Show>
    <Show when={nested()}>{state =>
      <NestedPropertyModal
        state={state()}
        onChange={(value) => setNestedEditor((open) => open ? { ...open, value } : open)}
        onClose={() => setNestedEditor(null)}
      />
    }</Show>
    </>
  );
}
