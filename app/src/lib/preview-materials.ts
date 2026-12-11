import { Color, Mesh, MeshStandardMaterial, SkinnedMesh, Texture, type BufferGeometry, type Material, type Object3D } from "three";

function applyPaintFinish(material: MeshStandardMaterial) {
  if (material.userData.previewPaintFinish) return;
  const semantic = material.userData.semantic;
  const layer = semantic?.layer_manifest?.[0];
  const substrate = layer?.layer_snapshot;
  const palette = semantic?.palette;
  const specular = palette?.resolved_finish?.specular;
  const diffuse = palette?.resolved_color;
  // The glTF exporter takes the maximum metalness across every layer.
  // Without the Star Engine wear mask, shade the visible base coat.
  if (typeof substrate?.metallic === "number") material.metalness = substrate.metallic;
  const gloss = palette?.resolved_finish?.glossiness;
  const baseShininess = substrate?.shininess;
  if (!material.roughnessMap && (typeof gloss === "number" || typeof baseShininess === "number")) {
    // GlossMult scales the coating's smoothness before conversion to glTF roughness.
    const smoothness = (gloss ?? 1) * (layer?.gloss_mult ?? 1) * ((baseShininess ?? 255) / 255);
    material.roughness = Math.sqrt(1 - Math.min(1, Math.max(0, smoothness)));
  }
  if (!specular || !diffuse) return;
  const maxSpecular = Math.max(...specular);
  if (maxSpecular <= 0.25) material.metalness = 0;

  // The exporter preserves the original linear endpoints. This is the same
  // chromatic separation test used by the Blender HardSurface preview.
  if (maxSpecular - Math.min(...specular) < 0.10
    || Math.hypot(specular[0] - diffuse[0], specular[1] - diffuse[1], specular[2] - diffuse[2]) < 0.12) return;

  const facing = new Color(specular[0], specular[1], specular[2]);
  const grazing = new Color(diffuse[0], diffuse[1], diffuse[2]);
  if (maxSpecular > 0.25) material.metalness = 1;
  material.onBeforeCompile = (shader) => {
    shader.uniforms.sbPaintFacing = { value: facing };
    shader.uniforms.sbPaintGrazing = { value: grazing };
    shader.fragmentShader = `
      uniform vec3 sbPaintFacing;
      uniform vec3 sbPaintGrazing;
      ${shader.fragmentShader.replace("#include <normal_fragment_maps>", `
        #include <normal_fragment_maps>
        vec3 sbView = isOrthographic ? vec3(0.0, 0.0, 1.0) : normalize(vViewPosition);
        float sbFace = abs(dot(normal, sbView));
        float sbGrazing = 1.0 - smoothstep(0.06, 0.70, sbFace);
        diffuseColor.rgb = mix(sbPaintFacing, sbPaintGrazing, sbGrazing);
      `)}
    `;
  };
  material.customProgramCacheKey = () => "starbreaker-paint-finish";
  material.userData.previewPaintFinish = true;
  material.needsUpdate = true;
}

export function applyPreviewMaterials(model: Object3D) {
  model.traverse((object) => {
    if (!(object instanceof Mesh)) return;
    const materials = Array.isArray(object.material) ? object.material : [object.material];
    for (const material of materials) {
      const semantic = material.userData.semantic;
      const flags = semantic?.decoded_string_gen_mask;
      // glTF multiplies base color by COLOR_0. HardSurface and legacy Illum
      // damage surfaces use the stream for shader controls such as wear.
      // Keep authored vertex tint on decals and ordinary Illum materials.
      const usesDamageControls = semantic?.shader_family === "Illum" && !semantic.is_decal
        && flags?.tokens?.some((token: string) => token.toUpperCase() === "USE_DAMAGE_MAP");
      if (semantic?.shader_family === "HardSurface" || usesDamageControls || flags?.has_vertex_colors === false) {
        material.vertexColors = false;
      }
      if (semantic?.shader_family === "HardSurface" && material instanceof MeshStandardMaterial) {
        applyPaintFinish(material);
      } else if (semantic?.shader_family === "Illum" && material instanceof MeshStandardMaterial
        && !material.roughnessMap && typeof material.userData.shininess === "number") {
        // Legacy Shininess stores smoothness in byte units.
        material.roughness = Math.sqrt(1 - Math.min(1, Math.max(0, material.userData.shininess / 255)));
      }
    }
  });
}

export function disposeModel(model: Object3D) {
  const geometries = new Set<BufferGeometry>();
  const materials = new Set<Material>();
  const textures = new Set<Texture>();
  model.traverse((node) => {
    if (node instanceof Mesh) {
      geometries.add(node.geometry);
      for (const material of [node.material].flat()) materials.add(material);
    }
    if (node instanceof SkinnedMesh) node.skeleton.dispose();
  });
  for (const material of materials) {
    for (const value of Object.values(material)) {
      if (value instanceof Texture) textures.add(value);
    }
    material.dispose();
  }
  for (const geometry of geometries) geometry.dispose();
  const bitmaps = new Set<ImageBitmap>();
  for (const texture of textures) {
    if (texture.image instanceof ImageBitmap) bitmaps.add(texture.image);
    texture.dispose();
  }
  for (const bitmap of bitmaps) bitmap.close();
}
