//! Tree helpers for JSON assertions, included with `#[path]` by the tests
//! that use them.

use serde_json::Value;

pub fn nested(node: &Value) -> Vec<&Value> {
    let children = node["children"].as_array().into_iter().flatten();
    [&node["title"], &node["section"]]
        .into_iter()
        .filter(|child| child.is_object())
        .chain(children)
        .collect()
}

/// Compact `type[start-end]"value"(children)` shape; Paragraph wrappers are
/// skipped so the shape can be compared with the TS baseline.
pub fn shape(node: &Value) -> String {
    let kids = nested(node)
        .into_iter()
        .flat_map(|child| match child["type"].as_str() {
            Some("paragraph") => nested(child).into_iter().map(shape).collect::<Vec<_>>(),
            _ => vec![shape(child)],
        })
        .collect::<Vec<_>>();
    let value = node["value"]
        .as_str()
        .map(|value| format!("{value:?}"))
        .unwrap_or_default();
    let range = format!(
        "{}[{}-{}]{value}",
        node["type"].as_str().unwrap_or("?"),
        node["start"],
        node["end"]
    );
    if kids.is_empty() {
        return range;
    }
    format!("{range}({})", kids.join(" "))
}

pub fn leaves(node: &Value) -> String {
    let kids = nested(node);
    if kids.is_empty() {
        return node["value"].as_str().unwrap_or_default().to_string();
    }
    kids.into_iter().map(leaves).collect()
}
