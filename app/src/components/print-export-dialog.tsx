import { useEffect, useRef, useState, type FormEvent } from "react";
import { exportAsset3mf, printPreparationAvailable, type AssetPreviewOptions, type AssetSource, type PrintSummary } from "../lib/commands";

interface Props {
  asset: AssetSource & { name: string };
  interiors: boolean;
  preview: AssetPreviewOptions;
  onClose: () => void;
}

export function PrintExportDialog({ asset, interiors, preview, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [size, setSize] = useState("100");
  const [hasBlender, setHasBlender] = useState<boolean>();
  const [prepare, setPrepare] = useState(false);
  const [thickness, setThickness] = useState("0.6");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const [result, setResult] = useState<{ path: string; summary: PrintSummary }>();
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    let active = true;
    printPreparationAvailable().then(
      (available) => {
        if (active) {
          setHasBlender(available);
          setPrepare(available);
        }
      },
      () => { if (active) setHasBlender(false); },
    );
    return () => { active = false; element.close(); };
  }, []);

  async function exportModel(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || result) return;
    setFailure("");
    setBusy(true);
    try {
      const { save } = await import("@tauri-apps/plugin-dialog");
      const filename = asset.name.replace(/[<>:"/\\|?*]/g, "_").replace(/[. ]+$/, "");
      const chosen = await save({
        title: "Save 3MF model",
        defaultPath: (filename || "model") + (prepare ? "-print.3mf" : ".3mf"),
        filters: [{ name: "3D Manufacturing Format", extensions: ["3mf"] }],
      });
      if (!chosen) return;
      const path = /\.3mf$/i.test(chosen) ? chosen : chosen + ".3mf";
      const summary = await exportAsset3mf(
        { kind: asset.kind, id: asset.id }, interiors, preview, Number(size), path,
        prepare ? Number(thickness) : undefined,
      );
      setResult({ path, summary });
    } catch (error) {
      setFailure(String(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <dialog ref={dialog} aria-label="Export 3MF" onCancel={(event) => { event.preventDefault(); if (!busy) onClose(); }}
      className="m-auto w-full max-w-[440px] rounded-xl border border-border bg-bg-alt p-5 text-text shadow-xl backdrop:bg-black/60">
      <form onSubmit={exportModel} className="space-y-4">
        <div>
          <h2 className="text-lg font-semibold">Export 3MF</h2>
          <p className="mt-1 break-words text-sm text-text-sub">{asset.name}</p>
        </div>
        {result ? (
          <div role="status" className="space-y-2 text-sm">
            <p>Saved {result.summary.triangles.toLocaleString()} triangles at {result.summary.dimensionsMm.map((dimension) =>
              dimension.toLocaleString(undefined, { maximumFractionDigits: 2 })).join(" × ")} mm.</p>
            <p className="break-all text-text-sub">{result.path}</p>
            {result.summary.prepared && !result.summary.needsRepair &&
              <p className="text-text-sub">Blender preparation completed. No open or inconsistent edges were detected.</p>}
            {result.summary.needsRepair &&
              <p className="text-warning">The mesh has open or inconsistent edges. Check and repair it in your slicer before printing.</p>}
          </div>
        ) : (
          <div className="space-y-3">
            <label className="flex items-center justify-between gap-4 text-sm">
              <span>Longest side (mm)</span>
              <input type="number" min="0.1" max="10000" step="any" required value={size} disabled={busy}
                onChange={(event) => setSize(event.target.value)}
                className="w-28 rounded-md border border-border bg-bg px-2 py-1.5" />
            </label>
            <div className="space-y-2 border-t border-border pt-3">
              <label className="flex items-center gap-2 text-sm font-medium">
                <input type="checkbox" checked={prepare} disabled={!hasBlender || busy}
                  onChange={(event) => setPrepare(event.target.checked)} />
                Prepare for printing
              </label>
              <p className="text-xs leading-relaxed text-text-sub">
                {hasBlender === false ? "Requires a local Blender installation."
                  : "Uses Blender to thicken open surfaces and rebuild the mesh. Fine details may soften."}
              </p>
            </div>
            {prepare && (
              <label className="flex items-center justify-between gap-4 text-sm">
                <span>Wall thickness (mm)</span>
                <input type="number" min="0.2" max="10" step="any" required value={thickness} disabled={busy}
                  onChange={(event) => setThickness(event.target.value)}
                  className="w-28 rounded-md border border-border bg-bg px-2 py-1.5" />
              </label>
            )}
          </div>
        )}
        {failure && <p role="alert" className="break-words text-sm text-danger">{failure}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" disabled={busy} onClick={onClose}
            className="cursor-pointer rounded-md border border-border px-3 py-2 text-sm hover:bg-surface disabled:opacity-50">
            {result ? "Done" : "Cancel"}
          </button>
          {!result && (
            <button type="submit" disabled={busy || hasBlender === undefined} className="cursor-pointer rounded-md bg-primary/20 px-3 py-2 text-sm font-medium hover:bg-primary/30 disabled:opacity-50">
              {busy ? (prepare ? "Preparing mesh…" : "Exporting…") : "Save 3MF"}
            </button>
          )}
        </div>
      </form>
    </dialog>
  );
}
