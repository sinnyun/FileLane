use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum LodLevel {
    Lod0,
    Lod1,
    Lod2,
    Original,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum CanvasItemKind {
    Image,
    File,
    Folder,
    Archive,
    Group,
    Note,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveSourceRef {
    pub archive_path: String,
    pub entry_path: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Point2D {
    pub x: f64,
    pub y: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Size2D {
    pub width: f64,
    pub height: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ViewportBounds {
    pub min_x: f64,
    pub min_y: f64,
    pub max_x: f64,
    pub max_y: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Viewport {
    pub x: f64,
    pub y: f64,
    pub zoom: f64,
    pub width: f64,
    pub height: f64,
    pub bounds: ViewportBounds,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum MetadataValue {
    String(String),
    Number(f64),
    Bool(bool),
    Null,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CanvasItem {
    pub id: String,
    pub kind: CanvasItemKind,
    pub title: String,
    pub source_path: Option<String>,
    pub archive_source: Option<ArchiveSourceRef>,
    pub mime_type: Option<String>,
    pub position: Point2D,
    pub size: Size2D,
    pub rotation: f64,
    pub z_index: i32,
    pub parent_group_id: Option<String>,
    pub display_url: Option<String>,
    pub loaded_lod: LodLevel,
    pub metadata: BTreeMap<String, MetadataValue>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum RelationKind {
    Link,
    Reference,
    Contains,
    Derived,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CanvasRelation {
    pub id: String,
    pub source_id: String,
    pub target_id: String,
    pub kind: RelationKind,
    pub label: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_handle: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_handle: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceDocument {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base_saved_at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub object_graph: Option<serde_json::Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub extensions: Option<serde_json::Map<String, serde_json::Value>>,
    pub version: u32,
    pub name: String,
    pub root_path: Option<String>,
    pub viewport: Viewport,
    pub items: Vec<CanvasItem>,
    pub relations: Vec<CanvasRelation>,
    pub saved_at: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub intelligence: Option<ProjectIntelligenceConfig>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IndexedEntrySummary {
    pub id: String,
    pub name: String,
    pub path: String,
    pub kind: CanvasItemKind,
    pub size: u64,
    pub mtime_ms: u64,
    pub mime_type: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum FsChangeKind {
    Created,
    Modified,
    Removed,
    Renamed,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FsChangeEvent {
    pub kind: FsChangeKind,
    pub path: String,
    pub entry: Option<IndexedEntrySummary>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ThumbTaskDescriptor {
    pub id: String,
    pub source_path: Option<String>,
    pub archive_source: Option<ArchiveSourceRef>,
    pub mtime_ms: u64,
    pub target_lod: LodLevel,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ThumbReadyItem {
    pub id: String,
    pub lod_level: LodLevel,
    pub cache_path: String,
    pub asset_url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mtime_ms: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cache_version: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveEntry {
    pub entry_path: String,
    pub name: String,
    pub is_dir: bool,
    pub size: u64,
    pub mime_type: Option<String>,
    pub is_image: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginToggleState {
    pub enabled: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginsConfigFile {
    pub version: u32,
    pub frontend: BTreeMap<String, PluginToggleState>,
    pub backend: BTreeMap<String, PluginToggleState>,
}

impl Default for PluginsConfigFile {
    fn default() -> Self {
        Self {
            version: 1,
            frontend: BTreeMap::new(),
            backend: BTreeMap::new(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HostInfo {
    pub version: String,
    pub app_name: String,
    pub platform: String,
    pub cache_dir: String,
    pub config_dir: String,
    pub enabled_backend_plugins: Vec<String>,
    /// Factories registered in this build (including disabled ones).
    #[serde(default)]
    pub registered_backend_plugins: Vec<String>,
}

// ── Project Intelligence (3+1 model: File / EvolutionEdge / Material / DeliveryRecord) ──

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum WorkStage {
    Reference,
    Client,
    #[serde(rename = "3d")]
    ThreeD,
    Render,
    Design,
    Proposal,
    Production,
    Order,
    Archive,
    Other,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum FolderInferencePolicy {
    /// Full material discovery, evolution chain inference, folding, and stale alerts.
    Full,
    /// Passive role only: no automatic new materials or internal edges; allows
    /// matching existing materials, proposal PDF version folding, and sequence atlas folding.
    Passive,
    /// Skip all inference completely (pure browsing).
    Ignore,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderRule {
    pub pattern: String,
    pub stage: WorkStage,
    pub inference: FolderInferencePolicy,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub collapse_sequence: Option<bool>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum EvolutionKind {
    Version,
    Derive,
    Split,
    Export,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum EdgeConfidence {
    Confirmed,
    Inferred,
    Candidate,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EdgeOverride {
    pub source_rel_path: String,
    pub target_rel_path: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kind: Option<EvolutionKind>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IntelligenceOverrides {
    #[serde(default)]
    pub confirmed_edges: Vec<EdgeOverride>,
    #[serde(default)]
    pub rejected_edges: Vec<EdgeOverride>,
    #[serde(default)]
    pub material_aliases: BTreeMap<String, String>,
    #[serde(default)]
    pub file_materials: BTreeMap<String, Vec<String>>,
    #[serde(default)]
    pub ignored_materials: Vec<String>,
    #[serde(default)]
    pub dismissed_branches: Vec<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DeliveryKind {
    FactoryOrder,
    ClientReview,
    ClientConfirm,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeliveryFileSnapshot {
    pub rel_path: String,
    pub mtime_ms: u64,
    pub size: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeliveryRecord {
    pub id: String,
    pub kind: DeliveryKind,
    pub sent_at: String,
    pub recipient: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    #[serde(default)]
    pub files: Vec<DeliveryFileSnapshot>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectIntelligenceConfig {
    pub version: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub enabled: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fold_mode: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fold_categories: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expanded_fold_keys: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub separate_members: Option<Vec<String>>,
    #[serde(default)]
    pub folder_rules: Vec<FolderRule>,
    #[serde(default)]
    pub overrides: IntelligenceOverrides,
    #[serde(default)]
    pub deliveries: Vec<DeliveryRecord>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub planned_materials: Option<Vec<String>>,
}

impl Default for ProjectIntelligenceConfig {
    fn default() -> Self {
        Self {
            version: 1,
            enabled: None,
            fold_mode: None,
            fold_categories: None,
            expanded_fold_keys: None,
            separate_members: None,
            folder_rules: Vec::new(),
            overrides: IntelligenceOverrides::default(),
            deliveries: Vec::new(),
            planned_materials: None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AnalyzedFile {
    pub id: String,
    pub rel_path: String,
    pub folder_rel_path: String,
    pub name: String,
    pub ext: String,
    pub size: u64,
    pub mtime_ms: u64,
    pub first_seen_ms: u64,
    pub stage: WorkStage,
    pub policy: FolderInferencePolicy,
    pub core: String,
    pub code: Option<String>,
    pub version: u32,
    pub procs: Vec<String>,
    pub spec: Option<String>,
    pub is_backup: bool,
    pub is_noise: bool,
    pub is_package: bool,
    pub materials: Vec<String>,
    pub material_evidence: Option<String>,
    pub delivered: bool,
    pub needs_review: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EvolutionEdge {
    pub source_rel_path: String,
    pub target_rel_path: String,
    pub kind: EvolutionKind,
    pub confidence: EdgeConfidence,
    pub evidence: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MaterialBranchSummary {
    pub name: String,
    pub file_rel_paths: Vec<String>,
    pub latest_rel_path: Option<String>,
    pub highest_stage: WorkStage,
    pub delivered: bool,
    pub needs_review: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MaterialSummary {
    pub name: String,
    pub code: Option<String>,
    pub is_auxiliary: bool,
    pub sub_materials: Vec<String>,
    pub file_count: usize,
    pub has_design: bool,
    pub has_production: bool,
    pub has_order: bool,
    pub delivered: bool,
    pub needs_review: bool,
    pub latest_design_rel_path: Option<String>,
    pub latest_production_rel_path: Option<String>,
    pub latest_order_rel_path: Option<String>,
    pub file_rel_paths: Vec<String>,
    pub branches: Vec<MaterialBranchSummary>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FoldedFileGroup {
    pub primary_rel_path: String,
    pub hidden_rel_paths: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SequenceAtlasGroup {
    pub folder_rel_path: String,
    pub prefix: String,
    pub count: usize,
    pub cover_rel_path: String,
    pub member_rel_paths: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderFoldSummary {
    pub folder_rel_path: String,
    pub stage: WorkStage,
    pub policy: FolderInferencePolicy,
    pub total_count: usize,
    pub visible_count: usize,
    pub folded_groups: Vec<FoldedFileGroup>,
    pub atlas_groups: Vec<SequenceAtlasGroup>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DirectoryPairSummary {
    pub source_folder: String,
    pub target_folder: String,
    pub count: usize,
    pub pairs: Vec<EvolutionEdge>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum StaleAlertKind {
    UpstreamUpdated,
    ModifiedAfterDelivery,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StaleAlert {
    pub kind: StaleAlertKind,
    pub file_rel_path: String,
    pub source_rel_path: String,
    pub reason: String,
    pub source_mtime_ms: u64,
    pub target_mtime_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MaterialAliasSuggestion {
    pub source_name: String,
    pub target_name: String,
    pub reason: String,
    pub score: u8,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IntelligenceSnapshot {
    pub root_path: String,
    pub analyzed_at_ms: u64,
    pub total_files: usize,
    pub visible_files_after_fold: usize,
    pub files: Vec<AnalyzedFile>,
    pub edges: Vec<EvolutionEdge>,
    pub materials: Vec<MaterialSummary>,
    pub folder_folds: Vec<FolderFoldSummary>,
    pub directory_pairs: Vec<DirectoryPairSummary>,
    pub stale_alerts: Vec<StaleAlert>,
    #[serde(default)]
    pub alias_suggestions: Vec<MaterialAliasSuggestion>,
}

// ── Cross-project Public Archive (assets / scripted CDR templates / palettes) ──

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PublicArchiveKind {
    Asset,
    Template,
    Palette,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TemplateSlotKind {
    Text,
    Image,
    Color,
    Stroke,
    Toggle,
    Size,
    Frame,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TemplateSlotDescriptor {
    pub key: String,
    pub kind: TemplateSlotKind,
    pub label: String,
    pub page_index: u32,
    pub layer_name: String,
    #[serde(default)]
    pub default_value: String,
}

// ── Unified Asset Library (indexed + managed copy, backward-compatible with Public Archive v1/v2) ──

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AssetStorageMode {
    #[default]
    Managed,
    Indexed,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AssetSourceKind {
    #[default]
    Managed,
    WatchFolder,
    Pinned,
    EagleLibrary,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AssetOnlineStatus {
    #[default]
    Online,
    Offline,
    Missing,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AssetThumbState {
    #[default]
    None,
    Pending,
    Ready,
    Failed,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssetDiskIdentity {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub volume_serial: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub file_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fast_hash: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status: Option<AssetOnlineStatus>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssetDominantColor {
    pub hex: String,
    pub lab: [f32; 3],
    pub bucket: i32,
    pub weight: f32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssetSourceRoot {
    pub id: String,
    pub mode: AssetStorageMode,
    pub kind: AssetSourceKind,
    pub name: String,
    #[serde(default)]
    pub root_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub volume_serial: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub watch_enabled: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VirtualFolder {
    pub id: String,
    #[serde(default)]
    pub parent_id: Option<String>,
    pub name: String,
    pub order: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub icon: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub auto_tags: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TagGroup {
    pub id: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    pub order: i64,
    #[serde(default)]
    pub tags: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssetAnnotation {
    pub id: String,
    pub text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub x: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub y: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub width: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub height: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub time_ms: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssetUsageProject {
    pub name: String,
    pub root_path: String,
    pub used_at: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SmartFolder {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub filter: serde_json::Value,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub count: Option<u64>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PublicArchiveFileMeta {
    pub ext: String,
    /// True only for real, empty archive directory entries (legacy files omit this).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub is_directory: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub size_bytes: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mtime_ms: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub width_mm: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub height_mm: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub page_count: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub width_px: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub height_px: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub aspect_ratio: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub duration_ms: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thumb_state: Option<AssetThumbState>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thumb_key: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thumb_provider_ver: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PublicArchiveEntry {
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub collection: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub collection_path: Option<String>,
    pub kind: PublicArchiveKind,
    pub title: String,
    #[serde(default)]
    pub category: String,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub source_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub file_meta: Option<PublicArchiveFileMeta>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub template_slots: Option<Vec<TemplateSlotDescriptor>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub template_scanned_at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub palette_colors: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub origin_project: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub storage_mode: Option<AssetStorageMode>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub folder_ids: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rating: Option<u8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dominant_colors: Option<Vec<AssetDominantColor>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub disk_identity: Option<AssetDiskIdentity>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub trashed_at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub phash: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub annotations: Option<Vec<AssetAnnotation>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub usage_projects: Option<Vec<AssetUsageProject>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub extensions: Option<serde_json::Map<String, serde_json::Value>>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PublicArchiveStoreFile {
    pub version: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub storage_dir: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub vault_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub vault_name: Option<String>,
    #[serde(default)]
    pub groups: Vec<String>,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sources: Option<Vec<AssetSourceRoot>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub virtual_folders: Option<Vec<VirtualFolder>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub smart_folders: Option<Vec<SmartFolder>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub extensions: Option<serde_json::Map<String, serde_json::Value>>,
    // A truncated/malformed on-disk catalogue is not an empty library.
    pub entries: Vec<PublicArchiveEntry>,
    pub updated_at: String,
}

pub type AssetEntry = PublicArchiveEntry;
pub type AssetVaultStore = PublicArchiveStoreFile;
