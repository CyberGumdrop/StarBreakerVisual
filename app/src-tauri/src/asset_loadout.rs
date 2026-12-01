//! List stock and compatible equipment for editable vehicle mounts, and apply
//! validated preview overrides to the same loadout tree used for model export.

use std::collections::{BTreeMap, HashMap};

use serde::Serialize;
use starbreaker_3d::{VehicleMount, editable_vehicle_mounts};
use starbreaker_datacore::{
    Database,
    loadout::{
        EntityIndex, LoadoutTree, ManualLoadoutEntry, resolve_loadout_indexed,
        resolve_manual_loadout_indexed,
    },
    query::{compile::CompiledPath, value::Value},
    types::Record,
};
use starbreaker_p4k::MappedP4k;
use tauri::State;

use crate::{
    asset_preview::{archive, asset_record},
    error::AppError,
    state::AppState,
};

pub(crate) type LoadoutOverrides = BTreeMap<String, Option<String>>;

#[derive(Clone, Serialize)]
struct Item {
    id: String,
    name: String,
    size: u32,
}

#[derive(Serialize)]
pub struct LoadoutMount {
    id: String,
    name: String,
    stock: Option<Item>,
    options: Vec<Item>,
}

struct Equipment<'a> {
    kind: &'a str,
    subtype: &'a str,
    size: u32,
    tags: &'a str,
    required_port_tags: &'a str,
}

struct EquipmentQueries {
    kind: CompiledPath,
    subtype: CompiledPath,
    size: CompiledPath,
    tags: CompiledPath,
    required_port_tags: CompiledPath,
    name: CompiledPath,
}

impl EquipmentQueries {
    fn new(db: &Database) -> Option<Self> {
        let field = |name| {
            db.compile_rooted::<Value>(&format!(
                "EntityClassDefinition.Components[SAttachableComponentParams].AttachDef.{name}"
            ))
            .ok()
        };
        Some(Self {
            kind: field("Type")?,
            subtype: field("SubType")?,
            size: field("Size")?,
            tags: field("Tags")?,
            required_port_tags: field("RequiredTags")?,
            name: field("Localization.Name")?,
        })
    }

    fn equipment<'a>(&self, db: &'a Database<'a>, record: &Record) -> Option<Equipment<'a>> {
        let get = |path| db.query_single::<Value>(path, record).ok().flatten();
        let text = |path| match get(path) {
            Some(Value::String(value) | Value::Locale(value) | Value::Enum(value)) => Some(value),
            _ => None,
        };
        let size = match get(&self.size)? {
            Value::UInt8(size) => size.into(),
            Value::UInt16(size) => size.into(),
            Value::UInt32(size) => size,
            Value::Int32(size) => size.try_into().ok()?,
            _ => return None,
        };
        Some(Equipment {
            kind: text(&self.kind)?,
            subtype: text(&self.subtype).unwrap_or(""),
            size,
            tags: text(&self.tags).unwrap_or(""),
            required_port_tags: text(&self.required_port_tags).unwrap_or(""),
        })
    }

    fn localized_name(
        &self,
        db: &Database,
        record: &Record,
        loc: &HashMap<String, String>,
    ) -> Option<String> {
        let key = match db
            .query_single::<Value>(&self.name, record)
            .ok()
            .flatten()?
        {
            Value::String(value) | Value::Locale(value) => value,
            _ => return None,
        };
        localize(key, loc)
    }
}

fn localize(key: &str, loc: &HashMap<String, String>) -> Option<String> {
    loc.get(&key.trim_start_matches('@').to_ascii_lowercase())
        .filter(|name| !name.trim().is_empty() && !name.starts_with("<="))
        .cloned()
}

fn tags(raw: &str) -> impl Iterator<Item = &str> {
    raw.split(|ch: char| ch.is_whitespace() || matches!(ch, ',' | '|' | ';'))
        .filter(|part| !part.is_empty())
}

fn has_required_tags(required: &str, available: &str) -> bool {
    tags(required).all(|wanted| tags(available).any(|part| part.eq_ignore_ascii_case(wanted)))
}

fn compatible(mount: &VehicleMount, item: &Equipment<'_>) -> bool {
    (mount.min_size..=mount.max_size).contains(&item.size)
        && mount.item_types.iter().any(|(kind, subtypes)| {
            kind.eq_ignore_ascii_case(item.kind)
                && (subtypes.is_empty()
                    || subtypes
                        .iter()
                        .any(|subtype| subtype.eq_ignore_ascii_case(item.subtype)))
        })
        && has_required_tags(&mount.item_tags, item.tags)
        && has_required_tags(item.required_port_tags, &mount.port_tags)
}

fn equipment_mounts(
    db: &Database,
    p4k: &MappedP4k,
    record: &Record,
) -> BTreeMap<String, VehicleMount> {
    let mut mounts = editable_vehicle_mounts(db, p4k, record);
    // Paints have their own selector and should not compete with a separate port override.
    mounts.retain(|_, mount| {
        !mount
            .item_types
            .iter()
            .any(|(kind, _)| kind.eq_ignore_ascii_case("Paints"))
    });
    mounts
}

