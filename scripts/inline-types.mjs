// The SDKs' declarations import the shared DTO types from the private workspace package
// "@hyppot/types", which is never published. Copy those declarations into dist/types and point the
// imports at them, so each published package is self-contained for TypeScript users.
import { copyFileSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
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
    if (statSync(path).isDirectory()) return path === typesTarget ? [] : declarations(path);
    return name.endsWith('.d.ts') ? [path] : [];
  });

let rewritten = 0;
for (const file of declarations(dist)) {
  const source = readFileSync(file, 'utf8');
  let target = relative(dirname(file), join(typesTarget, 'index')).split(sep).join('/');
  if (!target.startsWith('.')) target = `./${target}`;
  const updated = source.replace(/(["'])@hyppot\/types\1/g, `$1${target}$1`);
  if (updated !== source) {
    writeFileSync(file, updated);
    rewritten++;
  }
}

if (readdirSync(typesTarget).length === 0) {
  throw new Error(`No declarations found in ${typesSource}; build hyppot-types first.`);
}
console.log(`Inlined @hyppot/types into dist/types (${rewritten} declaration files updated).`);
