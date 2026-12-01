import assert from "node:assert/strict";
import { test } from "node:test";
import { buildEntityCatalog, buildWorldCatalog, equipWearable, filterAssets } from "./asset-catalog.ts";

// Synthetic record names, identifiers, and archive paths for catalog navigation.
const item = (id, attach_type, extra = {}) => ({
  id, name: "EntityClassDefinition." + id, display_name: null, attach_type,
  armor_type: null, is_npc_or_internal: false, ...extra,
});

test("routes vehicles, worn gear, personal weapons and mounted parts by source data", () => {
  const catalog = buildEntityCatalog([
    { name: "Ships", entities: [item("test-hull", "Vehicle")] },
    { name: "Ground Vehicles", entities: [item("test-rover", null)] },
    { name: "Weapons", entities: [item("test-handheld", "WeaponPersonal"), item("test-turret", "WeaponGun")] },
    { name: "Other", entities: [item("test-shirt", "Char_Clothing_Torso_0"), item("test-helmet", "Char_Armor_Helmet"),
      item("test-part", "Cooler", { display_name: "Synthetic Cooler" }), item("test-logic", null),
      item("test-hidden", "Cooler", { is_npc_or_internal: true }),
      item("test-deployable", "FPS_Deployable"),
      item("test-untranslated", "Cooler", { display_name: "<= SYNTHETIC TOKEN =>" })] },
  ]);
  assert.deepEqual(catalog.Vehicles.map(x => x.id), ["test-hull", "test-rover"]);
  assert.deepEqual(catalog.Gear.map(x => x.id).sort(), ["test-deployable", "test-handheld", "test-helmet", "test-shirt"]);
  assert.deepEqual(catalog.Parts.map(x => x.id).sort(), ["test-hidden", "test-part", "test-turret", "test-untranslated"]);
  assert.equal(filterAssets(catalog.Parts, "Cooler", " TEST-PART ")[0].name, "Synthetic Cooler");
  assert.equal(filterAssets(catalog.Parts, "", "sYnThEtIc").length, 1);
  assert.equal(filterAssets(catalog.Parts, "Cooler", "", false).length, 2);
  assert.equal(catalog.Parts.find(x => x.id === "test-untranslated").name, "test-untranslated");
});

test("duplicate world filenames remain independently selectable and searchable by path", () => {
  const paths = ["Data\\TestA\\hall.socpak", "Data/TestB/hall.socpak"];
  const world = buildWorldCatalog(paths.map(path => ({ path, category: "Test group", subcategory: "Test area" })));
  assert.deepEqual(world.map(x => x.name), ["hall", "hall"]);
  assert.equal(filterAssets(world, "Test group", "testb")[0].id, paths[1]);
  assert.equal(filterAssets(world, "Other group", "").length, 0);
});

test("an outfit keeps other slots while swapping a piece variant", () => {
  const catalog = buildEntityCatalog([{ name: "Other", entities: [
    item("test-suit", "Char_Armor_Undersuit"), item("test-a", "Char_Armor_Helmet"),
    item("test-b", "Char_Armor_Helmet"), item("test-weapon", "WeaponPersonal"),
  ] }]);
  const find = (id) => catalog.Gear.find((asset) => asset.id === `test-${id}`);
  let outfit = equipWearable([], find("suit"));
  outfit = equipWearable(outfit, find("a"));
  outfit = equipWearable(outfit, find("b"));
  assert.deepEqual(outfit.map((piece) => piece.id), ["test-suit", "test-b"]);
  assert.equal(equipWearable(outfit, find("b")), outfit);
  assert.equal(equipWearable(outfit, find("weapon")), outfit);
});
