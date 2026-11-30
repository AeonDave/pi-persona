import assert from "node:assert/strict";
import { cp, mkdir, readFile, realpath, symlink } from "node:fs/promises";
import { findPackageJSON } from "node:module";
import { basename, dirname, join, relative } from "node:path";
import { pathToFileURL } from "node:url";

interface Manifest {
	dependencies?: Record<string, string>;
	optionalDependencies?: Record<string, string>;
	peerDependencies?: Record<string, string>;
	peerDependenciesMeta?: Record<string, { optional?: boolean }>;
}

/** Snapshot the selected installation without reinstalling ranges or bringing unrelated packages
 * along. Each original package instance has one physical copy; its links stay inside this fixture. */
export async function copyHostInstallation(source: string, installation: string): Promise<number> {
	const copies = new Map([[await realpath(source), join(installation, "node_modules", "@earendil-works", "pi-coding-agent")]]);
	// Map iteration visits packages discovered by earlier iterations, including shared/cyclic graphs.
	for (const [original, copy] of copies) {
		const manifest: Manifest = JSON.parse(await readFile(join(original, "package.json"), "utf8"));
		const modules = join(original, "node_modules");
		await cp(original, copy, { recursive: true, dereference: true, filter: (path) => path !== modules });
		const names = Object.keys({ ...manifest.dependencies, ...manifest.optionalDependencies, ...manifest.peerDependencies });
		for (const name of names) {
			assert.match(name, /^(?:@[a-z0-9_~-][a-z0-9._~-]*\/)?[a-z0-9_~-][a-z0-9._~-]*$/i, `Invalid dependency name in ${original}: ${name}`);
			let resolved: string | undefined;
			try {
				resolved = findPackageJSON(name, pathToFileURL(join(original, "package.json")));
			} catch (error) {
				const optional = Object.hasOwn(manifest.optionalDependencies ?? {}, name)
					|| (!Object.hasOwn(manifest.dependencies ?? {}, name) && manifest.peerDependenciesMeta?.[name]?.optional);
				if (optional && (error as NodeJS.ErrnoException).code === "ERR_MODULE_NOT_FOUND") continue;
				throw error;
			}
			assert.ok(resolved, `Unresolved host dependency ${name} from ${original}`);
			const packageDir = await realpath(dirname(resolved));
			let target = copies.get(packageDir);
			if (!target) {
				target = join(installation, "host-dependencies", String(copies.size), basename(packageDir));
				copies.set(packageDir, target);
			}
			const link = join(copy, "node_modules", name);
			await mkdir(dirname(link), { recursive: true });
			if (process.platform === "win32") await symlink(target, link, "junction");
			else await symlink(relative(dirname(link), target), link, "dir");
		}
	}
	return copies.size;
}
