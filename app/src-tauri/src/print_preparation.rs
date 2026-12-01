//! Run Blender's local mesh preparation with a temporary indexed mesh exchange.

use std::fs::File;
use std::io::{BufReader, BufWriter, Read, Write};
use std::path::PathBuf;

use glam::Vec3;

use crate::{
    commands::{blender_for_printing, quiet_command},
    error::AppError,
    print_mesh::PrintMesh,
};

const SCRIPT: &str = include_str!("prepare_print.py");
const MAX_GRID_SPAN: f32 = 1200.0;
const DETAIL_VOXEL_MM: f32 = 0.1;

pub(crate) struct PrintPreparation {
    blender: PathBuf,
    thickness_mm: f32,
    voxel_mm: f32,
}

fn voxel_size_mm(longest_mm: f32, thickness_mm: f32) -> Result<f32, AppError> {
    if !thickness_mm.is_finite() || !(0.2..=10.0).contains(&thickness_mm) {
        return Err(AppError::Internal("Wall thickness must be between 0.2 and 10 mm".into()));
    }
    if thickness_mm > longest_mm {
        return Err(AppError::Internal("Wall thickness must fit within the model size".into()));
    }
    // Use the detail target where possible and sample the wall with at
    // least three cells even when larger models need a coarser grid.
    let minimum_voxel = longest_mm / MAX_GRID_SPAN;
    let maximum_voxel = thickness_mm / 3.0;
    if minimum_voxel > maximum_voxel {
        return Err(AppError::Internal(
            "Increase wall thickness or reduce the longest side to prepare a model this large".into(),
        ));
    }
    Ok(DETAIL_VOXEL_MM.clamp(minimum_voxel, maximum_voxel))
}

impl PrintPreparation {
    pub(crate) fn new(longest_mm: f32, thickness_mm: f32) -> Result<Self, AppError> {
        let voxel_mm = voxel_size_mm(longest_mm, thickness_mm)?;
        let blender = blender_for_printing()
            .ok_or_else(|| AppError::Internal("Blender was not found. Install Blender or switch off Prepare for printing.".into()))?;
        Ok(Self { blender, thickness_mm, voxel_mm })
    }

    pub(crate) fn prepare(&self, mesh: &PrintMesh) -> Result<PrintMesh, AppError> {
        let work = tempfile::tempdir()?;
        let script = work.path().join("prepare_print.py");
        let source = work.path().join("source.mesh");
        let result = work.path().join("prepared.mesh");
        std::fs::write(&script, SCRIPT)?;
        write_mesh(&source, mesh)?;
        let process = quiet_command(&self.blender)
            .args(["--background", "--factory-startup", "--disable-autoexec", "--python-exit-code", "1", "--python"])
            .arg(&script)
            .arg("--")
            .arg(&source)
            .arg(&result)
            .arg(self.thickness_mm.to_string())
            .arg(self.voxel_mm.to_string())
            .output()?;
        if !process.status.success() {
            let stdout = String::from_utf8_lossy(&process.stdout);
            let stderr = String::from_utf8_lossy(&process.stderr);
            let details = stderr.lines().chain(stdout.lines()).find_map(|line| line.strip_prefix("PRINT_PREPARATION_ERROR: "));
            return Err(AppError::Internal(match details {
                Some(details) => format!("Blender could not prepare the mesh: {details}"),
                None => format!("Blender could not prepare the mesh ({})", process.status),
            }));
        }
        read_mesh(&result)
    }
}

fn write_mesh(path: &std::path::Path, mesh: &PrintMesh) -> std::io::Result<()> {
    let mut file = BufWriter::new(File::create(path)?);
    file.write_all(&(mesh.vertices.len() as u32).to_le_bytes())?;
    file.write_all(&(mesh.triangles.len() as u32).to_le_bytes())?;
    for vertex in &mesh.vertices {
        for value in vertex.to_array() {
            file.write_all(&value.to_le_bytes())?;
        }
    }
    for triangle in &mesh.triangles {
        for index in triangle {
            file.write_all(&index.to_le_bytes())?;
        }
    }
    file.flush()
}

