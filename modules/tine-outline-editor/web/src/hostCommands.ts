/**
 * Obsidian commands in Tine's command palette.
 *
 * The embedded Tine runtime owns its own palette (Ctrl+Shift+P). The host
 * publishes its command registry through the bridge and executes the picked
 * id in the Obsidian process, so one launcher covers both apps.
 */
import { createSignal } from "solid-js";
import { setExternalPaletteCommandSource, type ExternalPaletteCommand } from "@tine/keybindings";
import { pushToast } from "@tine/toasts";
import { rpc } from "./rpc";

interface HostCommand {
  id: string;
  name: string;
}

const [hostCommands, setHostCommands] = createSignal<ExternalPaletteCommand[]>([]);
let inflight: Promise<void> | null = null;

function toEntries(commands: HostCommand[]): ExternalPaletteCommand[] {
  return commands.map((command) => ({
    id: `obsidian:${command.id}`,
    label: command.name,
    english: command.name,
    // The right-hand hint tells the user this row runs in Obsidian, not Tine.
    binding: "Obsidian",
    run: () => {
      void rpc<boolean>("commands.run", { id: command.id }, 60_000)
        .then((ok) => {
          if (!ok) pushToast(`Obsidian 命令未执行：${command.name}`, "error");
        })
        .catch((error) => {
          pushToast(`Obsidian 命令未执行：${command.name}（${String(error)}）`, "error");
        });
    },
  }));
}

async function refreshHostCommands(): Promise<void> {
  if (inflight) return inflight;
  inflight = (async () => {
    try {
      const commands = await rpc<HostCommand[]>("commands.list", {}, 30_000);
      if (Array.isArray(commands)) setHostCommands(toEntries(commands));
    } catch {
      // The bridge may still be booting on the first attempt; the focus
      // listener and the next palette opening retry it.
    } finally {
      inflight = null;
    }
  })();
  return inflight;
}

export function installHostCommands(): void {
  setExternalPaletteCommandSource(() => hostCommands());
  void refreshHostCommands();
  window.addEventListener("focus", () => void refreshHostCommands());
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") void refreshHostCommands();
  });
  // A plugin can add commands while Tine already has focus. Refresh as the
  // palette opens; the signal updates the open result list when it lands.
  window.addEventListener(
    "keydown",
    (event) => {
      if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === "p") {
        void refreshHostCommands();
      }
    },
    true
  );
}
