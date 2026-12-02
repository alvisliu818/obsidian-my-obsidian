/*
 * 'Shell commands' plugin for Obsidian.
 * Copyright (C) 2021 - 2025 Jarkko Linnanvirta
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, version 3.0 of the License.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program. If not, see <https://www.gnu.org/licenses/>.
 *
 * Contact the author (Jarkko Linnanvirta): https://github.com/Taitava/
 */

import {SC_AbstractFileMenuEvent} from "./SC_AbstractFileMenuEvent";
import {Setting, TFile, TFolder} from "obsidian";
import {SC_EventConfiguration} from "./SC_EventConfiguration";
import {TShellCommand} from "../TShellCommand";

export class SC_Event_FileMenu extends SC_AbstractFileMenuEvent {
    protected static readonly event_code = "file-menu";
    protected static readonly event_title = "File menu";
    protected file_or_folder: "file" = "file";
    protected default_configuration: Configuration = {
        enabled: false,
        extensions: [],
    };

    public getFile(): TFile {
        return this.file;
    }

    public getFolder(): TFolder {
        if (!this.file.parent) {
            throw new Error("The event file does not have a parent for some strange reason.");
        }
        return this.file.parent;
    }

    protected matchesFileFilter(t_shell_command: TShellCommand, file: TFile): boolean {
        const extensions = this.getConfiguration(t_shell_command).extensions ?? [];
        if (extensions.length === 0) {
            // No filter configured: show the command for every file.
            return true;
        }

        const fileExtension = file.extension.toLowerCase();
        return extensions.some((configuredExtension) => {
            const normalizedExtension = normalizeExtension(configuredExtension);
            return normalizedExtension === "*" || normalizedExtension === fileExtension;
        });
    }

    public createExtraSettingsFields(extraSettingsContainer: HTMLDivElement, tShellCommand: TShellCommand): void {
        const configuration = this.getConfiguration(tShellCommand);
        new Setting(extraSettingsContainer)
            .setName("File extensions")
            .setDesc("Only show this command for these file extensions. Comma-separated, without dots. Leave empty to show for all files. Use * for all files.")
            .addText((text) => text
                .setPlaceholder("docx, docm")
                .setValue((configuration.extensions ?? []).join(", "))
                .onChange(async (value: string) => {
                    configuration.extensions = parseExtensions(value);
                    await this.plugin.saveSettings();
                }),
            );
    }

    /**
     * Overridden only to change the return type.
     */
    protected getConfiguration(t_shell_command: TShellCommand): Configuration {
        return super.getConfiguration(t_shell_command) as Configuration;
    }
}

interface Configuration extends SC_EventConfiguration {
    extensions?: string[];
}

function parseExtensions(rawValue: string): string[] {
    return rawValue
        .split(/[,;\s]+/)
        .map(normalizeExtension)
        .filter((extension) => extension.length > 0);
}

function normalizeExtension(extension: string): string {
    return extension.trim().replace(/^\.+/, "").toLowerCase();
}