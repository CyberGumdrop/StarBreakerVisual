//! Assemble DataCore and P4K assets for the viewport and 3MF export.

use std::{collections::BTreeMap, path::PathBuf};
use std::sync::Arc;

use serde::{Deserialize, Serialize};
use starbreaker_3d::{
    ExportOptions, MaterialMode, ModelState, assemble_glb_with_livery, assemble_glb_with_loadout,
    build_paint_display_name_map, entity_model_states, enumerate_paint_variants_for_entity, socpaks_to_glb,
};
use starbreaker_3d::character::{
    Gender, chf_to_character_preview_glb, default_wearer_chf,
    loadout::pick_worn_variant, wear::dress_entries,
};
use starbreaker_datacore::{
    database::Database, loadout::{resolve_loadout, sub_geometry_variants}, types::{CigGuid, Record},
};
use starbreaker_p4k::MappedP4k;
use tauri::{State, ipc::Response};

use crate::{
    asset_loadout::{LoadoutOverrides, apply_loadout_overrides},
    commands::blender_for_printing,
    error::AppError,
    print_mesh::{PrintSummary, validate_size, write_glb_3mf},
    print_preparation::PrintPreparation,
    state::AppState,
};

#[derive(Deserialize)]
#[serde(tag = "kind", content = "id", rename_all = "snake_case")]
pub enum AssetSource {
    Entity(String),
    Socpak(String),
}

#[derive(Serialize)]
pub struct LiveryOption {
    id: String,
    name: String,
    colors: Vec<[f32; 3]>,
}

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviewOptions {
    livery: Option<String>,
    wearer: Option<String>,
    #[serde(default)]
    model_states: BTreeMap<String, bool>,
    #[serde(default)]
    loadout: LoadoutOverrides,
}

pub(crate) fn asset_record<'a>(db: &'a Database<'_>, id: &str) -> Result<&'a Record, AppError> {
    db.record_by_id(&id.parse::<CigGuid>()?)
        .filter(|record| db.is_main_record(record))
        .ok_or_else(|| AppError::Internal("Asset record was not found".into()))
}

pub(crate) fn archive(state: &AppState) -> Result<(Arc<MappedP4k>, Arc<[u8]>), AppError> {
    let p4k = state.p4k.lock();
    let bytes = state.dcb_bytes.lock();
    p4k.clone()
        .zip(bytes.clone())
        .ok_or_else(|| AppError::Internal("Open a game archive before previewing assets".into()))
}

#[tauri::command]
pub async fn list_asset_liveries(
    state: State<'_, AppState>,
    id: String,
) -> Result<Vec<LiveryOption>, AppError> {
    let (_, bytes) = archive(&state)?;
    let localization = state.localization.lock().clone();
    tokio::task::spawn_blocking(move || {
        let db = Database::from_bytes(&bytes)?;
        let record = asset_record(&db, &id)?;
        let names = build_paint_display_name_map(&db, &localization);
        let mut options: Vec<LiveryOption> = enumerate_paint_variants_for_entity(&db, None, record, &names)
            .into_iter()
            .filter(|paint| paint.palette.is_some() || paint.material_path.is_some())
            .filter_map(|paint| Some(LiveryOption {
                id: paint.palette_id?,
                name: paint.display_name.unwrap_or_else(|| paint.subgeometry_tag.replace('_', " ")),
                colors: paint.palette.map(|palette| {
                    let mut colors = Vec::new();
                    for (color, finish) in [
                        (palette.primary, palette.finish.primary),
                        (palette.secondary, palette.finish.secondary),
                        (palette.tertiary, palette.finish.tertiary),
                    ] {
                        let color = finish.specular.filter(|spec| {
                            spec.iter().copied().fold(f32::NEG_INFINITY, f32::max)
                                - spec.iter().copied().fold(f32::INFINITY, f32::min) >= 0.10
                            && spec.iter().zip(color).map(|(spec, base)| (spec - base).powi(2)).sum::<f32>().sqrt() >= 0.12
                        }).unwrap_or(color);
                        if !colors.contains(&color) { colors.push(color); }
                    }
                    colors
                }).unwrap_or_default(),
            }))
            .collect();
        options.sort_by(|a, b| a.id.cmp(&b.id));
        options.dedup_by(|a, b| a.id == b.id);
        options.sort_by_cached_key(|paint| paint.name.to_lowercase());
        Ok(options)
    }).await.map_err(|error| AppError::Internal(format!("Livery worker failed: {error}")))?
}

