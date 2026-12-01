import type { AssetSource, CategoryDto, SocpakDto } from "./commands";

export const sections = ["Vehicles", "Gear", "Parts", "World"] as const;
export type AssetSection = typeof sections[number];

export interface CatalogAsset extends AssetSource {
  name: string;
  group: string;
  detail: string;
  path: string;
  internal?: boolean;
  vehicleDefinition?: string;
}

export function isWearable(asset: CatalogAsset) {
  return asset.kind === "entity" && /^char_(armor|clothing)_/i.test(asset.group);
}

export function equipWearable(pieces: CatalogAsset[], asset: CatalogAsset): CatalogAsset[] {
  if (!isWearable(asset) || pieces.some((piece) => piece.id === asset.id)) return pieces;
  return [...pieces.filter((piece) => piece.group !== asset.group), asset];
}

export function buildEntityCatalog(categories: CategoryDto[]) {
  const catalog: Record<Exclude<AssetSection, "World">, CatalogAsset[]> = {
    Vehicles: [], Gear: [], Parts: [],
  };
  for (const category of categories) {
    for (const entity of category.entities) {
      const type = entity.attach_type?.trim();
      const path = entity.source_path ?? "";
      const vehicle = category.name === "Ships" || category.name === "Ground Vehicles";
      const personal = /^(?:char_|fps_|fpsweapon|weaponpersonal)/i.test(type ?? "")
        || /(?:^|[\\/])fps_?weapons?(?:[\\/]|$)/i.test(path);
      if (!vehicle && !type && !personal && category.name !== "Weapons") continue;

      const section = vehicle ? "Vehicles" : personal ? "Gear" : "Parts";
      const recordName = entity.name.replace(/^EntityClassDefinition\./, "");
      const localizedName = entity.display_name?.trim();
      // Some NPC and showroom records have ReadyToInclude but carry a purpose
      // token in their DataCore identifier.
      const internalVehicle = vehicle && /(?:^|[^a-z0-9])(?:ai|test|display)\d*(?=$|[^a-z0-9])/i.test(recordName);
      catalog[section].push({
        kind: "entity",
        id: entity.id,
        name: localizedName && !/^<=.*=>$/.test(localizedName) ? localizedName : recordName,
        group: vehicle ? category.name : type || category.name,
        detail: recordName,
        path,
        internal: entity.is_npc_or_internal || internalVehicle,
        vehicleDefinition: entity.vehicle_definition || undefined,
      });
    }
  }
  for (const assets of Object.values(catalog)) {
    assets.sort((a, b) => a.name.localeCompare(b.name) || a.detail.localeCompare(b.detail));
  }
  return catalog;
}

export function buildWorldCatalog(containers: SocpakDto[]): CatalogAsset[] {
  return containers.map<CatalogAsset>(({ path, category, subcategory }) => ({
    kind: "socpak",
    id: path,
    name: path.split(/[\\/]/).pop()!.replace(/\.socpak$/i, ""),
    group: category,
    detail: subcategory,
    path,
  })).sort((a, b) => a.name.localeCompare(b.name) || a.path.localeCompare(b.path));
}

export function filterAssets(assets: CatalogAsset[], group: string, search: string, includeInternal = true) {
  const terms = search.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return assets.filter((asset) =>
    (includeInternal || !asset.internal)
    && (!group || asset.group === group)
    && terms.every((term) => [asset.name, asset.detail, asset.group, asset.path, asset.id]
      .some((value) => value.toLowerCase().includes(term))),
  );
}

export interface VehicleFamily {
  id: string;
  name: string;
  group: string;
  versions: CatalogAsset[];
}

export function buildVehicleFamilies(assets: CatalogAsset[]): VehicleFamily[] {
  const families = new Map<string, CatalogAsset[]>();
  for (const asset of assets) {
    const definition = normalizedDefinition(asset);
    const key = definition ? JSON.stringify([asset.group, definition]) : asset.id;
    const versions = families.get(key);
    if (versions) versions.push(asset);
    else families.set(key, [asset]);
  }
  return [...families].map(([id, versions]) => {
    const definition = normalizedDefinition(versions[0]).split("/").pop()?.replace(/\.xml$/, "");
    const isBase = (asset: CatalogAsset) => asset.detail.toLowerCase() === definition;
    versions.sort((a, b) =>
      Number(!!a.internal) - Number(!!b.internal) || Number(isBase(b)) - Number(isBase(a))
      || a.name.localeCompare(b.name) || a.detail.length - b.detail.length || a.detail.localeCompare(b.detail),
    );
    const first = versions[0];
    const namedVersions = versions.filter((asset) => asset.name !== asset.detail);
    const publicNames = namedVersions.filter((asset) => !asset.internal);
    const names = publicNames.length ? publicNames : namedVersions;
    const representative = names[0] ?? first;
    const otherNames = names.slice(1).map((asset) => new Set(asset.name.toLowerCase().split(/\s+/)));
    const sharedWords = representative.name.split(/\s+/).filter((word) =>
      otherNames.every((words) => words.has(word.toLowerCase())));
    const name = isBase(representative) || sharedWords.length < 2 ? representative.name : sharedWords.join(" ");
    return { id, name, group: first.group, versions };
  }).sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

export function searchVehicleFamilies(families: VehicleFamily[], group: string, search: string, includeInternal: boolean) {
  return families.flatMap((family) => {
    if (group && family.group !== group) return [];
    const available = includeInternal ? family.versions : family.versions.filter((asset) => !asset.internal);
    const matches = filterAssets(available, "", search);
    return matches.length ? [{ ...family, matches, versionCount: available.length }] : [];
  });
}

export function vehicleVersionLabel(asset: CatalogAsset, versions: CatalogAsset[]): string {
  const firstWithName = versions.find((version) => version.name === asset.name);
  if (!firstWithName || firstWithName.id === asset.id) return asset.name;
  const base = firstWithName.detail + "_";
  const suffix = asset.detail.toLowerCase().startsWith(base.toLowerCase()) ? asset.detail.slice(base.length) : asset.detail;
  return `${asset.name} · ${suffix.replaceAll("_", " ")}`;
}

function normalizedDefinition(asset: CatalogAsset) {
  return asset.vehicleDefinition?.trim().replaceAll("\\", "/").toLowerCase() ?? "";
}
