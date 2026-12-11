use crate::parser::nesting::{can_parse_block_body, nesting_depth};
use crate::parser::parser::Parser;
use crate::types::{arena::Arena, config::ParserConfig, node::NodeId, node_type::NodeType};

fn has_org_content(node_type: NodeType) -> bool {
    matches!(
        node_type,
        NodeType::QuoteBlock | NodeType::VerseBlock | NodeType::CustomBlock
    )
}

pub struct BodyJob {
    body_id: NodeId,
    offset: usize,
    stage: BodyStage,
}

enum BodyStage {
    Parsing(Box<Parser>),
    Grafting(Box<Graft>),
}

pub fn start_body(
    arena: &Arena,
    block_id: NodeId,
    body_id: NodeId,
    config: &ParserConfig,
) -> Option<BodyJob> {
    let attached = arena.get(block_id).children.contains(&body_id);
    if !attached || !has_org_content(arena.get(block_id).node_type) {
        return None;
    }
    if !can_parse_block_body(arena, body_id) {
        return None;
    }
    let text = arena.raw_value(body_id);
    let base = nesting_depth(arena, body_id);
    let parser = Parser::nested(&text, config.clone(), base);
    Some(BodyJob {
        body_id,
        offset: arena.get(body_id).start,
        stage: BodyStage::Parsing(Box::new(parser)),
    })
}

impl BodyJob {
    pub fn step(&mut self, arena: &mut Arena, budget: usize) -> bool {
        match &mut self.stage {
            BodyStage::Parsing(parser) => {
                if parser.advance(budget) {
                    let parser = std::mem::replace(parser, Box::new(Parser::new("")));
                    let graft = Graft::new(parser.into_raw_arena(), self.body_id, self.offset);
                    self.stage = BodyStage::Grafting(Box::new(graft));
                }
                false
            }
            BodyStage::Grafting(graft) => graft.step(arena, budget),
        }
    }
}

struct Frame {
    copy: NodeId,
    title: Option<NodeId>,
    section: Option<NodeId>,
    title_copy: Option<NodeId>,
    section_copy: Option<NodeId>,
    children: Vec<NodeId>,
    next_child: usize,
    copied_children: Vec<NodeId>,
}

impl Frame {
    fn new(copy: NodeId, children: Vec<NodeId>) -> Self {
        Self {
            copy,
            title: None,
            section: None,
            title_copy: None,
            section_copy: None,
            children,
            next_child: 0,
            copied_children: Vec::new(),
        }
    }

    fn next_part(&mut self) -> Part {
        if let (Some(title), None) = (self.title, self.title_copy) {
            return Part::Title(title);
        }
        if let (Some(section), None) = (self.section, self.section_copy) {
            return Part::Section(section);
        }
        let Some(&child) = self.children.get(self.next_child) else {
            return Part::Done;
        };
        self.next_child += 1;
        if Some(child) == self.title {
            return Part::Reused(self.title_copy);
        }
        if Some(child) == self.section {
            return Part::Reused(self.section_copy);
        }
        Part::Child(child)
    }

    fn finish(self, target: &mut Arena) {
        let node = target.get_mut(self.copy);
        node.children = self.copied_children;
        if self.title_copy.is_some() {
            node.title = self.title_copy;
        }
        if self.section_copy.is_some() {
            node.section = self.section_copy;
        }
    }
}

enum Part {
    Title(NodeId),
    Section(NodeId),
    Child(NodeId),
    Reused(Option<NodeId>),
    Done,
}

struct Graft {
    source: Arena,
    offset: usize,
    stack: Vec<Frame>,
}

impl Graft {
    fn new(mut source: Arena, body_id: NodeId, offset: usize) -> Self {
        let root = source.root_id();
        let children = std::mem::take(&mut source.get_mut(root).children);
        Self {
            source,
            offset,
            stack: vec![Frame::new(body_id, children)],
        }
    }

    fn step(&mut self, target: &mut Arena, budget: usize) -> bool {
        for _ in 0..budget {
            let Some(frame) = self.stack.last_mut() else {
                return true;
            };
            match frame.next_part() {
                Part::Title(id) => {
                    let copy = self.copy(target, id);
                    self.below_top().title_copy = Some(copy);
                }
                Part::Section(id) => {
                    let copy = self.copy(target, id);
                    self.below_top().section_copy = Some(copy);
                }
                Part::Child(id) => {
                    let copy = self.copy(target, id);
                    self.below_top().copied_children.push(copy);
                }
                Part::Reused(copy) => frame.copied_children.extend(copy),
                Part::Done => {
                    let frame = self.stack.pop().expect("the frame just read");
                    frame.finish(target);
                }
            }
        }
        self.stack.is_empty()
    }

    fn below_top(&mut self) -> &mut Frame {
        let index = self.stack.len() - 2;
        &mut self.stack[index]
    }

    fn copy(&mut self, target: &mut Arena, id: NodeId) -> NodeId {
        let parent = self.stack.last().map(|frame| frame.copy);
        let source_node = self.source.get_mut(id);
        let children = std::mem::take(&mut source_node.children);
        let title = source_node.title.take();
        let section = source_node.section.take();
        let mut node = source_node.clone();
        node.start += self.offset;
        node.end += self.offset;
        node.parent = parent;
        let copy = target.alloc(node);
        let mut frame = Frame::new(copy, children);
        frame.title = title;
        frame.section = section;
        self.stack.push(frame);
        copy
    }
}