#[tauri::command]
pub async fn list_asset_model_states(
    state: State<'_, AppState>,
    id: String,
) -> Result<Vec<ModelState>, AppError> {
    let (p4k, bytes) = archive(&state)?;
    tokio::task::spawn_blocking(move || {
        let db = Database::from_bytes(&bytes)?;
        let record = asset_record(&db, &id)?;
        let tree = resolve_loadout(&db, record);
        Ok(entity_model_states(&db, &p4k, record, &tree)?)
    }).await.map_err(|error| AppError::Internal(format!("Model state worker failed: {error}")))?
}

fn assemble_asset(
    db: &Database,
    p4k: &MappedP4k,
    source: AssetSource,
    mut options: ExportOptions,
    preview: PreviewOptions,
) -> Result<Vec<u8>, AppError> {
    match source {
        AssetSource::Entity(id) => {
            let record = asset_record(db, &id)?;
            if let Some(wearer) = preview.wearer {
                let gender = wearer.parse::<Gender>().map_err(AppError::Internal)?;
                let variants = sub_geometry_variants(db, record);
                let variant = pick_worn_variant(&variants, gender.tag())
                    .filter(|variant| variant.tag.eq_ignore_ascii_case(gender.tag()))
                    .ok_or_else(|| AppError::Internal(format!("This item has no {} wearable mesh", gender.tag())))?;
                options.geometry_tag = Some(variant.tag.clone());
                options.include_attachments = false;
            }
            let mut tree = resolve_loadout(db, record);
            if !preview.model_states.is_empty() {
                let states = entity_model_states(db, p4k, record, &tree)?;
                let mut events: BTreeMap<String, Vec<String>> = BTreeMap::new();
                for (id, active) in preview.model_states {
                    let state = states.iter().find(|state| state.id == id)
                        .ok_or_else(|| AppError::Internal("This model state is unavailable for the selected asset".into()))?;
                    let pose = if active { &state.active } else { &state.inactive };
                    for (path, tags) in pose {
                        events.entry(path.clone()).or_default().extend(tags.iter().cloned());
                    }
                }
                options.model_pose_events = Arc::new(events);
            }
            apply_loadout_overrides(db, p4k, record, &mut tree, preview.loadout)?;
            if let Some(id) = preview.livery {
                let paint = enumerate_paint_variants_for_entity(db, None, record, &Default::default())
                    .into_iter().find(|paint| paint.palette_id.as_deref() == Some(&id))
                    .ok_or_else(|| AppError::Internal("This livery is unavailable for the selected ship".into()))?;
                Ok(assemble_glb_with_livery(db, p4k, record, &tree, &options, &paint)?.glb)
            } else {
                Ok(assemble_glb_with_loadout(db, p4k, record, &tree, &options)?.glb)
            }
        }
        AssetSource::Socpak(path) => {
            if !path.to_ascii_lowercase().ends_with(".socpak")
                || p4k.entry_case_insensitive(&path).is_none()
            {
                return Err(AppError::Internal("Object container was not found".into()));
            }
            let options = ExportOptions {
                include_interior: true,
                material_mode: MaterialMode::Colors,
                ..options
            };
            Ok(socpaks_to_glb(db, p4k, &[path], &options)?)
        }
    }
}

