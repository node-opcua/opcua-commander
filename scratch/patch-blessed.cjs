// Makes blessed work inside one bundled file: it changes node_modules/blessed before tsup runs.
// - the widgets are required by name, so that the bundler can see them
// - the terminal and font files are read from "usr", next to the bundle (see post-bundle.cjs)
// The build stops here when a patch does not apply: the bundle would be built, and would not work.
const fs = require('fs');
const path = require('path');

const root = path.join(process.cwd(), 'node_modules', 'blessed', 'lib');

const classes = [
  'Node', 'Screen', 'Element', 'Box', 'Text', 'Line', 'ScrollableBox',
  'ScrollableText', 'BigText', 'List', 'Form', 'Input', 'Textarea',
  'Textbox', 'Button', 'ProgressBar', 'FileManager', 'Checkbox',
  'RadioSet', 'RadioButton', 'Prompt', 'Question', 'Message',
  'Loading', 'Listbar', 'Log', 'Table', 'ListTable', 'Terminal',
  'Image', 'ANSIImage', 'OverlayImage', 'Video', 'Layout'
];

const requires = classes.map(name => {
  const file = name.toLowerCase();
  return `widget['${name}'] = widget['${file}'] = require('./widgets/${file}');`;
}).join('\n');

// "from" is replaced; afterwards the file must contain "to", and nothing that matches "from"
const patches = [
  {
    file: 'widget.js',
    from: /widget\.classes\.forEach\(function\(name\) \{[\s\S]+?\}\);/g,
    to: requires,
  },
  { file: 'tput.js', from: /__dirname \+ '\/\.\.\/usr/g, to: "__dirname + '/usr" },
  { file: path.join('widgets', 'bigtext.js'), from: /__dirname \+ '\/\.\.\/\.\.\/usr/g, to: "__dirname + '/usr" },
];

for (const { file, from, to } of patches) {
  const name = path.join('blessed', 'lib', file);
  const target = path.join(root, file);
  if (!fs.existsSync(target)) {
    console.error(`Cannot patch ${name}: the file does not exist. Run "npm ci" first.`);
    process.exit(1);
  }
  const source = fs.readFileSync(target, 'utf8');
  const patched = source.replace(from, () => to);
  if (!patched.includes(to)) {
    console.error(`Cannot patch ${name}: the code to replace was not found. Has blessed changed?`);
    process.exit(1);
  }
  if (patched === source) {
    console.log(`${name} is already patched`);
  } else {
    fs.writeFileSync(target, patched);
    console.log(`Patched ${name}`);
  }
}
