/** Sidebar labels use the native title tooltip already used by Tine's controls.
 * Only an overflowing label exposes its full title. Measurement is O(1) at
 * hover and while a hovered label resizes; no graph reads or persistent state.
 */
import { createEffect, onCleanup, type JSX } from "solid-js";
import { EmojiText } from "../render/emoji";
import { newResizeObserver } from "../windowRealm";
import { PageIcon } from "./PageIcon";
import { Show } from "solid-js";

/** Render an emoji-safe label; horizontal overflow on pointer hover exposes
 * fullTitle (or text). Recheck hovered width/content changes, clear on leave.
 * `clipWithin` names a horizontal scroll port the label scrolls inside: the
 * favorites tree sizes rows to `max-content` and pans instead of ellipsizing,
 * so an overflowing name is clipped by the port, never by the label itself. */
export function SidebarTitle(props: { text: string; fullTitle?: string; icon?: string; pageName?: string; clipWithin?: string }): JSX.Element {
  let label!: HTMLSpanElement;
  let hovered = false;
  let observer: ResizeObserver | undefined;
  const cutByPort = () => {
    if (!props.clipWithin) return false;
    const port = label.closest(props.clipWithin);
    if (!port) return false;
    const box = label.getBoundingClientRect();
    const bounds = port.getBoundingClientRect();
    return box.left < bounds.left - 0.5 || box.right > bounds.right + 0.5;
  };
  const refresh = () => {
    const cut = label.scrollWidth > label.clientWidth || cutByPort();
    label.title = hovered && cut ? props.fullTitle ?? props.text : "";
  };
  const leave = () => {
    hovered = false;
    observer?.disconnect();
    observer = undefined;
    label.removeAttribute("title");
  };
  createEffect(() => { props.text; props.fullTitle; if (hovered) refresh(); });
  onCleanup(leave);
  return <span ref={label} class="nav-page-label"
    onMouseEnter={() => {
      hovered = true;
      refresh();
      observer = newResizeObserver(label, refresh) ?? undefined;
      observer?.observe(label);
    }} onMouseLeave={leave}><Show when={props.icon}><PageIcon value={props.icon!} name={props.pageName ?? ""} />{" "}</Show><EmojiText text={props.text} /></span>;
}
