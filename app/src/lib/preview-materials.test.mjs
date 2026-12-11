import assert from "node:assert/strict";
import { test } from "node:test";
import { BufferAttribute, BufferGeometry, Mesh, MeshStandardMaterial, Scene } from "three";
import { applyPreviewMaterials } from "./preview-materials.ts";

test("keeps vertex data for the mesh without multiplying HardSurface paint by it", () => {
  const geometry = new BufferGeometry();
  geometry.setAttribute("color", new BufferAttribute(new Uint8Array([0, 0, 255, 127]), 4, true));
  const painted = new MeshStandardMaterial({ vertexColors: true, color: 0xcc4422 });
  painted.userData.semantic = { shader_family: "HardSurface", decoded_string_gen_mask: { has_vertex_colors: true } };
  const decal = new MeshStandardMaterial({ vertexColors: true });
  decal.userData.semantic = { shader_family: "MeshDecal", decoded_string_gen_mask: { has_vertex_colors: true } };
  const glass = new MeshStandardMaterial({ vertexColors: true });
  glass.userData.semantic = { shader_family: "GlassPBR", decoded_string_gen_mask: { has_vertex_colors: false } };
  const unclassified = new MeshStandardMaterial({ vertexColors: true });
  const scene = new Scene().add(new Mesh(geometry, [painted, decal, glass, unclassified]));

  applyPreviewMaterials(scene);

  assert.equal(painted.vertexColors, false);
  assert.equal(painted.color.getHex(), 0xcc4422);
  assert.equal(geometry.getAttribute("color").getW(0), 127 / 255);
  assert.equal(decal.vertexColors, true);
  assert.equal(glass.vertexColors, false);
  assert.equal(unclassified.vertexColors, true);
});

test("uses both authored finish endpoints for angle-shifting HardSurface paint", () => {
  const finish = new MeshStandardMaterial({ color: 0x000000 });
  const neutral = new MeshStandardMaterial({ color: 0xcccccc, metalness: 1, roughness: 0.2 });
  const bareMetal = new MeshStandardMaterial({ metalness: 1, roughness: 0.2 });
  bareMetal.userData.semantic = { shader_family: "HardSurface" };
  finish.userData.semantic = {
    shader_family: "HardSurface",
    palette: { resolved_color: [0.02, 0.01, 0], resolved_finish: { specular: [0.05, 0.5, 0.7], glossiness: 0.8 } },
  };
  neutral.userData.semantic = {
    shader_family: "HardSurface",
    palette: { resolved_color: [0.8, 0.8, 0.8], resolved_finish: { specular: [0.04, 0.04, 0.04], glossiness: 0.75 } },
  };
  applyPreviewMaterials(new Scene().add(new Mesh(new BufferGeometry(), [finish, neutral, bareMetal])));

  const shader = { uniforms: {}, fragmentShader: "#include <normal_fragment_maps>" };
  finish.onBeforeCompile(shader);
  assert.deepEqual(shader.uniforms.sbPaintFacing.value.toArray(), [0.05, 0.5, 0.7]);
  assert.deepEqual(shader.uniforms.sbPaintGrazing.value.toArray(), [0.02, 0.01, 0]);
  assert.match(shader.fragmentShader, /mix\(sbPaintFacing, sbPaintGrazing/);
  assert.equal(finish.metalness, 1);
  assert.equal(finish.roughness, Math.sqrt(1 - 0.8));
  assert.equal(neutral.metalness, 0);
  assert.equal(neutral.roughness, 0.5);
  assert.equal(bareMetal.metalness, 1);
  assert.equal(bareMetal.roughness, 0.2);
});

test("uses the visible HardSurface layer for metalness and combines its gloss with the livery", () => {
  const paint = new MeshStandardMaterial({ metalness: 1, roughness: 0.9 });
  paint.userData.semantic = {
    shader_family: "HardSurface",
    palette: { resolved_color: [0.3, 0.02, 0.02], resolved_finish: { specular: [0.3, 0.32, 0.33], glossiness: 1 } },
    layer_manifest: [
      { gloss_mult: 0.64, layer_snapshot: { metallic: 0, shininess: 255 } },
      { gloss_mult: 0.9, layer_snapshot: { metallic: 1, shininess: 255 } },
    ],
  };
  const trim = new MeshStandardMaterial({ roughness: 1 - 0.84 });
  trim.userData = { shininess: 0.84 * 255, semantic: { shader_family: "Illum" } };

  applyPreviewMaterials(new Scene().add(new Mesh(new BufferGeometry(), [paint, trim])));

  assert.equal(paint.metalness, 0);
  assert.equal(paint.roughness, 0.6);
  assert.ok(Math.abs(trim.roughness - 0.4) < 1e-8);
});

test("keeps Illum damage controls out of the base color while preserving authored vertex tint", () => {
  const geometry = new BufferGeometry();
  geometry.setAttribute("color", new BufferAttribute(new Uint8Array([230, 0, 190, 40]), 4, true));
  const damageMask = new MeshStandardMaterial({ vertexColors: true, color: 0x858585 });
  damageMask.userData.semantic = {
    shader_family: "Illum", is_decal: false,
    decoded_string_gen_mask: { has_vertex_colors: true, tokens: ["VERTCOLORS", "use_damage_map", "BLENDLAYER"] },
  };
  const decal = new MeshStandardMaterial({ vertexColors: true });
  decal.userData.semantic = { ...damageMask.userData.semantic, is_decal: true };
  const painted = new MeshStandardMaterial({ vertexColors: true });
  painted.userData.semantic = {
    shader_family: "Illum", is_decal: false,
    decoded_string_gen_mask: { has_vertex_colors: true, tokens: ["VERTCOLORS"] },
  };
  applyPreviewMaterials(new Scene().add(new Mesh(geometry, [damageMask, decal, painted])));

  assert.equal(damageMask.vertexColors, false);
  assert.equal(damageMask.color.getHex(), 0x858585);
  assert.equal(decal.vertexColors, true);
  assert.equal(painted.vertexColors, true);
  assert.deepEqual([...geometry.getAttribute("color").array], [230, 0, 190, 40]);
});
