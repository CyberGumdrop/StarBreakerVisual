import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { relaunch } from "@tauri-apps/plugin-process";
import { check, type Update } from "@tauri-apps/plugin-updater";

export function UpdateBanner() {
  const [update, setUpdate] = useState<Update>();
  const [status, setStatus] = useState<"available" | "downloading" | "installing">("available");
  const [error, setError] = useState(false);

  useEffect(() => {
    let active = true;
    let release: Update | null = null;
    async function checkForUpdate() {
      if (!await invoke<boolean>("app_updates_enabled") || !active) return;
      release = await check({ timeout: 10000 });
      if (!active) {
        await release?.close();
      } else if (release) {
        setUpdate(release);
      }
    }
    void checkForUpdate().catch((reason) => console.warn("Update check failed", reason));
    return () => {
      active = false;
      void release?.close().catch((reason) => console.warn("Could not close update", reason));
    };
  }, []);

  if (!update) return null;

  async function install(release: Update) {
    setError(false);
    setStatus("downloading");
    try {
      await release.downloadAndInstall((progress) => {
        if (progress.event === "Finished") setStatus("installing");
      });
      await relaunch();
    } catch (reason) {
      console.error("Update installation failed", reason);
      setStatus("available");
      setError(true);
    }
  }

  return (
    <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-info/30 bg-info/10 px-4 py-2 text-sm">
      <span role="status">
        {status === "downloading" ? "Downloading update…" : status === "installing" ? "Installing update…"
          : error ? "The update could not be installed. You can try again."
          : `StarBreakerVisual v${update.version} is available.`}
      </span>
      {status === "available" && (
        <div className="flex gap-2">
          <button type="button" onClick={() => setUpdate(undefined)}
            className="cursor-pointer rounded px-2 py-1 text-text-sub hover:text-text">Later</button>
          <button type="button" onClick={() => void install(update)}
            className="cursor-pointer rounded border border-info/50 px-2 py-1 font-medium hover:bg-info/20">
            {error ? "Retry update" : "Update and restart"}
          </button>
        </div>
      )}
    </div>
  );
}
