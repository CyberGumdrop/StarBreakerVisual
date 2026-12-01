import { useEffect, useState } from "react";
import { listAssetLoadout, type LoadoutMount, type LoadoutOverrides } from "../lib/commands";
import { defaultLighting, type PreviewLighting } from "../lib/preview-lighting";

const selectStyle = "min-w-0 rounded-md border border-border bg-bg px-2 py-1.5 text-sm";
const buttonStyle = "cursor-pointer rounded-md border border-border px-2.5 py-1.5 text-sm hover:bg-surface";

export function LightingControls({ value, onChange }: { value: PreviewLighting; onChange: (value: PreviewLighting) => void }) {
  return (
    <div aria-label="Lighting controls" className="flex flex-wrap items-center gap-x-5 gap-y-3 border-b border-border bg-bg-alt px-4 py-3 text-sm">
      <label className="flex items-center gap-2">
        Preset
        <select className={selectStyle} value={value.preset}
          onChange={(event) => onChange({ ...value, preset: event.target.value as PreviewLighting["preset"] })}>
          <option value="studio">Neutral studio</option>
          <option value="daylight">Daylight</option>
          <option value="hangar">Hangar</option>
        </select>
      </label>
      {([
        ["exposure", "Exposure", -2, 2, 0.25],
        ["azimuth", "Light direction", -180, 180, 5],
        ["reflections", "Reflections", 0, 2, 0.1],
      ] as const).map(([key, label, min, max, step]) => (
        <label key={key} className="flex items-center gap-2">
          {label}
          <input className="w-20 accent-primary" type="range" value={value[key]} min={min} max={max} step={step}
            onChange={(event) => onChange({ ...value, [key]: Number(event.target.value) })} />
          <span aria-hidden="true" className="min-w-9 tabular-nums text-text-sub">{value[key]}{key === "azimuth" ? "°" : ""}</span>
        </label>
      ))}
      <label className="flex items-center gap-2">
        <input type="checkbox" checked={value.grid} onChange={(event) => onChange({ ...value, grid: event.target.checked })} />
        Grid
      </label>
      <button type="button" className={buttonStyle} onClick={() => onChange(defaultLighting)}>Reset lighting</button>
    </div>
  );
}

export function LoadoutControls({ id, value, onChange }: {
  id: string;
  value: LoadoutOverrides;
  onChange: (value: LoadoutOverrides) => void;
}) {
  const [mounts, setMounts] = useState<LoadoutMount[]>();
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    const timer = window.setTimeout(() => {
      listAssetLoadout(id).then(
        (rows) => { if (active) setMounts(rows); },
        (reason) => { if (active) setError(String(reason)); },
      );
    }, 0);
    return () => { active = false; window.clearTimeout(timer); };
  }, [id]);

  return (
    <section aria-label="Loadout controls" className="max-h-52 shrink-0 overflow-auto border-b border-border bg-bg-alt px-4 py-3 text-sm">
      {error ? <p role="alert" className="break-words text-danger">{error}</p>
        : !mounts ? <p role="status" className="text-text-sub">Loading ship mounts…</p>
        : !mounts.length ? <p className="text-text-sub">No editable mounts available for this vehicle.</p>
        : (
          <>
            <div className="mb-2 flex items-center justify-between gap-2">
              <h3 className="font-semibold">Editable mounts</h3>
              <button type="button" disabled={!Object.keys(value).length} onClick={() => onChange({})}
                className={`${buttonStyle} disabled:cursor-default disabled:opacity-50`}>Restore stock loadout</button>
            </div>
            <div className="grid grid-cols-[repeat(auto-fit,minmax(220px,1fr))] gap-2.5">
              {mounts.map((mount) => (
                <label key={mount.id} className="flex min-w-0 flex-col gap-1">
                  <span className="truncate text-xs text-text-sub" title={mount.id}>{mount.name}</span>
                  <select className={selectStyle} value={value[mount.id] === null ? "remove" : value[mount.id] ?? "stock"}
                    onChange={(event) => {
                      const next = { ...value };
                      const choice = event.target.value;
                      if (choice === "stock") delete next[mount.id];
                      else next[mount.id] = choice === "remove" ? null : choice;
                      onChange(next);
                    }}>
                    <option value="stock">{mount.stock ? `Stock · ${mount.stock.name}` : "Stock · Empty"}</option>
                    {mount.stock && <option value="remove">Remove item</option>}
                    {mount.options.map((item) => <option key={item.id} value={item.id}>{item.name} · S{item.size}</option>)}
                  </select>
                </label>
              ))}
            </div>
          </>
        )}
    </section>
  );
}
