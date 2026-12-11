use serde::{Deserialize, Serialize};
use std::collections::HashMap;

#[derive(Debug, Default, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MetaInfo {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub category: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub preview_img: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub file_tags: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tags: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub images: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub headings: Option<Vec<Heading>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub connected_notes: Option<HashMap<String, String>>,
    #[serde(flatten)]
    pub extra: HashMap<String, serde_json::Value>,
}

impl MetaInfo {
    pub fn with_empty_headings(&self) -> MetaInfo {
        MetaInfo {
            id: self.id.clone(),
            title: self.title.clone(),
            description: self.description.clone(),
            category: self.category.clone(),
            preview_img: self.preview_img.clone(),
            file_tags: self.file_tags.clone(),
            tags: self.tags.clone(),
            images: self.images.clone(),
            headings: self.headings.as_ref().map(|_| Vec::new()),
            connected_notes: self.connected_notes.clone(),
            extra: self.extra.clone(),
        }
    }

    pub fn is_empty(&self) -> bool {
        self.id.is_none()
            && self.title.is_none()
            && self.description.is_none()
            && self.category.is_none()
            && self.preview_img.is_none()
            && self.file_tags.is_none()
            && self.tags.is_none()
            && self.images.is_none()
            && self.headings.is_none()
            && self.connected_notes.is_none()
            && self.extra.is_empty()
    }
}

#[derive(Debug, Default, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Heading {
    pub level: usize,
    pub title: String,
    pub start: usize,
    pub end: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub priority: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tags: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub todo_keyword: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub deadline: Option<OrgDate>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub scheduled: Option<OrgDate>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub closed: Option<OrgDate>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub clocks: Option<Vec<ClockEntry>>,
}

#[derive(Debug, Default, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OrgDate {
    pub date: String,
    pub active: bool,
    pub has_time: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub to: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub repeater: Option<OrgRepeater>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub warning: Option<OrgRepeater>,
    pub start: usize,
    pub end: usize,
}

/// Result of the public timestamp parser: a timestamp without document
/// positions, as TS `ParsedOrgTimestamp`.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ParsedOrgTimestamp {
    pub date: String,
    pub active: bool,
    pub has_time: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub to: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub repeater: Option<OrgRepeater>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub warning: Option<OrgRepeater>,
}

impl From<OrgDate> for ParsedOrgTimestamp {
    fn from(date: OrgDate) -> Self {
        ParsedOrgTimestamp {
            date: date.date,
            active: date.active,
            has_time: date.has_time,
            to: date.to,
            repeater: date.repeater,
            warning: date.warning,
        }
    }
}

#[derive(Debug, Default, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct OrgRepeater {
    #[serde(rename = "type")]
    pub repeater_type: String,
    pub value: usize,
    pub unit: String,
}

#[derive(Debug, Default, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClockEntry {
    pub start: usize,
    pub end: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub date: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub to: Option<String>,
}
