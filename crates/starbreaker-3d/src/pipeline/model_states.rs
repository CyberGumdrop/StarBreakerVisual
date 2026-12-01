//! Discover paired vehicle poses from authored rig events and the landing-gear
//! controller. ModelState maps each choice to the events on the affected rigs.

use std::collections::{BTreeMap, BTreeSet};

use starbreaker_datacore::{Database, loadout::LoadoutTree, types::Record};
use starbreaker_p4k::MappedP4k;

use super::{
    ExportOptions, animation_sources, datacore_path_to_p4k,
    default_pose::read_chrparams,
    query_animation_controller_source, query_landing_gear, resolve_loadout_meshes,
    vehicle::{LandingFragments, query_landing_fragments},
};
use crate::{animation::dump_mannequin_adb_to_json, chrparams::ChrParams, error::Error};

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelState {
    pub id: String,
    pub label: String,
    pub active_label: &'static str,
    pub inactive_label: &'static str,
    #[serde(skip)]
    pub active: BTreeMap<String, Vec<String>>,
    #[serde(skip)]
    pub inactive: BTreeMap<String, Vec<String>>,
}

impl ModelState {
    fn new(id: String, label: String, captions: (&'static str, &'static str)) -> Self {
        Self {
            id,
            label,
            active_label: captions.0,
            inactive_label: captions.1,
            active: BTreeMap::new(),
            inactive: BTreeMap::new(),
        }
    }

    fn add(&mut self, path: &str, active: Vec<String>, inactive: Vec<String>) {
        self.active
            .entry(path.to_owned())
            .or_default()
            .extend(active);
        self.inactive
            .entry(path.to_owned())
            .or_default()
            .extend(inactive);
    }
}

/// Find the two authored endpoints of each model state without loading textures.
pub fn entity_model_states(
    db: &Database,
    p4k: &MappedP4k,
    record: &Record,
    tree: &LoadoutTree,
) -> Result<Vec<ModelState>, Error> {
    let opts = ExportOptions {
        include_interior: false,
        ..Default::default()
    };
    let root = resolve_loadout_meshes(db, p4k, record, tree, &opts)?;
    let rigs = animation_sources::discover_animation_sources(
        db,
        p4k,
        record,
        root.geometry_path.as_deref(),
        &root.children,
        &opts,
    );
    let root_name = rigs
        .iter()
        .find(|rig| rig.is_root)
        .map(|rig| rig_name(&rig.skeleton_path))
        .unwrap_or_default();
    let gear_owners: BTreeSet<_> = query_landing_gear(db, record)
        .into_iter()
        .map(|(path, _)| path.rsplit('/').next().unwrap_or(&path).to_owned())
        .collect();
    let controller = query_landing_fragments(db, record).and_then(|fragments| {
        let source = query_animation_controller_source(db, record)?;
        let adb = dump_mannequin_adb_to_json(p4k, &source, Some(fragments.group)).ok()?;
        Some((fragments, adb))
    });
    let mut landing = ModelState::new(
        "landing-gear".into(),
        "Landing gear".into(),
        ("Deployed", "Retracted"),
    );
    let mut states = Vec::new();
    let mut seen = BTreeSet::new();
    for rig in rigs {
        let key = datacore_path_to_p4k(&rig.skeleton_path).to_ascii_lowercase();
        if !seen.insert(key.clone()) {
            continue;
        }
        let Some(params) = read_chrparams(p4k, &rig.skeleton_path) else {
            continue;
        };
        let pairs = state_pairs(&params);
        let mut used = BTreeSet::new();
        if rig.is_root {
            if let Some((active, inactive)) = controller
                .as_ref()
                .and_then(|(fragments, adb)| landing_fragment_events(adb, &params, fragments))
            {
                used.extend(active.iter().chain(&inactive).cloned());
                landing.add(&key, active, inactive);
            }
        }
        for pair in &pairs {
            if used.contains(pair.active) || used.contains(pair.inactive) {
                continue;
            }
            let active = vec![pair.active.to_owned()];
            let inactive = vec![pair.inactive.to_owned()];
            if gear_owners.contains(&rig.owner_entity)
                || (rig.is_root && matches!(pair.stem, "landing" | "landing_gear"))
            {
                landing.add(&key, active, inactive);
                continue;
            }
            let owner = rig_name(&rig.skeleton_path);
            let subject = if rig.is_root {
                unprefix(pair.stem, &root_name)
            } else if pairs.len() == 1 {
                unprefix(&owner, &root_name)
            } else {
                pair.stem
            };
            let mut state = ModelState::new(
                format!("{key}:{}", pair.stem),
                human_label(subject),
                pair.captions,
            );
            state.add(&key, active, inactive);
            states.push(state);
        }
    }
    states.sort_by(|a, b| a.label.cmp(&b.label).then(a.id.cmp(&b.id)));
    if !landing.active.is_empty() {
        states.insert(0, landing);
    }
    Ok(states)
}

