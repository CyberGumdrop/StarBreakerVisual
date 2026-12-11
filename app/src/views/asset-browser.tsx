import { useEffect, useMemo, useState } from "react";
import { Box, Download, Globe2, Rocket, Search, Shield, Sun, Wrench } from "lucide-react";
import { GeometryPreview } from "../components/geometry-preview";
import { ModelStatePicker, OutfitPieces, WearerPicker } from "../components/asset-preview-options";
import { LiveryGallery } from "../components/livery-gallery";
import { LightingControls, LoadoutControls, VehicleSceneControls } from "../components/vehicle-preview-controls";
import { PrintExportDialog } from "../components/print-export-dialog";
import { VirtualizedSearchList } from "../components/virtualized-search-list";
import {
  buildEntityCatalog, buildVehicleFamilies, buildWorldCatalog, equipWearable, filterAssets, isWearable,
  searchVehicleFamilies, sections, vehicleVersionLabel,
  type AssetSection, type CatalogAsset,
} from "../lib/asset-catalog";
import { previewAsset, previewOutfit, scanCategories, scanSocpaks, type LoadoutOverrides, type ModelStateSelection, type PreviewWearer } from "../lib/commands";
import type { VehicleScene } from "../lib/preview-environments";
import { defaultLighting } from "../lib/preview-lighting";
import { PreviewCache } from "../lib/preview-cache";

const icons = { Vehicles: Rocket, Gear: Shield, Parts: Wrench, World: Globe2 };

