import { useEffect, useState } from "react";
import { X } from "lucide-react";
import {
  listAssetModelStates, type ModelStateOption,
  type ModelStateSelection, type PreviewWearer,
} from "../lib/commands";
import type { CatalogAsset } from "../lib/asset-catalog";

const control = "min-w-0 rounded-md border border-border bg-bg px-2 py-1.5 text-sm";

export function WearerPicker({ wearer, onChange }: {
  wearer: PreviewWearer;
  onChange: (wearer: PreviewWearer) => void;
}) {
  return (
    <label className="flex items-center gap-2 text-sm text-text-sub">
      Body
      <select aria-label="Body" value={wearer} onChange={(event) => onChange(event.target.value as PreviewWearer)}
        className={control}>
        <option value="male">Male</option>
        <option value="female">Female</option>
      </select>
    </label>
  );
}

export function ModelStatePicker({ id, selected, onChange }: {
  id: string;
  selected: ModelStateSelection;
  onChange: (id: string, value: boolean | undefined) => void;
}) {
  const [states, setStates] = useState<ModelStateOption[]>();
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    const timer = window.setTimeout(() => {
      listAssetModelStates(id).then(
        (rows) => { if (active) setStates(rows); },
        (reason) => { if (active) setError(String(reason)); },
      );
    }, 0);
    return () => { active = false; window.clearTimeout(timer); };
  }, [id]);

  if (error) return <p role="status" title={error} className="px-4 py-2 text-sm text-danger">Model states unavailable</p>;
  if (states?.length === 0) return null;
  if (!states) return <p role="status" className="px-4 py-2 text-xs text-text-sub">Loading model states…</p>;
  return (
    <details className="shrink-0 border-b border-border px-4 py-2 text-sm">
      <summary className="w-fit cursor-pointer font-medium">Model states</summary>
      <div className="mt-2 flex max-h-36 flex-wrap gap-3 overflow-y-auto">
        {states.map((state) => (
          <label key={state.id} className="flex items-center gap-2 text-text-sub">
            {state.label}
            <select className={control} value={selected[state.id] === undefined ? "" : String(selected[state.id])}
              onChange={(event) => {
                const value = event.target.value;
                onChange(state.id, value === "" ? undefined : value === "true");
              }}>
              <option value="">Default</option>
              <option value="true">{state.activeLabel}</option>
              <option value="false">{state.inactiveLabel}</option>
            </select>
          </label>
        ))}
      </div>
    </details>
  );
}

export function OutfitPieces({ pieces, onRemove }: {
  pieces: CatalogAsset[];
  onRemove: (id: string) => void;
}) {
  if (pieces.length === 0) return null;
  return (
    <ul aria-label="Equipped pieces" className="flex flex-wrap gap-1.5 border-b border-border px-4 py-2">
      {pieces.map((piece) => (
        <li key={piece.id} className="flex max-w-full items-center gap-1 rounded-md bg-surface px-2 py-1 text-xs text-text">
          <span className="truncate" title={piece.name}>{piece.name}</span>
          <button type="button" className="cursor-pointer p-1 hover:text-danger" aria-label={`Remove ${piece.name}`}
            onClick={() => onRemove(piece.id)}><X size={13} /></button>
        </li>
      ))}
    </ul>
  );
}
