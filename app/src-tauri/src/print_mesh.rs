//! Flatten StarBreaker GLB scenes into scaled meshes and package them as 3MF.

use std::collections::HashMap;
use std::io::{Seek, Write};

use glam::{Mat4, Vec3};
use serde::Serialize;
use zip::{ZipWriter, write::SimpleFileOptions};

use crate::error::AppError;
use crate::print_preparation::PrintPreparation;

const CONTENT_TYPES: &str = r#"<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>
</Types>"#;
const RELATIONSHIPS: &str = r#"<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rel0" Target="/3D/3dmodel.model" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/>
</Relationships>"#;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PrintSummary {
    pub dimensions_mm: [f32; 3],
    pub triangles: usize,
    pub needs_repair: bool,
    pub prepared: bool,
}

#[derive(Default)]
pub(crate) struct PrintMesh {
    pub(crate) vertices: Vec<Vec3>,
    pub(crate) triangles: Vec<[u32; 3]>,
}

fn invalid(message: impl Into<String>) -> AppError {
    AppError::Internal(message.into())
}

pub fn validate_size(longest_mm: f32) -> Result<(), AppError> {
    if longest_mm.is_finite() && (0.1..=10_000.0).contains(&longest_mm) {
        Ok(())
    } else {
        Err(invalid("The longest side must be between 0.1 and 10,000 mm"))
    }
}

