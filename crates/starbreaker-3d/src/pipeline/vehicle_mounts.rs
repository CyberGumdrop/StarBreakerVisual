//! Read editable equipment mounts and type/size limits from vehicle XML.

use std::collections::{BTreeMap, HashMap};

use starbreaker_cryxml::{CryXml, CryXmlNode};
use starbreaker_datacore::{Database, types::Record};
use starbreaker_p4k::MappedP4k;

use super::vehicle_xml::visit_vehicle_xml;

#[derive(Debug)]
pub struct VehicleMount {
    pub name: String,
    pub display_name: String,
    pub min_size: u32,
    pub max_size: u32,
    pub item_types: Vec<(String, Vec<String>)>,
    pub item_tags: String,
    pub port_tags: String,
}

/// Equip only on mounts with explicit, supported rules. Modified definitions
/// contribute fully declared port entries in addition to the base vehicle.
pub fn editable_vehicle_mounts(
    db: &Database,
    p4k: &MappedP4k,
    record: &Record,
) -> BTreeMap<String, VehicleMount> {
    let mut mounts = BTreeMap::new();
    visit_vehicle_xml(db, p4k, record, |xml, _| {
        collect_mounts(xml, xml.root(), &mut mounts)
    });
    mounts
}

fn tokens(raw: &str) -> impl Iterator<Item = &str> {
    raw.split(|ch: char| ch.is_whitespace() || matches!(ch, ',' | '|' | ';'))
        .filter(|token| !token.is_empty())
}

fn collect_mounts(xml: &CryXml, node: &CryXmlNode, out: &mut BTreeMap<String, VehicleMount>) {
    if xml.node_tag(node).eq_ignore_ascii_case("Part") {
        let part: HashMap<_, _> = xml.node_attributes(node).collect();
        if let Some(name) = part.get("name") {
            if let Some(port) = xml
                .node_children(node)
                .find(|child| xml.node_tag(child).eq_ignore_ascii_case("ItemPort"))
            {
                let key = name.to_ascii_lowercase();
                if let Some(mount) = parse_mount(xml, port, name) {
                    out.insert(key, mount);
                } else {
                    out.remove(&key);
                }
            }
        }
    }
    for child in xml.node_children(node) {
        collect_mounts(xml, child, out);
    }
}

fn parse_mount(xml: &CryXml, port: &CryXmlNode, name: &str) -> Option<VehicleMount> {
    let attributes: HashMap<_, _> = xml.node_attributes(port).collect();
    let flags = attributes.get("flags")?;
    if !tokens(flags).any(|flag| flag.eq_ignore_ascii_case("editable"))
        || tokens(flags).any(|flag| {
            matches!(
                flag.to_ascii_lowercase().as_str(),
                "invisible" | "uneditable"
            )
        })
        || xml
            .node_children(port)
            .any(|child| xml.node_tag(child).eq_ignore_ascii_case("ItemPortRules"))
    {
        return None;
    }
    let min_size = attributes.get("minSize")?.parse().ok()?;
    let max_size = attributes.get("maxSize")?.parse().ok()?;
    let types = xml
        .node_children(port)
        .find(|child| xml.node_tag(child).eq_ignore_ascii_case("Types"))?;
    let item_types: Vec<_> = xml
        .node_children(types)
        .filter_map(|rule| {
            let rule: HashMap<_, _> = xml.node_attributes(rule).collect();
            let item_type = rule
                .get("type")
                .filter(|value| !value.is_empty())?
                .to_string();
            let subtypes = rule
                .get("subtypes")
                .into_iter()
                .flat_map(|value| tokens(value))
                .map(str::to_owned)
                .collect();
            Some((item_type, subtypes))
        })
        .collect();
    if item_types.is_empty() || max_size < min_size {
        return None;
    }
    Some(VehicleMount {
        name: name.to_owned(),
        display_name: attributes
            .get("display_name")
            .copied()
            .unwrap_or_default()
            .to_owned(),
        min_size,
        max_size,
        item_types,
        item_tags: attributes
            .get("requiredTags")
            .copied()
            .unwrap_or_default()
            .to_owned(),
        port_tags: attributes
            .get("portTags")
            .copied()
            .unwrap_or_default()
            .to_owned(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_editable_mounts_and_preserves_subtype_limits() {
        let bytes = crate::test_xml::encode(r#"<Vehicle><Parts>
          <Part name="SyntheticMount" class="ItemPort"><ItemPort flags="editable" minSize="1" maxSize="2">
            <Types><Type type="SyntheticPart" subtypes="Test_A,Test_B" /></Types>
          </ItemPort></Part>
          <Part name="Locked"><ItemPort flags="uneditable" minSize="1" maxSize="2">
            <Types><Type type="SyntheticPart" /></Types>
          </ItemPort></Part>
        </Parts></Vehicle>"#);
        let xml = starbreaker_cryxml::from_bytes(&bytes).unwrap();
        let mut mounts = BTreeMap::new();
        collect_mounts(&xml, xml.root(), &mut mounts);
        assert_eq!(mounts.len(), 1);
        let mount = &mounts["syntheticmount"];
        assert_eq!((mount.min_size, mount.max_size), (1, 2));
        assert_eq!(mount.item_types[0].1, ["Test_A", "Test_B"]);
    }
}
