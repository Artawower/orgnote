use serde::{Deserialize, Serialize};

const DEFAULT_IMAGE_EXTENSIONS: &[&str] = &[
    ".ase", ".art", ".bmp", ".blp", ".cd5", ".cit", ".cpt", ".cr2", ".cut", ".dds", ".dib",
    ".djvu", ".egt", ".exif", ".gif", ".gpl", ".grf", ".icns", ".ico", ".iff", ".jng", ".jpeg",
    ".jpg", ".jfif", ".jp2", ".jps", ".lbm", ".max", ".miff", ".mng", ".msp", ".nef", ".nitf",
    ".ota", ".pbm", ".pc1", ".pc2", ".pc3", ".pcf", ".pcx", ".pdn", ".pgm", ".PI1", ".PI2", ".PI3",
    ".pict", ".pct", ".pnm", ".pns", ".ppm", ".psb", ".psd", ".pdd", ".psp", ".px", ".pxm", ".pxr",
    ".qfx", ".raw", ".rle", ".sct", ".sgi", ".rgb", ".int", ".bw", ".tga", ".tiff", ".tif", ".vtf",
    ".xbm", ".xcf", ".xpm", ".3dv", ".amf", ".ai", ".awg", ".cgm", ".cdr", ".cmx", ".dxf", ".e2d",
    ".egt", ".eps", ".fs", ".gbr", ".odg", ".svg", ".stl", ".vrml", ".x3d", ".sxd", ".v2d", ".vnd",
    ".wmf", ".emf", ".art", ".xar", ".png", ".webp", ".jxr", ".hdp", ".wdp", ".cur", ".ecw",
    ".iff", ".lbm", ".liff", ".nrrd", ".pam", ".pcx", ".pgf", ".sgi", ".rgb", ".rgba", ".bw",
    ".int", ".inta", ".sid", ".ras", ".sun", ".tga", ".heic", ".heif",
];

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ParserConfig {
    pub todo_keywords: Vec<String>,
    pub img_extensions: Vec<String>,
}

impl Default for ParserConfig {
    fn default() -> Self {
        Self {
            todo_keywords: [
                "TODO", "DONE", "HOLD", "CANCELED", "WAIT", "IDEA", "KILL", "REJECTED",
            ]
            .into_iter()
            .map(str::to_string)
            .collect(),
            img_extensions: DEFAULT_IMAGE_EXTENSIONS
                .iter()
                .map(|extension| extension.to_string())
                .collect(),
        }
    }
}