export function AssetBrowser() {
  const [section, setSection] = useState<AssetSection>("Vehicles");
  const [entities, setEntities] = useState<ReturnType<typeof buildEntityCatalog>>();
  const [world, setWorld] = useState<CatalogAsset[]>();
  const [error, setError] = useState<string>();
  const [attempt, setAttempt] = useState(0);
  const [query, setQuery] = useState("");
  const [group, setGroup] = useState("");
  const [includeInternal, setIncludeInternal] = useState(false);
  const [selected, setSelected] = useState<CatalogAsset>();
  const [interiors, setInteriors] = useState(false);
  const [livery, setLivery] = useState("");
  const [modelStates, setModelStates] = useState<ModelStateSelection>({});
  const [loadout, setLoadout] = useState<LoadoutOverrides>({});
  const [lighting, setLighting] = useState(defaultLighting);
  const [vehicleScene, setVehicleScene] = useState<VehicleScene>("studio");
  const [locationPath, setLocationPath] = useState("");
  const [panel, setPanel] = useState<"lighting" | "loadout">();
  const [outfitMode, setOutfitMode] = useState(false);
  const [pieces, setPieces] = useState<CatalogAsset[]>([]);
  const [wearer, setWearer] = useState<PreviewWearer>("male");
  const [printDialog, setPrintDialog] = useState(false);
  const [previewCache] = useState(() => new PreviewCache(256 * 1024 * 1024, 4));
  const [settledPreview, setSettledPreview] = useState<symbol>();
  const isWorld = section === "World";
  const isGear = section === "Gear";
  const isVehicles = section === "Vehicles";
  const showingOutfit = isGear && outfitMode;
  const catalog = isWorld ? world : entities?.[section];
  const visibleCatalog = useMemo(() => showingOutfit ? catalog?.filter(isWearable) : catalog, [catalog, showingOutfit]);

  useEffect(() => {
    if ((isWorld && world) || (!isWorld && entities)) return;
    let active = true;
    setError(undefined);
    const timer = window.setTimeout(() => {
      const request = isWorld
        ? scanSocpaks().then((rows) => { if (active) setWorld(buildWorldCatalog(rows)); })
        : scanCategories().then((rows) => { if (active) setEntities(buildEntityCatalog(rows)); });
      request.catch((reason) => { if (active) setError(String(reason)); });
    }, 0);
    return () => { active = false; window.clearTimeout(timer); };
  }, [isWorld, entities, world, attempt]);

  const groups = useMemo(() => [...new Set(visibleCatalog?.map((asset) => asset.group))]
    .sort((a, b) => a.localeCompare(b)), [visibleCatalog]);
  const results = useMemo(() => filterAssets(visibleCatalog ?? [], group, query, includeInternal),
    [visibleCatalog, group, query, includeInternal]);
  const vehicleFamilies = useMemo(() => buildVehicleFamilies(entities?.Vehicles ?? []), [entities]);
  const rows = useMemo(() => isVehicles
    ? searchVehicleFamilies(vehicleFamilies, group, query, includeInternal)
    : results.map((asset) => ({
      id: asset.id, name: asset.name, group: asset.group, matches: [asset], versionCount: 1,
    })), [isVehicles, vehicleFamilies, group, query, includeInternal, results]);
  const selectedFamily = isVehicles && selected
    ? vehicleFamilies.find(({ versions }) => versions.some((asset) => asset.id === selected.id))
    : undefined;
  const availableVersions = selectedFamily?.versions.filter((asset) => includeInternal || !asset.internal) ?? [];
  const undersuitGroup = groups.find((name) => name.toLowerCase() === "char_armor_undersuit");
  const needsUndersuit = showingOutfit && undersuitGroup
    && !pieces.some((piece) => piece.group === undersuitGroup)
    && pieces.some((piece) => /^char_armor_/i.test(piece.group));
  const preview = useMemo(() => ({
    livery: livery || undefined,
    wearer: selected && isWearable(selected) ? wearer : undefined,
    modelStates,
    loadout,
  }), [selected, livery, wearer, modelStates, loadout]);
  const loadModel = useMemo(() => {
    if (showingOutfit) return pieces.length ? () => previewOutfit(wearer, pieces.map((piece) => piece.id)) : undefined;
    if (!selected) return undefined;
    return () => previewAsset({ kind: selected.kind, id: selected.id }, interiors, preview);
  }, [selected, interiors, preview, showingOutfit, pieces, wearer]);
  const vehiclePreview = useMemo(() => {
    if (section !== "Vehicles" || !selected) return undefined;
    const source = { kind: selected.kind, id: selected.id };
    const key = JSON.stringify([
      source, interiors, preview.livery,
      Object.entries(preview.modelStates).sort(),
      Object.entries(preview.loadout).sort(),
    ]);
    const token = Symbol();
    return {
      token,
      loadQuick: () => previewAsset(source, interiors, preview, "quick"),
      getCachedModel: () => previewCache.get(key),
      onSettled: (buffer?: ArrayBuffer) => {
        if (buffer) previewCache.set(key, buffer);
        setSettledPreview(token);
      },
    };
  }, [section, selected, interiors, preview, previewCache]);
  const Icon = icons[section];

  function selectSection(next: AssetSection) {
    if (next === section) return;
    setSection(next);
    setQuery("");
    setGroup("");
    setSelected(undefined);
    setInteriors(false);
    setLivery("");
    setModelStates({});
    setLoadout({});
    setPanel(undefined);
    setError(undefined);
  }

  function selectAsset(asset: CatalogAsset) {
    if (showingOutfit) {
      setPieces((previous) => equipWearable(previous, asset));
    } else if (selected?.id !== asset.id) {
      setSelected(asset);
      setInteriors(false);
      setLivery("");
      setModelStates({});
      setLoadout({});
    }
  }

  function toggleInternalVariants(checked: boolean) {
    setIncludeInternal(checked);
    if (checked || !isVehicles || !selected?.internal) return;
    const publicVersion = selectedFamily?.versions.find((asset) => !asset.internal);
    if (publicVersion) selectAsset(publicVersion);
    else setSelected(undefined);
  }

  function chooseModelState(id: string, value: boolean | undefined) {
    setModelStates((previous) => {
      const next = { ...previous };
      if (value === undefined) delete next[id];
      else next[id] = value;
      return next;
    });
  }

  function chooseGearView(outfit: boolean) {
    if (outfit === outfitMode) return;
    setGroup("");
    setOutfitMode(outfit);
    if (outfit && selected && pieces.length === 0) setPieces(equipWearable([], selected));
  }

  return (
    <section aria-label="Asset Browser" className="flex min-h-0 flex-1 flex-col bg-bg">
      <header className="border-b border-border px-5 pt-4">
        <h1 className="text-xl font-semibold tracking-tight">Asset Browser</h1>
        <nav aria-label="Asset categories" className="mt-3 flex gap-4">
          {sections.map((name) => {
            const CategoryIcon = icons[name];
            return (
              <button type="button" key={name} aria-pressed={section === name} onClick={() => selectSection(name)}
                className={`flex cursor-pointer items-center gap-2 border-b-2 px-2 pb-2.5 text-sm font-medium ${section === name ? "border-primary text-text" : "border-transparent text-text-sub hover:text-text"}`}>
                <CategoryIcon size={16} />{name}
              </button>
            );
          })}
        </nav>
      </header>
      <div className="flex min-h-0 flex-1">
        <div className="flex w-[clamp(220px,31%,360px)] shrink-0 flex-col border-r border-border bg-bg-alt">
          <div className="space-y-2.5 border-b border-border p-3">
            <label className="flex items-center gap-2 rounded-md border border-border bg-bg px-2.5 focus-within:border-ring">
              <Search size={16} className="shrink-0 text-text-dim" />
              <input aria-label={`Search ${section.toLowerCase()}`} type="search" value={query}
                onChange={(event) => setQuery(event.target.value)} placeholder={`Search ${section.toLowerCase()}`}
                className="w-full py-2 text-sm outline-none" />
            </label>
            <select aria-label="Filter by type" value={group} onChange={(event) => setGroup(event.target.value)}
              className="w-full rounded-md border border-border bg-bg px-2.5 py-2 text-sm">
              <option value="">All types</option>
              {groups.map((name) => <option key={name} value={name}>{name}</option>)}
            </select>
            {!isWorld && (
              <label className="flex items-center gap-2 text-sm text-text-sub">
                <input type="checkbox" checked={includeInternal} onChange={(event) => toggleInternalVariants(event.target.checked)} />
                Include internal variants
              </label>
            )}
          </div>
          {catalog ? (
            <>
              <p role="status" className="px-3 py-2 text-xs text-text-sub">
                {rows.length.toLocaleString()} {isVehicles
                  ? rows.length === 1 ? "vehicle family" : "vehicle families"
                  : rows.length === 1 ? "asset" : "assets"}
              </p>
              <VirtualizedSearchList key={JSON.stringify([section, group, query, includeInternal, showingOutfit])}
                items={rows} rowHeight={56} getKey={(row) => row.id} renderRow={(row) => {
                  const asset = row.matches.find((item) => item.id === selected?.id) ?? row.matches[0];
                  return (
                    <div className="h-full px-2 pb-1">
                      <button type="button" aria-pressed={isVehicles ? selectedFamily?.id === row.id
                        : showingOutfit ? pieces.some((piece) => piece.id === asset.id) : selected?.id === asset.id}
                        title={isVehicles ? row.name : asset.path || asset.detail} onClick={() => selectAsset(asset)}
                        className="flex h-full w-full cursor-pointer items-center gap-2.5 rounded-md px-2.5 text-left text-text-sub hover:bg-surface hover:text-text aria-pressed:bg-primary/15 aria-pressed:text-text">
                        <Icon size={16} className="shrink-0" />
                        <span className="min-w-0">
                          <span className="block truncate text-sm font-medium">{row.name}</span>
                          <span className="block truncate text-xs text-text-sub">
                            {row.group}{isWorld && ` · ${asset.detail}`}{row.versionCount > 1 && ` · ${row.versionCount} versions`}
                          </span>
                        </span>
                      </button>
                    </div>
                  );
                }} />
            </>
          ) : (
            <div role="status" className="px-3 py-4 text-sm text-text-sub">
              {error ? <><p className="break-words text-danger">{error}</p>
                <button type="button" className="mt-2 cursor-pointer text-primary" onClick={() => setAttempt(attempt + 1)}>Retry</button></>
                : "Loading assets…"}
            </div>
          )}
        </div>
        <div className="flex min-w-0 flex-1 flex-col">
          {(isGear || selected) && (
            <header className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-2.5">
              <div className="min-w-0 flex-1 basis-40">
                <h2 className="truncate text-base font-semibold">{showingOutfit ? "Character outfit" : selected?.name ?? "Gear preview"}</h2>
                {!showingOutfit && selected && (
                  <p className="truncate font-mono text-xs text-text-sub" title={selected.path || selected.detail}>
                    {selected.kind === "socpak" ? selected.path : selected.detail}
                  </p>
                )}
              </div>
              {isVehicles && selected && (
                <div className="flex min-w-0 flex-wrap items-center gap-3">
                  {availableVersions.length > 1 && (
                    <label className="flex min-w-0 items-center gap-2 text-sm text-text-sub">
                      Version
                      <select aria-label="Vehicle version" value={selected.id}
                        className="max-w-56 min-w-0 rounded-md border border-border bg-bg px-2 py-1.5 text-text"
                        onChange={(event) => {
                          const version = availableVersions.find((asset) => asset.id === event.target.value);
                          if (version) selectAsset(version);
                        }}>
                        {availableVersions.map((version) => (
                          <option key={version.id} value={version.id}>{vehicleVersionLabel(version, availableVersions)}</option>
                        ))}
                      </select>
                    </label>
                  )}
                  <label className="flex items-center gap-2 text-sm text-text-sub">
                    Scene
                    <select value={vehicleScene} onChange={(event) => setVehicleScene(event.target.value as VehicleScene)}
                      className="rounded-md border border-border bg-bg px-2 py-1.5 text-text">
                      <option value="studio">Studio</option>
                      <option value="daymar">Daymar</option>
                    </select>
                  </label>
                  <button type="button" aria-expanded={panel === "lighting"} onClick={() => setPanel(panel === "lighting" ? undefined : "lighting")}
                    className="flex cursor-pointer items-center gap-1.5 rounded-md border border-border px-2.5 py-1.5 text-sm hover:bg-surface aria-expanded:border-primary">
                    <Sun size={15} /> Lighting
                  </button>
                  <button type="button" aria-expanded={panel === "loadout"} onClick={() => setPanel(panel === "loadout" ? undefined : "loadout")}
                    className="flex cursor-pointer items-center gap-1.5 rounded-md border border-border px-2.5 py-1.5 text-sm hover:bg-surface aria-expanded:border-primary">
                    <Wrench size={15} /> Loadout
                  </button>
                  <label className="flex items-center gap-2 text-sm text-text-sub">
                    <input type="checkbox" checked={interiors} onChange={(event) => setInteriors(event.target.checked)} />
                    Include interiors
                  </label>
                  <button type="button" onClick={() => setPrintDialog(true)}
                    className="flex cursor-pointer items-center gap-2 rounded-md border border-border px-3 py-1.5 text-sm hover:bg-surface">
                    <Download size={16} /> Export 3MF
                  </button>
                </div>
              )}
              {isGear && (
                <div className="flex flex-wrap items-center gap-3">
                  <div role="group" aria-label="Gear preview mode" className="flex rounded-md border border-border">
                    {["Item", "Outfit"].map((mode) => (
                      <button type="button" key={mode} aria-pressed={outfitMode === (mode === "Outfit")}
                        onClick={() => chooseGearView(mode === "Outfit")}
                        className="cursor-pointer rounded px-3 py-1.5 text-sm text-text-sub hover:text-text aria-pressed:bg-primary/15 aria-pressed:text-text">{mode}</button>
                    ))}
                  </div>
                  {(showingOutfit || (selected && isWearable(selected))) &&
                    <WearerPicker wearer={wearer} onChange={setWearer} />}
                </div>
              )}
              {selected && !isVehicles && !showingOutfit && (
                <button type="button" onClick={() => setPrintDialog(true)}
                  className="flex cursor-pointer items-center gap-2 rounded-md border border-border px-3 py-1.5 text-sm hover:bg-surface">
                  <Download size={16} /> Export 3MF
                </button>
              )}
            </header>
          )}
          {isVehicles && selected && vehicleScene === "daymar" && (
            <VehicleSceneControls locationPath={locationPath} onChange={setLocationPath} />
          )}
          {isVehicles && selected && panel === "lighting" && <LightingControls value={lighting} onChange={setLighting} showGrid={vehicleScene === "studio"} />}
          {section === "Vehicles" && selected && panel === "loadout" && <LoadoutControls key={`loadout-${selected.id}`} id={selected.id} value={loadout} onChange={setLoadout} />}
          {section === "Vehicles" && selected && (
            <ModelStatePicker key={`states-${selected.id}`} id={selected.id} selected={modelStates} onChange={chooseModelState} />
          )}
          {showingOutfit && <OutfitPieces pieces={pieces} onRemove={(id) => setPieces((items) => items.filter((item) => item.id !== id))} />}
          {needsUndersuit && (
            <div className="border-b border-border px-4 py-2 text-sm text-text-sub">
              <button type="button" className="cursor-pointer text-primary hover:underline"
                onClick={() => { setGroup(undersuitGroup); setQuery(""); }}>Choose an undersuit</button>
              <span> to attach armor to the character.</span>
            </div>
          )}
          {loadModel ? (
              <div className="relative min-h-0 flex-1 bg-bg-deep">
                <GeometryPreview key={showingOutfit ? `outfit-${wearer}` : selected?.id} loadModel={loadModel}
                  loadQuick={vehiclePreview?.loadQuick} getCachedModel={vehiclePreview?.getCachedModel}
                  onSettled={vehiclePreview?.onSettled}
                  studio retainView={showingOutfit || section === "Vehicles"} frontView={showingOutfit}
                  lighting={isVehicles ? lighting : undefined} vehicleScene={isVehicles ? vehicleScene : undefined}
                  locationPath={isVehicles ? locationPath : undefined} />
              </div>
          ) : (
            <div className="flex flex-1 flex-col items-center justify-center gap-3 bg-bg-deep text-text-sub">
              <Box size={38} strokeWidth={1.25} className="text-primary" />
              <p className="text-sm">{showingOutfit ? "Select armor or clothing to equip it." : "Select an asset to view its model."}</p>
            </div>
          )}
          {section === "Vehicles" && selected && (
            <LiveryGallery key={`paint-${selected.id}`} id={selected.id} value={livery} onChange={setLivery}
              thumbnailsReady={vehiclePreview?.token === settledPreview} />
          )}
        </div>
      </div>
      {printDialog && selected && (
        <PrintExportDialog asset={selected} interiors={interiors}
          preview={preview}
          onClose={() => setPrintDialog(false)} />
      )}
    </section>
  );
}
