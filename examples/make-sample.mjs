// Turns a recording made on your machine into a sample that can be shared:
//   node examples/make-sample.mjs recording.json examples/sessions/before.json "Example app, iOS simulator"
// Removes the machine's directory names and unneeded digits. Nothing is invented.
import {readFileSync, writeFileSync} from 'node:fs';

const [input, output, label] = process.argv.slice(2);
if (!input || !output || !label) {
  console.error('usage: make-sample.mjs <recording.json> <sample.json> <label>');
  process.exit(2);
}
const scrub = (key, value) => {
  if (typeof value === 'number') return Math.round(value * 1000) / 1000;
  if (key !== 'file' || typeof value !== 'string') return value;
  const library = value.lastIndexOf('/node_modules/');
  return library >= 0 ? `/app${value.slice(library)}` : `/app/${value.split('/').pop()}`;
};
const session = JSON.parse(readFileSync(input, 'utf8'));
writeFileSync(output, JSON.stringify({...session, label}, scrub));
