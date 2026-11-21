import { initParserSync } from '../runtime';
import { readParserWasm } from './wasm-bytes';

initParserSync(readParserWasm());