fn read_mesh(path: &std::path::Path) -> Result<PrintMesh, AppError> {
    let file = File::open(path)?;
    let size = file.metadata()?.len();
    let mut file = BufReader::new(file);
    let mut read_word = || -> std::io::Result<[u8; 4]> {
        let mut bytes = [0; 4];
        file.read_exact(&mut bytes)?;
        Ok(bytes)
    };
    let vertex_count = u32::from_le_bytes(read_word()?);
    let triangle_count = u32::from_le_bytes(read_word()?);
    if size != 8 + 12 * (u64::from(vertex_count) + u64::from(triangle_count)) || triangle_count == 0 {
        return Err(AppError::Internal("Blender returned an incomplete print mesh".into()));
    }
    let mut vertices = Vec::with_capacity(vertex_count as usize);
    for _ in 0..vertex_count {
        let vertex = Vec3::new(f32::from_le_bytes(read_word()?), f32::from_le_bytes(read_word()?), f32::from_le_bytes(read_word()?));
        if !vertex.is_finite() {
            return Err(AppError::Internal("Blender returned an invalid print vertex".into()));
        }
        vertices.push(vertex);
    }
    let mut triangles = Vec::with_capacity(triangle_count as usize);
    for _ in 0..triangle_count {
        let triangle = [u32::from_le_bytes(read_word()?), u32::from_le_bytes(read_word()?), u32::from_le_bytes(read_word()?)];
        if triangle.iter().any(|&index| index >= vertex_count) {
            return Err(AppError::Internal("Blender returned an invalid print triangle".into()));
        }
        triangles.push(triangle);
    }
    Ok(PrintMesh { vertices, triangles })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn voxel_size_preserves_detail_within_wall_and_grid_limits() {
        assert_eq!(voxel_size_mm(100.0, 0.6).unwrap(), 0.1);
        assert_eq!(voxel_size_mm(100.0, 1.2).unwrap(), 0.1);
        assert_eq!(voxel_size_mm(60.0, 0.2).unwrap(), 0.2 / 3.0);
        assert_eq!(voxel_size_mm(180.0, 0.6).unwrap(), 0.15);
        assert!(voxel_size_mm(300.0, 0.6).is_err());
    }

    #[test]
    fn exchanges_mm_vertices_and_faces_without_changing_axes() {
        let work = tempfile::tempdir().unwrap();
        let path = work.path().join("triangle.mesh");
        let mesh = PrintMesh {
            vertices: vec![Vec3::ZERO, Vec3::Y, Vec3::new(0.25, 2.5, 3.5)],
            triangles: vec![[0, 1, 2]],
        };
        write_mesh(&path, &mesh).unwrap();
        let round_trip = read_mesh(&path).unwrap();
        assert_eq!(round_trip.vertices, mesh.vertices);
        assert_eq!(round_trip.triangles, mesh.triangles);
    }

    #[test]
    #[ignore = "requires a local Blender installation"]
    fn prepares_an_open_surface_as_a_closed_mesh() {
        let mesh = PrintMesh {
            vertices: vec![Vec3::ZERO, Vec3::X * 10.0, Vec3::new(10.0, 10.0, 0.0), Vec3::Y * 10.0],
            triangles: vec![[0, 1, 2], [0, 2, 3]],
        };
        let prepared = PrintPreparation::new(10.0, 0.6).unwrap().prepare(&mesh).unwrap();
        let (_, summary) = crate::print_mesh::normalize_mesh(prepared, 10.0).unwrap();
        assert!(!summary.needs_repair);
        assert!(summary.dimensions_mm[2] > 0.0);
    }

    #[test]
    #[ignore = "requires a local Blender installation"]
    fn thickening_an_open_panel_preserves_the_exterior_of_a_closed_part() {
        let mesh = PrintMesh {
            vertices: vec![
                Vec3::ZERO, Vec3::X * 5.0, Vec3::new(5.0, 5.0, 0.0), Vec3::Y * 5.0,
                Vec3::Z * 5.0, Vec3::new(5.0, 0.0, 5.0), Vec3::splat(5.0),
                Vec3::new(0.0, 5.0, 5.0), Vec3::new(7.0, 0.0, 0.0), Vec3::X * 10.0,
                Vec3::new(10.0, 5.0, 0.0), Vec3::new(7.0, 5.0, 0.0),
            ],
            triangles: vec![
                [0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4],
                [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7],
                [8, 9, 10], [8, 10, 11],
            ],
        };
        let prepared = PrintPreparation::new(10.0, 1.2).unwrap().prepare(&mesh).unwrap();
        let top = prepared.vertices.iter().map(|v| v.z).fold(f32::NEG_INFINITY, f32::max);
        assert!((top - 5.0).abs() < 0.15, "closed part top moved to {top} mm");
        let left = prepared.vertices.iter().map(|v| v.x).fold(f32::INFINITY, f32::min);
        assert!(left.abs() < 0.15, "closed part left face moved to {left} mm");
        assert!(prepared.vertices.iter().any(|v| v.x > 8.0 && v.z.abs() > 0.3));
        let (_, summary) = crate::print_mesh::normalize_mesh(prepared, 10.0).unwrap();
        assert!(!summary.needs_repair);
    }
}