#[tauri::command]
pub async fn preview_asset(
    state: State<'_, AppState>,
    source: AssetSource,
    interiors: bool,
    preview: Option<PreviewOptions>,
    thumbnail: Option<bool>,
    quick: Option<bool>,
) -> Result<Response, AppError> {
    let (p4k, bytes) = archive(&state)?;
    tokio::task::spawn_blocking(move || {
        let db = Database::from_bytes(&bytes)?;
        let mut options = ExportOptions {
            include_interior: interiors,
            include_lights: false,
            ..ExportOptions::default()
        };
        if thumbnail == Some(true) {
            options.include_attachments = false;
            options.include_interior = false;
            options.lod_level = 2;
        }
        if thumbnail == Some(true) || quick == Some(true) {
            options.material_mode = MaterialMode::Colors;
        }
        Ok(Response::new(assemble_asset(&db, &p4k, source, options, preview.unwrap_or_default())?))
    })
    .await
    .map_err(|error| AppError::Internal(format!("Preview worker failed: {error}")))?
}

#[tauri::command]
pub fn print_preparation_available() -> bool {
    blender_for_printing().is_some()
}

#[tauri::command]
pub async fn export_asset_3mf(
    state: State<'_, AppState>,
    source: AssetSource,
    interiors: bool,
    preview: PreviewOptions,
    longest_mm: f32,
    output_path: PathBuf,
    wall_thickness_mm: Option<f32>,
) -> Result<PrintSummary, AppError> {
    validate_size(longest_mm)?;
    if !output_path.extension().is_some_and(|ext| ext.eq_ignore_ascii_case("3mf")) {
        return Err(AppError::Internal("Choose a file with a .3mf extension".into()));
    }
    let (p4k, bytes) = archive(&state)?;
    tokio::task::spawn_blocking(move || {
        let preparation = wall_thickness_mm
            .map(|thickness| PrintPreparation::new(longest_mm, thickness))
            .transpose()?;
        let db = Database::from_bytes(&bytes)?;
        let options = ExportOptions {
            include_interior: interiors,
            include_lights: false,
            material_mode: MaterialMode::Colors,
            lod_level: 0,
            ..ExportOptions::default()
        };
        let glb = assemble_asset(&db, &p4k, source, options, preview)?;
        let directory = output_path.parent().filter(|path| !path.as_os_str().is_empty())
            .ok_or_else(|| AppError::Internal("Choose an export destination folder".into()))?;
        let mut temporary = tempfile::NamedTempFile::new_in(directory)?;
        let summary = write_glb_3mf(temporary.as_file_mut(), &glb, longest_mm, preparation.as_ref())?;
        temporary.persist(&output_path).map_err(|error| error.error)?;
        Ok(summary)
    }).await.map_err(|error| AppError::Internal(format!("3MF worker failed: {error}")))?
}

#[tauri::command]
pub async fn preview_outfit(
    state: State<'_, AppState>,
    wearer: String,
    items: Vec<String>,
) -> Result<Response, AppError> {
    let (p4k, bytes) = archive(&state)?;
    let gender = wearer.parse::<Gender>().map_err(AppError::Internal)?;
    tokio::task::spawn_blocking(move || {
        let db = Database::from_bytes(&bytes)?;
        let names = items.iter().map(|id| {
            let record = asset_record(&db, id)?;
            let name = db.resolve_string2(record.name_offset);
            Ok::<_, AppError>(name.rsplit('.').next().unwrap_or(name).to_owned())
        }).collect::<Result<Vec<_>, _>>()?;
        let bytes = default_wearer_chf(&p4k, gender)?;
        let chf = starbreaker_chf::ChfFile::from_chf(&bytes)
            .and_then(|file| Ok(file.parse()?))
            .map_err(|error| AppError::Internal(format!("Cannot read the default character: {error}")))?;
        let placement = dress_entries(&db, &chf, &[], &names)?;
        if !placement.unplaced.is_empty() {
            return Err(AppError::Internal(format!(
                "{}. Some armor needs an undersuit or another piece with a compatible attachment port.",
                placement.unplaced.join(". "),
            )));
        }
        Ok(Response::new(chf_to_character_preview_glb(
            &bytes, &p4k, &db, &placement.entries, ExportOptions::default().texture_mip,
        )?))
    }).await.map_err(|error| AppError::Internal(format!("Outfit worker failed: {error}")))?
}
