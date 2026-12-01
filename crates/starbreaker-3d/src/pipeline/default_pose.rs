//! Resolve final-frame poses from rig events and bake them into skeleton bones or
//! rigid geometry nodes. CAF paths resolve through the same rule as exported clips.

use std::collections::HashMap;

use starbreaker_p4k::MappedP4k;

use super::{ExportOptions, datacore_path_to_p4k, mat3x4_from_mat4, mat4_from_mat3x4};
use crate::{animation::BonePose, nmc::NodeMeshCombo};

/// Look up a `.chrparams` for the given skeleton path, find an animation
/// matching one of `opts.default_animation_tags`, and bake its final-frame
/// pose into `bones` in native CryEngine Y-up, preserving unkeyed bind
/// components. Sidecar axis conversion is not part of this bake.
/// Returns the number of bones updated (0 = nothing
/// applied / chrparams missing / animation missing).
pub(super) fn apply_default_animation_pose_for_skel(
    p4k: &MappedP4k,
    skel_path: &str,
    bones: &mut [crate::skeleton::Bone],
    opts: &ExportOptions,
) -> usize {
    let Some(cp) = read_chrparams(p4k, skel_path) else {
        return 0;
    };
    let Some(tag) = opts
        .default_animation_tags
        .iter()
        .find(|tag| cp.animations.contains_key(*tag))
    else {
        return 0;
    };
    let pose = load_event_pose(p4k, &cp, std::slice::from_ref(tag));
    crate::animation::apply_pose_to_skeleton(bones, &pose)
}

/// Read the animation event declarations associated with a geometry rig.
pub(super) fn read_chrparams(
    p4k: &MappedP4k,
    skel_path: &str,
) -> Option<crate::chrparams::ChrParams> {
    let chrparams_path = swap_extension(skel_path, "chrparams")?;
    let p4k_path = datacore_path_to_p4k(&chrparams_path);
    let entry = p4k.entry_case_insensitive(&p4k_path)?;
    let bytes = p4k.read(entry).ok()?;
    match crate::chrparams::ChrParams::from_bytes(&bytes) {
        Ok(cp) => Some(cp),
        Err(e) => {
            log::warn!("[anim] failed to parse {chrparams_path}: {e}");
            None
        }
    }
}

pub(super) fn load_event_pose(
    p4k: &MappedP4k,
    cp: &crate::chrparams::ChrParams,
    tags: &[String],
) -> HashMap<u32, BonePose> {
    // The event plays the CAF its path names, resolved as for the exported clips: the
    // tracks-database entry of that name, else the loose file.
    let db = match crate::animation::extraction::load_tracks_database(p4k, cp, false) {
        Ok(db) => db,
        Err(e) => {
            log::warn!("[anim] could not load pose tracks: {e}");
            return HashMap::new();
        }
    };
    let mut pose = HashMap::new();
    for caf_path in tags.iter().filter_map(|tag| cp.animations.get(tag)) {
        let clips = crate::animation::matching::clips_for_caf_path(&db, caf_path, |path| {
            crate::animation::extraction::loose_caf_clips(p4k, path, false)
        });
        for clip in &clips {
            for (bone, keyed) in crate::animation::clip_final_pose(clip) {
                let combined = pose.entry(bone).or_insert(keyed);
                combined.position = keyed.position.or(combined.position);
                combined.rotation = keyed.rotation.or(combined.rotation);
            }
        }
    }
    pose
}

/// CGA rigs use NMC nodes for rigid animation in place of CompiledBones.
/// Keep the authored hierarchy and preserve scale and unkeyed local components.
pub(super) fn apply_pose_to_nmc(nmc: &mut NodeMeshCombo, pose: &HashMap<u32, BonePose>) -> usize {
    let mut updated = 0;
    for node in &mut nmc.nodes {
        let Some(keyed) = pose.get(&crate::animation::bone_name_hash(&node.name)) else {
            continue;
        };
        let mut local = mat4_from_mat3x4(&node.bone_to_world);
        if node.bone_to_world == [[0.0; 4]; 3] {
            local = glam::Mat4::IDENTITY;
        }
        if let Some([w, x, y, z]) = keyed.rotation {
            let source = glam::Mat3::from_mat4(local);
            let scale = glam::Vec3::new(
                source.x_axis.length().copysign(source.determinant()),
                source.y_axis.length(),
                source.z_axis.length(),
            );
            let rotation = glam::Mat3::from_quat(glam::Quat::from_xyzw(x, y, z, w));
            local.x_axis = (rotation.x_axis * scale.x).extend(0.0);
            local.y_axis = (rotation.y_axis * scale.y).extend(0.0);
            local.z_axis = (rotation.z_axis * scale.z).extend(0.0);
        }
        if let Some(position) = keyed.position {
            local.w_axis = glam::Vec3::from_array(position).extend(1.0);
        }
        node.bone_to_world = mat3x4_from_mat4(local);
        updated += 1;
    }
    updated
}

