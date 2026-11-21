mod tokenizer;

use tokenizer::tokenizer::Tokenizer;

fn main() {
    let tokenizer = Tokenizer::new("* Hello world", 0);

    tokenizer.for_each(|token| {
        println!("Token: {:?}", token);
    });
}
