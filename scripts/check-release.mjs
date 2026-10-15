import { readFileSync } from 'node:fs';

const tag = process.argv[2];
if (!/^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(tag ?? '')) {
  throw new Error('Release tags must be stable SemVer, for example v1.1.0');
}
const version = tag.slice(1);
const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
const lock = JSON.parse(readFileSync('package-lock.json', 'utf8'));
if (pkg.version !== version || lock.version !== version || lock.packages[''].version !== version) {
  throw new Error(`Tag ${tag} must match package.json and both package-lock.json root versions`);
}
console.log(`Validated release ${tag}`);
