use orgnote_parser::tools::typescript::node_type_enum;

const GENERATED_ENUM: &str = include_str!("../../orgnote-api/src/parser/model/node-type.ts");

#[test]
fn typescript_node_type_enum_matches_the_rust_node_types() {
    assert_eq!(
        GENERATED_ENUM,
        node_type_enum(),
        "orgnote-api node-type.ts is stale: run `just generate-node-types` in orgnote-parser"
    );
}
