use serde::Serialize;
use tsify_next::Tsify;

macro_rules! node_types {
    ($($variant:ident => $wire:literal,)+) => {
        #[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Tsify)]
        #[tsify(into_wasm_abi)]
        pub enum NodeType {
            $($variant,)+
        }

        impl NodeType {
            pub const ALL: &[NodeType] = &[$(Self::$variant,)+];

            pub fn as_str(&self) -> &'static str {
                match self {
                    $(Self::$variant => $wire,)+
                }
            }
        }
    };
}

node_types! {
    Root => "root",
    Headline => "headline",
    Section => "section",
    Title => "title",
    Paragraph => "paragraph",
    Text => "text",
    Bold => "bold",
    Italic => "italic",
    Underline => "underline",
    StrikeThrough => "crossed",
    InlineCode => "inlineCode",
    Verbatim => "verbatim",
    Entity => "entity",
    LatexFragment => "latexFragment",
    LatexEnvironment => "latexEnvironment",
    Operator => "operator",
    Indent => "indent",
    NewLine => "newLine",
    Unresolved => "unresolved",
    Checkbox => "checkbox",
    HorizontalRule => "horizontalRule",
    TodoKeyword => "todoKeyword",
    Priority => "priority",
    TagList => "tagList",
    Planning => "planning",
    PlanningKeyword => "planningKeyword",
    Date => "date",
    DateRange => "dateRange",
    Clock => "clock",
    ClockKeyword => "clockKeyword",
    ClockDuration => "clockDuration",
    Link => "link",
    RawLink => "rawLink",
    LinkUrl => "linkUrl",
    LinkName => "linkName",
    List => "list",
    ListItem => "listItem",
    ListTag => "listTag",
    Progress => "progress",
    Keyword => "keyword",
    Comment => "comment",
    FixedWidth => "fixedWidth",
    Drawer => "drawer",
    PropertyDrawer => "propertyDrawer",
    Property => "property",
    BlockProperty => "blockProperty",
    InlineHtml => "inlineHtml",
    SrcBlock => "srcBlock",
    QuoteBlock => "quoteBlock",
    ExampleBlock => "exampleBlock",
    HtmlBlock => "htmlBlock",
    ExportBlock => "exportBlock",
    CommentBlock => "commentBlock",
    LineBreak => "lineBreak",
    VerseBlock => "verseBlock",
    ExportSnippet => "exportSnippet",
    Target => "target",
    RadioTarget => "radioTarget",
    Macro => "macro",
    Subscript => "subscript",
    Superscript => "superscript",
    FootnoteReference => "footnoteReference",
    InlineSrcBlock => "inlineSrcBlock",
    InlineBabelCall => "inlineBabelCall",
    DiarySexp => "diarySexp",
    BabelCall => "babelCall",
    FootnoteDefinition => "footnoteDefinition",
    DynamicBlock => "dynamicBlock",
    CustomBlock => "customBlock",
    BlockHeader => "blockHeader",
    BlockBody => "blockBody",
    BlockFooter => "blockFooter",
    SrcLanguage => "srcLanguage",
    HeaderArg => "headerArg",
    Table => "table",
    TableRow => "tableRow",
    TableCell => "tableCell",
    TableDelimiter => "tableDelimiter",
}
