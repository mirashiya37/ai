import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const SRC_CORE = path.resolve(ROOT, 'src/core');
const SRC_BUILTIN = path.resolve(ROOT, 'src/builtin');
const SRC_EXTENSIONS = path.resolve(ROOT, 'src/extensions');

const IMPORT_RE =
	/(?:^|[;\n])\s*(?:import|export)\s+(?:type\s+)?(?:[^;]*?\s+from\s+)?['"]([^'"]+)['"]|import\s*\(\s*['"]([^'"]+)['"]\s*\)/g;
const BIND_THIS_RE = /^\s*@bindThis\b/m;

function walkTsFiles(dir) {
	if (!fs.existsSync(dir)) return [];
	const out = [];
	for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
		const full = path.join(dir, entry.name);
		if (entry.isDirectory()) {
			out.push(...walkTsFiles(full));
		} else if (entry.isFile() && entry.name.endsWith('.ts')) {
			out.push(full);
		}
	}
	return out;
}

function isInside(targetPath, baseDir) {
	const rel = path.relative(baseDir, targetPath);
	return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

function checkLayer(layerName, layerDir, allowedDirs) {
	const violations = [];
	for (const file of walkTsFiles(layerDir)) {
		const content = fs.readFileSync(file, 'utf8');
		const relFile = path.relative(ROOT, file);

		if (BIND_THIS_RE.test(content)) {
			violations.push(`${relFile}: @bindThis decorator is forbidden in ${layerName}`);
		}

		for (const match of content.matchAll(IMPORT_RE)) {
			const spec = match[1] ?? match[2];
			if (!spec) continue;
			if (spec.startsWith('@/')) {
				violations.push(`${relFile}: legacy path alias '${spec}' is forbidden in ${layerName}`);
				continue;
			}
			if (!spec.startsWith('.')) continue;

			const resolved = path.resolve(path.dirname(file), spec);
			const allowed = allowedDirs.some((dir) => isInside(resolved, dir));
			if (!allowed) {
				violations.push(
					`${relFile}: forbidden import '${spec}' (resolved: ${path.relative(ROOT, resolved)})`,
				);
			}
		}
	}
	return violations;
}

const violations = [
	...checkLayer('src/core', SRC_CORE, [SRC_CORE]),
	...checkLayer('src/builtin', SRC_BUILTIN, [SRC_CORE, SRC_BUILTIN]),
	...checkLayer('src/extensions', SRC_EXTENSIONS, [SRC_CORE, SRC_BUILTIN, SRC_EXTENSIONS]),
];

if (violations.length > 0) {
	console.error('v2 layer boundary / @bindThis rule violations detected:');
	for (const v of violations) {
		console.error(`  - ${v}`);
	}
	process.exit(1);
}

console.log('v2 layer boundary check passed.');