/// Replace the file extension of `path` with `new_ext` (no leading dot).
/// Returns `None` if `path` has no extension.
fn swap_extension(path: &str, new_ext: &str) -> Option<String> {
    let dot = path.rfind('.')?;
    let slash = path.rfind(|c: char| c == '/' || c == '\\').unwrap_or(0);
    if dot < slash {
        return None;
    }
    let mut out = String::with_capacity(dot + 1 + new_ext.len());
    out.push_str(&path[..dot + 1]);
    out.push_str(new_ext);
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn bone(name: &str) -> crate::skeleton::Bone {
        crate::skeleton::Bone {
            name: name.into(),
            parent_index: None,
            object_node_index: None,
            local_position: [0.0; 3],
            local_rotation: [1.0, 0.0, 0.0, 0.0],
            world_position: [0.0; 3],
            world_rotation: [1.0, 0.0, 0.0, 0.0],
            bind_world_position: [0.0; 3],
            bind_world_rotation: [1.0, 0.0, 0.0, 0.0],
        }
    }

    #[test]
    fn default_pose_comes_from_a_loose_caf_when_the_event_names_one() {
        // `loose.chrparams` declares no tracks database; `latch_cycle` names a loose CAF that
        // moves `synthetic_latch` 0 -> 4 -> 8 along X.
        let archive = MappedP4k::open(
            std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("tests/fixtures/clip_catalogue/rigs.zip"),
        )
        .unwrap();
        let opts = ExportOptions {
            default_animation_tags: vec!["latch_cycle".into()],
            ..Default::default()
        };
        let mut bones = vec![bone("synthetic_latch"), bone("synthetic_frame")];
        let updated = apply_default_animation_pose_for_skel(
            &archive,
            "Objects/synthetic/loose.chr",
            &mut bones,
            &opts,
        );
        assert_eq!(updated, 1);
        assert_eq!(bones[0].local_position, [8.0, 0.0, 0.0]);
        assert_eq!(bones[1].local_position, [0.0; 3]);
    }

    #[test]
    fn finishes_a_rigid_cga_pose_from_a_loose_caf() {
        let archive = MappedP4k::open(
            std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("tests/fixtures/clip_catalogue/rigs.zip"),
        )
        .unwrap();
        let cp = read_chrparams(&archive, "Objects/synthetic/loose.cga").unwrap();
        let mut nmc = NodeMeshCombo {
            nodes: vec![crate::nmc::NmcNode {
                name: "synthetic_latch".into(),
                parent_index: Some(1),
                bone_to_world: [
                    [1.0, 0.0, 0.0, 3.0],
                    [0.0, 2.0, 0.0, 2.0],
                    [0.0, 0.0, 1.0, 1.0],
                ],
                world_to_bone: [[0.0; 4]; 3],
                scale: [1.0, 2.0, 1.0],
                geometry_type: 0,
                properties: Default::default(),
            }],
            material_indices: vec![0],
        };
        let pose = load_event_pose(&archive, &cp, &["latch_cycle".into()]);
        assert_eq!(apply_pose_to_nmc(&mut nmc, &pose), 1);
        assert_eq!(nmc.nodes[0].parent_index, Some(1));
        assert_eq!(
            nmc.nodes[0].bone_to_world,
            [
                [1.0, 0.0, 0.0, 8.0],
                [0.0, 2.0, 0.0, 0.0],
                [0.0, 0.0, 1.0, 0.0],
            ]
        );
    }
}
