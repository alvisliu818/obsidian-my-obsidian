import type { PluginNoticeComponent } from '@mnaoumov/obsidian-lib/components/plugin-notice-component';
import type { App, TFile } from 'obsidian';

import { FileCommandHandler } from '@mnaoumov/obsidian-lib/command-handlers/file-command-handler';
import { t } from '@mnaoumov/obsidian-lib/i18n/i18n';
import {
  LinkPathStyle,
  LinkStyle,
  updateLinksInFile
} from '@mnaoumov/obsidian-lib/link';

import type { PluginSettingsComponent } from '../plugin-settings-component.ts';

interface ConvertLinksToRelativeCommandHandlerConstructorParams {
  readonly app: App;
  readonly pluginNoticeComponent: PluginNoticeComponent;
  readonly pluginSettingsComponent: PluginSettingsComponent;
}

/**
 * Rewrites every internal link in a note so it points at its target through a path relative to the note.
 *
 * This is the repair pass for notes written before a folder opted into relative attachment links: the
 * folder-scoped link style only affects newly generated links, and a note already full of vault-shortest
 * links keeps them until something rewrites them. The command is intentionally available on any note, not
 * only a configured folder: making one note portable is a per-file action, and the result is still a valid
 * link everywhere else in the vault.
 */
export class ConvertLinksToRelativeCommandHandler extends FileCommandHandler {
  private readonly app: App;
  private readonly pluginNoticeComponent: PluginNoticeComponent;
  private readonly pluginSettingsComponent: PluginSettingsComponent;

  public constructor(params: ConvertLinksToRelativeCommandHandlerConstructorParams) {
    super({
      fileMenuItemName: t(($: any) => $.menuItems.convertLinksToRelative),
      filesMenuItemName: t(($: any) => $.menuItems.convertLinksToRelativeInFiles),
      icon: 'link-2',
      id: 'convert-links-to-relative',
      name: t(($: any) => $.commands.convertLinksToRelative)
    });

    this.app = params.app;
    this.pluginNoticeComponent = params.pluginNoticeComponent;
    this.pluginSettingsComponent = params.pluginSettingsComponent;
  }

  protected override canExecuteFile(file: TFile): boolean {
    return this.pluginSettingsComponent.isNoteEx(file);
  }

  protected override async executeFile(file: TFile): Promise<void> {
    try {
      /*
       * `PreserveExisting` keeps the wikilink-versus-markdown choice the note already made; this command
       * changes where a link points, not how it is written. `shouldUpdateFileNameAlias: false` likewise keeps
       * display text the user chose, so a rename-style rewrite cannot silently replace it with the basename.
       */
      await updateLinksInFile({
        app: this.app,
        linkPathStyle: 'RelativePathToTheSource' as LinkPathStyle,
        linkStyle: 'PreserveExisting' as LinkStyle,
        newSourcePathOrFile: file,
        shouldUpdateFileNameAlias: false
      });

      this.pluginNoticeComponent.showNotice(
        t(($: any) => $.notice.convertedLinksToRelative, { noteFilePath: file.path })
      );
    } catch (error) {
      console.error(error);
      this.pluginNoticeComponent.showNotice(
        t(($: any) => $.notice.convertLinksToRelativeFailed, { noteFilePath: file.path })
      );
    }
  }

  protected override shouldAddToFileMenu(): boolean {
    return true;
  }
}
