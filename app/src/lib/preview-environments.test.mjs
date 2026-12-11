import assert from "node:assert/strict";
import { test } from "node:test";
import { Box3, BoxGeometry, DirectionalLight, Group, Mesh, PlaneGeometry, Scene, Vector3 } from "three";
import { arrangeDaymar, createPreviewLocation } from "./preview-environments.ts";

test("keeps the staging area clear of overlapping location geometry", () => {
  const model = new Group();
  const floor = new Mesh(new PlaneGeometry(50, 50).rotateX(-Math.PI / 2));
  floor.position.set(200, 40, -30);
  model.add(floor);
  const location = createPreviewLocation(model, new Box3().setFromObject(model));
  const vehicle = new Box3(new Vector3(2, 3, 0), new Vector3(6, 5, 8));
  const terrain = new Mesh();
  const sun = new DirectionalLight();

  arrangeDaymar(new Scene(), terrain, sun, vehicle, location);

  assert.equal(model.position.x, -227);
  assert.equal(model.position.y, -37);
  assert.deepEqual(model.scale.toArray(), [1, 1, 1]);
  assert.equal(terrain.visible, true);
  assert.ok(location.clip.distanceToPoint(vehicle.min) < 0);
  assert.ok(location.clip.distanceToPoint(new Vector3(-3, 0, 0)) > 0);
  assert.equal(floor.receiveShadow, true);
  assert.deepEqual(sun.target.position.toArray(), [4, 4, 4]);
});

test("keeps procedural terrain when a location only supplies small props", () => {
  const prop = new Mesh(new BoxGeometry(2, 2, 2));
  prop.position.set(400, 20, 0);
  const distantProp = new Mesh(new BoxGeometry(1, 1, 1));
  distantProp.position.set(-400, 0, 0);
  const model = new Group().add(new Group().add(prop), new Group().add(distantProp));
  const location = createPreviewLocation(model, new Box3().setFromObject(model));
  const vehicle = new Box3(new Vector3(-2, 2, -3), new Vector3(2, 4, 3));
  const terrain = new Mesh();

  arrangeDaymar(new Scene(), terrain, new DirectionalLight(), vehicle, location);

  assert.equal(terrain.visible, true);
  assert.equal(terrain.position.y, 2);
  assert.equal(model.position.x, -405.5);
  assert.equal(model.position.y, -17);
  assert.ok(Math.abs(model.position.z + 1.8) < 1e-8);
});