import assert from "node:assert/strict";
import { test } from "node:test";
import { buildEntityCatalog, buildVehicleFamilies, searchVehicleFamilies, vehicleVersionLabel } from "./asset-catalog.ts";

function vehicle(id, name, definition, internal = false) {
  return {
    id, name: "EntityClassDefinition." + id, display_name: name,
    vehicle_definition: definition, is_npc_or_internal: internal,
  };
}

function families(ships, ground = []) {
  return buildVehicleFamilies(buildEntityCatalog([
    { name: "Ships", entities: ships }, { name: "Ground Vehicles", entities: ground },
  ]).Vehicles);
}

test("uses authored vehicle definitions and keeps a stable base model", () => {
  const model = "Scripts/Vehicles/acme_arrow.xml";
  const rows = families([
    vehicle("ACME_Arrow_Dusk", "Acme Arrow Dusk", model.toLowerCase()),
    vehicle("ACME_Arrow_Exhibit", "Acme Arrow", model.replaceAll("/", "\\")),
    vehicle("ACME_Arrow", "Acme Arrow", model),
    vehicle("OTHER_Arrow", "Acme Arrow", "Scripts/Vehicles/other_arrow.xml"),
  ], [vehicle("ACME_Cart", "Acme Cart", model)]);
  assert.equal(rows.length, 3);
  const arrow = rows.find((row) => row.versions.length === 3);
  assert.deepEqual(arrow.versions.map((asset) => asset.id), ["ACME_Arrow", "ACME_Arrow_Exhibit", "ACME_Arrow_Dusk"]);
  assert.equal(arrow.name, "Acme Arrow");
  assert.equal(vehicleVersionLabel(arrow.versions[0], arrow.versions), "Acme Arrow");
  assert.equal(vehicleVersionLabel(arrow.versions[1], arrow.versions), "Acme Arrow · Exhibit");
});

test("finds a family by version name or record ID and keeps the matching version first", () => {
  const rows = families([
    vehicle("ACME_Nova_A", "Acme Nova Alpha", "acme_nova.xml"),
    vehicle("ACME_Nova_B", "Acme Nova Beta", "acme_nova.xml"),
    vehicle("ACME_Nova_Hidden", "Acme Nova Internal", "acme_nova.xml", true),
    vehicle("ACME_Prototype", "Acme Prototype", undefined, true),
  ]);
  const [row] = searchVehicleFamilies(rows, "Ships", "Nova beta", false);
  assert.equal(row.name, "Acme Nova");
  assert.deepEqual(row.matches.map((asset) => asset.id), ["ACME_Nova_B"]);
  assert.equal(row.versionCount, 2);
  assert.deepEqual(searchVehicleFamilies(rows, "", "ACME_Nova_B", false)[0].matches.map((asset) => asset.id), ["ACME_Nova_B"]);
  assert.equal(searchVehicleFamilies(rows, "", "Internal", false).length, 0);
  assert.equal(searchVehicleFamilies(rows, "", "", false).length, 1);
  assert.equal(searchVehicleFamilies(rows, "", "", true).length, 2);
  assert.equal(searchVehicleFamilies(rows, "Ground Vehicles", "", true).length, 0);
});

test("uses a shared model name when variant labels differ in the middle", () => {
  const [family] = families([
    vehicle("ACME_Transport_F3", "Acme F3 Frontier Transport", "acme_transport.xml"),
    vehicle("ACME_Transport_F5", "Acme F5 Frontier Transport", "acme_transport.xml"),
    vehicle("ACME_Transport_F6", null, "acme_transport.xml"),
  ]);
  assert.equal(family.name, "Acme Frontier Transport");
  assert.equal(family.versions.length, 3);
});

test("hides AI, test and showroom display records until internal versions are included", () => {
  const definition = "acme_arrow.xml";
  const [family] = families([
    vehicle("ACME_Arrow", "Acme Arrow", definition),
    vehicle("ACME_Arrow_PU_AI_CIV", "Acme Arrow", definition),
    vehicle("ACME_Arrow_Rack_TEST", "Acme Arrow", definition),
    vehicle("ACME_Arrow_Display", "Acme Arrow", definition),
    vehicle("ACME_Arrow_Sail", "Acme Arrow Sail", definition),
    vehicle("ACME_Arrow_Contest", "Acme Arrow Contest", definition),
    vehicle("ACME_Arrow_Prototype", "Acme Arrow", definition, true),
  ]);
  const [publicRow] = searchVehicleFamilies([family], "", "", false);
  assert.equal(publicRow.versionCount, 3);
  assert.deepEqual(publicRow.matches.map((asset) => asset.id),
    ["ACME_Arrow", "ACME_Arrow_Contest", "ACME_Arrow_Sail"]);
  assert.equal(searchVehicleFamilies([family], "", "", true)[0].versionCount, 7);
});