struct StatePair<'a> {
    stem: &'a str,
    active: &'a str,
    inactive: &'a str,
    captions: (&'static str, &'static str),
}

fn state_pairs(params: &ChrParams) -> Vec<StatePair<'_>> {
    // Match both endpoint events on the same rig. Single-shot and looping
    // events have no opposite state and do not appear as switches.
    let mut pairs = BTreeMap::new();
    for active in params.animations.keys() {
        for (on, off, captions) in [
            ("_deploy", "_retract", ("Deployed", "Retracted")),
            ("_extend", "_retract", ("Extended", "Retracted")),
            ("_open", "_close", ("Open", "Closed")),
        ] {
            if let Some(stem) = active.strip_suffix(on) {
                if let Some((inactive, _)) =
                    params.animations.get_key_value(&format!("{stem}{off}"))
                {
                    pairs.entry(stem).or_insert(StatePair {
                        stem,
                        active,
                        inactive,
                        captions,
                    });
                }
            }
        }
    }
    pairs.into_values().collect()
}

fn landing_fragment_events(
    adb: &serde_json::Value,
    params: &ChrParams,
    landing: &LandingFragments<'_>,
) -> Option<(Vec<String>, Vec<String>)> {
    let mut directions = (Vec::new(), Vec::new());
    for fragment in adb["fragments"].as_array()? {
        if !fragment["fragment"]
            .as_str()
            .is_some_and(|group| group.eq_ignore_ascii_case(landing.group))
        {
            continue;
        }
        let Some(tags) = fragment["frag_tags"].as_array() else {
            continue;
        };
        let has_tag = |name| {
            tags.iter()
                .filter_map(serde_json::Value::as_str)
                .any(|tag| tag.eq_ignore_ascii_case(name))
        };
        let destination = if has_tag(landing.deploy) {
            &mut directions.0
        } else if has_tag(landing.retract) {
            &mut directions.1
        } else {
            continue;
        };
        for event in fragment["animations"].as_array().into_iter().flatten() {
            if let Some(tag) = event["name"].as_str() {
                if params.animations.contains_key(tag) && !destination.iter().any(|old| old == tag)
                {
                    destination.push(tag.to_owned());
                }
            }
        }
    }
    (!directions.0.is_empty() && !directions.1.is_empty()).then_some(directions)
}

fn rig_name(path: &str) -> String {
    path.rsplit(['/', '\\'])
        .next()
        .unwrap_or(path)
        .rsplit_once('.')
        .map_or(path, |(stem, _)| stem)
        .to_ascii_lowercase()
}

fn unprefix<'a>(name: &'a str, root: &str) -> &'a str {
    name.strip_prefix(root)
        .and_then(|suffix| suffix.strip_prefix('_'))
        .unwrap_or(name)
}

fn human_label(name: &str) -> String {
    let mut label = name.replace('_', " ");
    if let Some(first) = label.get_mut(..1) {
        first.make_ascii_uppercase();
    }
    label
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn discovers_only_paired_endpoints_and_names_the_attachment() {
        let cp = ChrParams::from_entries([
            ("arm_deploy", "deploy.caf"),
            ("arm_retract", "retract.caf"),
            ("motor_loop", "motor.caf"),
            ("hatch_open", "open.caf"),
        ]);
        let pairs = state_pairs(&cp);
        assert_eq!(pairs.len(), 1);
        assert_eq!(
            (pairs[0].active, pairs[0].inactive),
            ("arm_deploy", "arm_retract")
        );
        assert_eq!(
            human_label(unprefix(
                &rig_name("Ships/example_mining_arm.cga"),
                "example"
            )),
            "Mining arm"
        );
    }

    #[test]
    fn landing_controller_combines_only_events_declared_on_the_rig() {
        let cp = ChrParams::from_entries([
            ("deploy_main", "a.caf"),
            ("deploy_door", "b.caf"),
            ("retract_main", "c.caf"),
        ]);
        let adb = serde_json::json!({"fragments": [
            {"fragment":"Landing_Gear","frag_tags":["Deploy"],"animations":[{"name":"deploy_main"},{"name":"missing"}]},
            {"fragment":"Landing_Gear","frag_tags":["Deploy","SyntheticVariant"],"animations":[{"name":"deploy_door"},{"name":"deploy_main"}]},
            {"fragment":"Landing_Gear","frag_tags":["Retract"],"animations":[{"name":"retract_main"}]}
        ]});
        assert_eq!(
            landing_fragment_events(
                &adb,
                &cp,
                &LandingFragments {
                    group: "Landing_Gear",
                    deploy: "Deploy",
                    retract: "Retract"
                }
            ),
            Some((
                vec!["deploy_main".into(), "deploy_door".into()],
                vec!["retract_main".into()]
            ))
        );
    }
}
