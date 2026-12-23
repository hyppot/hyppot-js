// The SDKs' declarations import the shared DTO types from the private workspace package
// "@hyppot/types", which is never published. Copy those declarations into dist/types and point the
// imports at them, so each published package is self-contained for TypeScript users.
// The packages are "type": "module", so TypeScript reads their declarations as ES modules under
// moduleResolution node16/nodenext, which resolves relative imports only with the file extension:
// add it, or such projects get no types at all.
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';

// npm runs the build script in the directory of the package being built.
const root = process.cwd();
const dist = join(root, 'dist');
const typesSource = join(root, '..', 'hyppot-types', 'dist');
const typesTarget = join(dist, 'types');

mkdirSync(typesTarget, { recursive: true });
for (const file of readdirSync(typesSource).filter((name) => name.endsWith('.d.ts'))) {
  copyFileSync(join(typesSource, file), join(typesTarget, file));
}

const declarations = (dir) =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return declarations(path);
    return name.endsWith('.d.ts') ? [path] : [];
  });

const withExtension = (file, specifier) => {
  const path = join(dirname(file), specifier);
  if (existsSync(`${path}.d.ts`)) return `${specifier}.js`;
  if (existsSync(join(path, 'index.d.ts'))) return `${specifier}/index.js`;
  return specifier;
};

let rewritten = 0;
for (const file of declarations(dist)) {
  const source = readFileSync(file, 'utf8');
  let target = relative(dirname(file), join(typesTarget, 'index')).split(sep).join('/');
  if (!target.startsWith('.')) target = `./${target}`;
  const updated = source
    .replace(/(["'])@hyppot\/types\1/g, `$1${target}$1`)
    .replace(/(from\s+|import\()(["'])(\.\.?\/[^"']*?)\2/g, (_, prefix, quote, specifier) =>
      `${prefix}${quote}${withExtension(file, specifier)}${quote}`);
  if (updated !== source) {
    writeFileSync(file, updated);
    rewritten++;
  }
}

if (readdirSync(typesTarget).length === 0) {
  throw new Error(`No declarations found in ${typesSource}; build hyppot-types first.`);
}
console.log(`Inlined @hyppot/types into dist/types (${rewritten} declaration files updated).`);