pub fn write_glb_3mf(
    output: impl Write + Seek,
    glb: &[u8],
    longest_mm: f32,
    preparation: Option<&PrintPreparation>,
) -> Result<PrintSummary, AppError> {
    validate_size(longest_mm)?;
    let glb = gltf::Gltf::from_slice(glb).map_err(|e| invalid(format!("Cannot read the asset mesh: {e}")))?;
    let mesh = mesh_from_glb(glb)?;
    let (mut mesh, mut summary) = normalize_mesh(mesh, longest_mm)?;
    if let Some(preparation) = preparation {
        (mesh, summary) = normalize_mesh(preparation.prepare(&mesh)?, longest_mm)?;
        summary.prepared = true;
    }

    let mut archive = ZipWriter::new(output);
    let options = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
    let zip_error = |e: zip::result::ZipError| invalid(format!("Cannot write 3MF archive: {e}"));
    for (name, contents) in [("[Content_Types].xml", CONTENT_TYPES), ("_rels/.rels", RELATIONSHIPS)] {
        archive.start_file(name, options).map_err(zip_error)?;
        archive.write_all(contents.as_bytes())?;
    }
    archive.start_file("3D/3dmodel.model", options).map_err(zip_error)?;
    // Bambu Studio and some other slicers only import the model object type.
    // Surface defects are reported separately so these meshes can be repaired in the slicer.
    writeln!(archive, r#"<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">
<resources><object id="1" type="model"><mesh><vertices>"#)?;
    for vertex in &mesh.vertices {
        let [x, y, z] = vertex.to_array();
        writeln!(archive, r#"<vertex x="{x:.6}" y="{y:.6}" z="{z:.6}"/>"#)?;
    }
    archive.write_all(b"</vertices><triangles>\n")?;
    for &[a, b, c] in &mesh.triangles {
        writeln!(archive, r#"<triangle v1="{a}" v2="{b}" v3="{c}"/>"#)?;
    }
    archive.write_all(b"</triangles></mesh></object></resources><build><item objectid=\"1\"/></build></model>\n")?;
    archive.finish().map_err(zip_error)?;
    Ok(summary)
}

fn mesh_from_glb(gltf: gltf::Gltf) -> Result<PrintMesh, AppError> {
    let blob = gltf.blob.as_deref().ok_or_else(|| invalid("The asset has no embedded mesh data"))?;
    let buffer = |b: gltf::Buffer| match b.source() {
        gltf::buffer::Source::Bin => Some(blob),
        gltf::buffer::Source::Uri(_) => None,
    };
    let scene = gltf.default_scene().or_else(|| gltf.scenes().next())
        .ok_or_else(|| invalid("The asset has no 3D scene"))?;
    let mut nodes = Vec::new();
    let mut world = vec![None; gltf.nodes().len()];
    let mut pending: Vec<_> = scene.nodes().map(|node| (node, Mat4::IDENTITY)).collect();
    while let Some((node, parent)) = pending.pop() {
        let transform = parent * Mat4::from_cols_array_2d(&node.transform().matrix());
        world[node.index()] = Some(transform);
        pending.extend(node.children().map(|child| (child, transform)));
        if node.mesh().is_some() {
            nodes.push((node, transform));
        }
    }

    let mut output = PrintMesh::default();
    for (node, transform) in nodes {
        let skin = node.skin().map(|skin| {
            let inverse_binds = skin.reader(buffer).read_inverse_bind_matrices()
                .into_iter().flatten().collect::<Vec<_>>();
            skin.joints().enumerate().map(|(index, joint)| {
                let joint_world = world[joint.index()].ok_or_else(|| invalid("A mesh joint is missing from the scene"))?;
                let inverse_bind = inverse_binds.get(index).map_or(Mat4::IDENTITY, Mat4::from_cols_array_2d);
                Ok(joint_world * inverse_bind)
            }).collect::<Result<Vec<_>, AppError>>()
        }).transpose()?;
        for primitive in node.mesh().into_iter().flat_map(|mesh| mesh.primitives()) {
            if primitive.mode() != gltf::mesh::Mode::Triangles || is_render_only(&primitive.material()) {
                continue;
            }
            let reader = primitive.reader(buffer);
            let Some(positions) = reader.read_positions() else { continue };
            let mut positions: Vec<_> = positions.map(Vec3::from_array).collect();
            if let Some(skin) = &skin {
                let mut posed = vec![(Vec3::ZERO, 0.0); positions.len()];
                for set in 0.. {
                    let (Some(joints), Some(weights)) = (reader.read_joints(set), reader.read_weights(set)) else { break };
                    for ((position, (point, total)), (joints, weights)) in positions.iter()
                        .zip(&mut posed).zip(joints.into_u16().zip(weights.into_f32()))
                    {
                        for (joint, weight) in joints.into_iter().zip(weights).filter(|(_, weight)| *weight > 0.0) {
                            let joint = skin.get(joint as usize).ok_or_else(|| invalid("Invalid vertex joint index"))?;
                            *point += joint.transform_point3(*position) * weight;
                            *total += weight;
                        }
                    }
                }
                for (position, (point, total)) in positions.iter_mut().zip(posed) {
                    *position = if total > 0.0 { point / total } else { transform.transform_point3(*position) };
                }
            } else {
                positions.iter_mut().for_each(|position| *position = transform.transform_point3(*position));
            }
            let indices = reader.read_indices().map_or_else(
                || (0..positions.len() as u32).collect::<Vec<_>>(),
                |indices| indices.into_u32().collect(),
            );
            output.append(&positions, &indices, transform.determinant() < 0.0)?;
        }
    }
    Ok(output)
}

fn is_render_only(material: &gltf::Material) -> bool {
    let Some(extras) = material.extras() else { return false };
    let Ok(extras) = serde_json::from_str::<serde_json::Value>(extras.get()) else { return false };
    ["is_hidden", "is_decal"].iter().any(|key| extras["semantic"][key].as_bool() == Some(true))
}

impl PrintMesh {
    fn append(&mut self, positions: &[Vec3], indices: &[u32], mirrored: bool) -> Result<(), AppError> {
        if indices.len() % 3 != 0 {
            return Err(invalid("The mesh has an incomplete triangle"));
        }
        let mut remap = vec![None; positions.len()];
        for &[a, b, c] in indices.as_chunks::<3>().0 {
            let mut triangle = [0; 3];
            for (target, index) in triangle.iter_mut().zip([a, b, c]) {
                let index = index as usize;
                let point = positions.get(index).filter(|point| point.is_finite())
                    .ok_or_else(|| invalid("The mesh has an invalid vertex"))?;
                *target = *remap[index].get_or_insert_with(|| {
                    let target = self.vertices.len() as u32;
                    // Rotate glTF's Y-up coordinate system to 3MF's Z-up.
                    self.vertices.push(Vec3::new(point.x, -point.z, point.y));
                    target
                });
            }
            if mirrored {
                triangle.swap(1, 2);
            }
            self.triangles.push(triangle);
        }
        Ok(())
    }
}

pub(crate) fn normalize_mesh(input: PrintMesh, longest_mm: f32) -> Result<(PrintMesh, PrintSummary), AppError> {
    let (min, max) = input.vertices.iter().copied().fold(
        (Vec3::splat(f32::INFINITY), Vec3::splat(f32::NEG_INFINITY)),
        |(min, max), vertex| (min.min(vertex), max.max(vertex)),
    );
    let extent = max - min;
    let longest = extent.max_element();
    if !longest.is_finite() || longest <= 0.0 {
        return Err(invalid("This asset has no printable triangles"));
    }
    let mut mesh = PrintMesh::default();
    let mut welded = HashMap::new();
    let mut remap = Vec::with_capacity(input.vertices.len());
    for vertex in input.vertices {
        let scaled = ((vertex - min) / longest) * longest_mm;
        // Weld seams at the precision written to the 3MF coordinates.
        let key = scaled.to_array().map(|axis| (f64::from(axis) * 1_000_000.0).round() as i64);
        remap.push(*welded.entry(key).or_insert_with(|| {
            let index = mesh.vertices.len() as u32;
            mesh.vertices.push(scaled);
            index
        }));
    }
    for triangle in input.triangles {
        let [a, b, c] = triangle.map(|index| remap[index as usize]);
        let [pa, pb, pc] = [a, b, c].map(|index| mesh.vertices[index as usize]);
        if (pb - pa).cross(pc - pa).length_squared() > 0.0 {
            mesh.triangles.push([a, b, c]);
        }
    }
    if mesh.triangles.is_empty() || mesh.triangles.len() >= i32::MAX as usize || mesh.vertices.len() >= i32::MAX as usize {
        return Err(invalid("The mesh has no printable triangles or exceeds the 3MF size limit"));
    }
    let mut edges = HashMap::<(u32, u32), (u32, u32)>::new();
    for &[a, b, c] in &mesh.triangles {
        for (start, end) in [(a, b), (b, c), (c, a)] {
            let (forward, backward) = edges.entry((start.min(end), start.max(end))).or_default();
            if start < end { *forward += 1 } else { *backward += 1 }
        }
    }
    let needs_repair = edges.values().any(|&counts| counts != (1, 1));
    let summary = PrintSummary {
        triangles: mesh.triangles.len(),
        dimensions_mm: ((extent / longest) * longest_mm).to_array(),
        needs_repair,
        prepared: false,
    };
    Ok((mesh, summary))
}

#[cfg(test)]
mod tests {
    use std::borrow::Cow;
    use std::io::{Cursor, Read};

    use super::*;

    #[test]
    fn writes_a_mirrored_glb_scene_as_a_scaled_3mf_solid() {
        let vertices = [[0.0_f32, 0.0, 0.0], [3.0, 0.0, 0.0], [0.0, 2.0, 0.0], [0.0, 0.0, 1.0]];
        let indices = [0_u16, 2, 1, 0, 1, 3, 1, 2, 3, 2, 0, 3];
        let mut bytes: Vec<_> = vertices.into_iter().flatten().flat_map(f32::to_le_bytes).collect();
        bytes.extend(indices.into_iter().flat_map(u16::to_le_bytes));
        let json = br#"{
          "asset":{"version":"2.0"},
          "scene":0,"scenes":[{"nodes":[0]}],
          "nodes":[{"translation":[50,0,0],"children":[1]},{"mesh":0,"scale":[-1,1,1]}],
          "meshes":[{"primitives":[{"attributes":{"POSITION":0},"indices":1}]}],
          "buffers":[{"byteLength":72}],
          "bufferViews":[{"buffer":0,"byteOffset":0,"byteLength":48},{"buffer":0,"byteOffset":48,"byteLength":24}],
          "accessors":[
            {"bufferView":0,"componentType":5126,"count":4,"type":"VEC3","min":[0,0,0],"max":[3,2,1]},
            {"bufferView":1,"componentType":5123,"count":12,"type":"SCALAR"}
          ]
        }"#;
        let glb = gltf::binary::Glb {
            header: gltf::binary::Header { magic: *b"glTF", version: 2, length: 0 },
            json: Cow::Borrowed(json),
            bin: Some(Cow::Owned(bytes)),
        }.to_vec().unwrap();
        let mut output = Cursor::new(Vec::new());
        let summary = write_glb_3mf(&mut output, &glb, 90.0, None).unwrap();
        assert_eq!(summary.triangles, 4);
        assert_eq!(summary.dimensions_mm, [90.0, 30.0, 60.0]);
        assert!(!summary.needs_repair);

        output.set_position(0);
        let mut archive = zip::ZipArchive::new(output).unwrap();
        assert!(archive.by_name("[Content_Types].xml").is_ok());
        assert!(archive.by_name("_rels/.rels").is_ok());
        let mut xml = String::new();
        archive.by_name("3D/3dmodel.model").unwrap().read_to_string(&mut xml).unwrap();
        assert!(xml.contains(r#"unit="millimeter""#));
        assert!(xml.contains(r#"type="model""#));
        assert!(xml.contains(r#"v1="0" v2="2" v3="1""#));
    }

    #[test]
    fn reports_open_edges_and_removes_degenerate_triangles() {
        let mut mesh = PrintMesh::default();
        mesh.append(&[Vec3::ZERO, Vec3::X, Vec3::Y, Vec3::X], &[0, 1, 2, 0, 1, 3], false).unwrap();
        let (mesh, summary) = normalize_mesh(mesh, 100.0).unwrap();
        assert_eq!(mesh.vertices.len(), 3);
        assert_eq!(summary.triangles, 1);
        assert!(summary.needs_repair);
    }
}
