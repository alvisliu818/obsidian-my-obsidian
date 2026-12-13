import { fileLinkDisplayName, filePathUrl } from "../render/relativeFileLink";

/** One authored link to a file the user picked from outside the graph
 * (the `/external-file` command). The link keeps the file where it is: it is
 * never imported into `assets/`, so the note and the file live apart and the
 * native opener's `file:` gate stays the boundary before anything launches.
 *
 * A plain absolute path (`C:\…`, `\\server\…`, `/…`) becomes a `file:` URL —
 * encoded by the one URL builder the renderer's gate parses, so spaces and
 * `#`/`?` in a name survive. Anything else (a mobile `content:` URI, an
 * unknown scheme) is authored as-is. The label is the file name; brackets and
 * backslashes are escaped so the label cannot close the link early. */
export function externalFileLink(path: string, format: "md" | "org" = "md"): string {
  const name = fileLinkDisplayName(path) ?? (path.split(/[\\/]/).pop() || path);
  const absolute = /^[a-z]:[\\/]/i.test(path) || /^[\\/]/.test(path);
  const dest = absolute ? filePathUrl(path.replace(/\\/g, "/")) : path;
  const label = name.replace(/([\\[\]])/g, "\\$1");
  return format === "org" ? `[[${dest}][${label}]]` : `[${label}](${dest})`;
}
