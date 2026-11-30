import type {
  App,
  FileManager
} from 'obsidian';

import { MonkeyAroundComponent } from '@mnaoumov/obsidian-lib/components/monkey-around-component';
import {
  generateMarkdownLink,
  hasAngleBrackets,
  hasWikilinkSyntax,
  LinkPathStyle,
  LinkStyle
} from '@mnaoumov/obsidian-lib/link';
import { dirname } from '@mnaoumov/typescript-lib/path';
import { encodeUrl } from '@mnaoumov/typescript-lib/url';

import type { ImageSizeMap } from '../image-size-map.ts';
import type { MarkdownUrlMap } from '../markdown-url-map.ts';
import type { PluginSettingsComponent } from '../plugin-settings-component.ts';

interface FileManagerGenerateMarkdownLinkPatchComponentConstructorParams {
  readonly app: App;
  readonly fileManager: FileManager;
  readonly imageSizeMap: ImageSizeMap;
  readonly markdownUrlMap: MarkdownUrlMap;
  readonly pluginSettingsComponent: PluginSettingsComponent;
}

export class FileManagerGenerateMarkdownLinkPatchComponent extends MonkeyAroundComponent {
  private readonly app: App;
  private readonly fileManager: FileManager;
  private readonly imageSizeMap: ImageSizeMap;
  private readonly markdownUrlMap: MarkdownUrlMap;
  private readonly pluginSettingsComponent: PluginSettingsComponent;

  public constructor(params: FileManagerGenerateMarkdownLinkPatchComponentConstructorParams) {
    super();
    this.app = params.app;
    this.fileManager = params.fileManager;
    this.imageSizeMap = params.imageSizeMap;
    this.markdownUrlMap = params.markdownUrlMap;
    this.pluginSettingsComponent = params.pluginSettingsComponent;
  }

  public override onload(): void {
    /*
     * Better Markdown Links patches the same method and replaces the result instead of calling the previous
     * method, so whichever plugin patches last owns the final answer. This module boots after BML on purpose
     * (`bootAfter` on its descriptor): BML answers first, then this wrapper can rewrite the path it returned.
     */
    this.registerMethodPatch({
      $object: this.fileManager,
      methodName: 'generateMarkdownLink',
      patchHandler: ({
        originalArguments: [file, sourcePath, subpath, alias],
        originalMethodBound
      }) => {
        if (alias === undefined) {
          const imageSize = this.imageSizeMap.getAndDelete(file.path);
          if (imageSize) {
            alias = imageSize;
          } else if (this.pluginSettingsComponent.settings.shouldSetLinkDisplayTextToAttachmentFileName && !this.pluginSettingsComponent.isNoteEx(file)) {
            // Issue #24: use the attachment's base name (without extension) as the link display text.
            // Notes are excluded so wiki/markdown links between notes keep Obsidian's default behavior.
            // A drawing the user treats as an attachment is not a note here, as it is not one when collected.
            alias = file.basename;
          }
        }
        let defaultLink = originalMethodBound(file, sourcePath, subpath, alias);

        const settings = this.pluginSettingsComponent.settings;
        const markdownUrl = settings.markdownUrlFormat ? this.markdownUrlMap.get(file.path) : undefined;

        /*
         * A custom URL is an explicit replacement for the whole link target, so it keeps winning over the
         * folder-scoped path style below. The relative override only changes how the normal attachment path
         * is spelled; converting a URL-format link would undo the user's custom template.
         */
        if (markdownUrl) {
          if (hasWikilinkSyntax(defaultLink)) {
            defaultLink = generateMarkdownLink({
              app: this.app,
              linkStyle: LinkStyle.Markdown,
              originalLink: defaultLink,
              sourcePathOrFile: sourcePath,
              targetPathOrFile: file
            });
          }

          return hasAngleBrackets(defaultLink) ? defaultLink.replace(/\]\(<.+?>\)/, () => `](<${markdownUrl}>)`) : defaultLink.replace(/\]\(.+?\)/, () => `](${encodeUrl(markdownUrl)})`);
        }

        /*
         * Folder-scoped relative links apply to attachment links only: a note-to-note link keeps Obsidian's
         * global `New link format`. `originalLink` preserves the embed marker, wikilink-vs-markdown choice,
         * angle brackets and leading dot, while `alias` preserves the display text / image size the patch
         * above may just have filled in.
         */
        const relativeMatch = !this.pluginSettingsComponent.isNoteEx(file) && settings.shouldUseRelativeAttachmentLinkForNoteFolder(dirname(sourcePath));
        if (relativeMatch) {
          return generateMarkdownLink({
            app: this.app,
            linkPathStyle: 'RelativePathToTheSource' as LinkPathStyle,
            linkStyle: 'ObsidianSettingsDefault' as LinkStyle,
            originalLink: defaultLink,
            sourcePathOrFile: sourcePath,
            subpath,
            targetPathOrFile: file,
            ...(alias === undefined ? {} : { alias })
          });
        }

        return defaultLink;
      }
    });
  }
}