#[tauri::command]
pub async fn list_asset_loadout(
    state: State<'_, AppState>,
    id: String,
) -> Result<Vec<LoadoutMount>, AppError> {
    let (p4k, bytes) = archive(&state)?;
    let loc = state.localization.lock().clone();
    tokio::task::spawn_blocking(move || {
        let db = Database::from_bytes(&bytes)?;
        let record = asset_record(&db, &id)?;
        let mounts = equipment_mounts(&db, &p4k, record);
        if mounts.is_empty() {
            return Ok(Vec::new());
        }
        let Some(queries) = EquipmentQueries::new(&db) else {
            return Ok(Vec::new());
        };
        let idx = EntityIndex::new(&db);
        let stock = resolve_loadout_indexed(&idx, record);
        let mut rows: Vec<_> = mounts
            .iter()
            .map(|(id, mount)| {
                let stock = stock
                    .root
                    .children
                    .iter()
                    .find(|node| node.item_port_name.eq_ignore_ascii_case(&mount.name))
                    .map(|node| Item {
                        id: node.record.id.to_string(),
                        name: queries
                            .localized_name(&db, &node.record, &loc)
                            .unwrap_or_else(|| node.entity_name.clone()),
                        size: queries
                            .equipment(&db, &node.record)
                            .map_or(mount.min_size, |item| item.size),
                    });
                let name = localize(&mount.display_name, &loc).unwrap_or_else(|| {
                    mount
                        .name
                        .trim_start_matches("hardpoint_")
                        .replace('_', " ")
                });
                LoadoutMount {
                    id: id.clone(),
                    name,
                    stock,
                    options: Vec::new(),
                }
            })
            .collect();
        for item in db
            .records_by_type_name("EntityClassDefinition")
            .filter(|item| db.is_main_record(item))
        {
            let Some(equipment) = queries.equipment(&db, item) else {
                continue;
            };
            let fits: Vec<_> = mounts
                .values()
                .enumerate()
                .filter_map(|(i, mount)| compatible(mount, &equipment).then_some(i))
                .collect();
            if fits.is_empty() {
                continue;
            }
            let Some(name) = queries.localized_name(&db, item, &loc) else {
                continue;
            };
            let item = Item {
                id: item.id.to_string(),
                name,
                size: equipment.size,
            };
            for i in fits {
                if rows[i]
                    .stock
                    .as_ref()
                    .is_none_or(|stock| stock.id != item.id)
                {
                    rows[i].options.push(item.clone());
                }
            }
        }
        for row in &mut rows {
            row.options.sort_by(|a, b| {
                a.size
                    .cmp(&b.size)
                    .then(a.name.cmp(&b.name))
                    .then(a.id.cmp(&b.id))
            });
        }
        rows.sort_by(|a, b| {
            a.name
                .to_ascii_lowercase()
                .cmp(&b.name.to_ascii_lowercase())
        });
        Ok(rows)
    })
    .await
    .map_err(|error| AppError::Internal(format!("Loadout worker failed: {error}")))?
}

pub(crate) fn apply_loadout_overrides(
    db: &Database,
    p4k: &MappedP4k,
    record: &Record,
    tree: &mut LoadoutTree,
    overrides: LoadoutOverrides,
) -> Result<(), AppError> {
    if overrides.is_empty() {
        return Ok(());
    }
    let mounts = equipment_mounts(db, p4k, record);
    let queries = EquipmentQueries::new(db).ok_or_else(|| {
        AppError::Internal("Equipment rules are unavailable in this archive".into())
    })?;
    let index = EntityIndex::new(db);
    for (port, selection) in overrides {
        let mount = mounts
            .get(&port)
            .ok_or_else(|| AppError::Internal(format!("This ship has no editable mount {port}")))?;
        let replacement = selection
            .as_deref()
            .map(|id| {
                let item = asset_record(db, id)?;
                if !queries
                    .equipment(db, item)
                    .is_some_and(|equipment| compatible(mount, &equipment))
                {
                    return Err(AppError::Internal(format!(
                        "This item does not fit {}",
                        mount.name
                    )));
                }
                let entry = ManualLoadoutEntry {
                    item_port_name: mount.name.clone(),
                    entity_class_guid: Some(item.id),
                    ..Default::default()
                };
                resolve_manual_loadout_indexed(&index, record, &[entry])
                    .pop()
                    .ok_or_else(|| {
                        AppError::Internal(format!("Cannot mount this item at {}", mount.name))
                    })
            })
            .transpose()?;
        tree.root
            .children
            .retain(|node| !node.item_port_name.eq_ignore_ascii_case(&port));
        tree.root.children.extend(replacement);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn matches_size_type_subtype_and_both_tag_requirements() {
        let mount = VehicleMount {
            name: "sample".into(),
            display_name: String::new(),
            min_size: 1,
            max_size: 2,
            item_types: vec![("SyntheticType".into(), vec!["Specific".into()])],
            item_tags: "partTag".into(),
            port_tags: "portTag".into(),
        };
        let mut item = Equipment {
            kind: "synthetictype",
            subtype: "specific",
            size: 2,
            tags: "other,PARTTAG",
            required_port_tags: "porttag",
        };
        assert!(compatible(&mount, &item));
        item.size = 3;
        assert!(!compatible(&mount, &item));
        item.size = 1;
        item.required_port_tags = "missing";
        assert!(!compatible(&mount, &item));
    }
}
