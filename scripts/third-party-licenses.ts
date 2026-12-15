// Vite plugin that writes THIRD_PARTY_LICENSES.txt into the build output,
// with the license of every npm package actually bundled into the extension
// (cheerio and its dependencies, WXT's runtime helpers...). MIT/BSD licenses
// require their notice to travel with redistributed copies.
//
// WXT runs one Vite build per entrypoint group in the same process, so the
// packages are accumulated across builds and every build re-emits the file:
// the last one to run writes the complete list.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import type { Plugin } from 'vite';

const FILE_NAME = 'THIRD_PARTY_LICENSES.txt';
const LICENSE_FILE = /^(licen[cs]e|copying)(\.(md|txt))?$/i;

/** Package roots (absolute paths) seen in any build so far. */
const packageRoots = new Set<string>();

/** Root of the innermost node_modules package a module id belongs to. */
function packageRoot(moduleId: string): string | null {
  const path = moduleId.replace(/^\0/, '').split('?')[0];
  const marker = `${sep}node_modules${sep}`;
  const at = path.lastIndexOf(marker);
  if (at < 0) return null;
  const rest = path.slice(at + marker.length).split(sep);
  const nameParts = rest[0]?.startsWith('@') ? rest.slice(0, 2) : rest.slice(0, 1);
  if (nameParts.length === 0 || !nameParts.every(Boolean)) return null;
  return join(path.slice(0, at + marker.length), ...nameParts);
}

// Standard texts, for packages that declare MIT or ISC in package.json but
// don't ship a license file. <holder> is the package's author.
const TEMPLATES: Record<string, string> = {
  MIT: `MIT License

Copyright (c) <holder>

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`,
  ISC: `ISC License

Copyright (c) <holder>

Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted, provided that the above
copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH
REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY
AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT,
INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM
LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR
OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR
PERFORMANCE OF THIS SOFTWARE.`,
};

/** Author name only: "Name <mail> (url)" strings and { name } objects. */
function authorName(author: unknown): string | null {
  if (typeof author === 'string') return author.replace(/\s*[<(].*$/, '').trim() || null;
  if (author && typeof author === 'object' && 'name' in author) {
    const name = (author as { name?: unknown }).name;
    return typeof name === 'string' ? name : null;
  }
  return null;
}

function describe(root: string): { key: string; text: string } | null {
  const pkgPath = join(root, 'package.json');
  if (!existsSync(pkgPath)) return null;
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as {
    name?: string;
    version?: string;
    license?: string;
    homepage?: string;
    author?: unknown;
  };
  const name = pkg.name ?? root.split(sep).pop() ?? root;
  const licenseFile = readdirSync(root).find((f) => LICENSE_FILE.test(f));
  const template = pkg.license ? TEMPLATES[pkg.license] : undefined;
  const holder = authorName(pkg.author) ?? `the ${name} authors`;
  const body = licenseFile
    ? readFileSync(join(root, licenseFile), 'utf8').trim()
    : template
      ? `(No license file ships with the package; standard ${pkg.license} text.)\n\n` +
        template.replace('<holder>', holder)
      : `License: ${pkg.license ?? 'unknown'} (no license file shipped with the package)`;
  const header = [
    `${name}@${pkg.version ?? '?'}`,
    `License: ${pkg.license ?? 'unknown'}`,
    pkg.homepage ? `Homepage: ${pkg.homepage}` : null,
  ]
    .filter(Boolean)
    .join('\n');
  return { key: name, text: `${header}\n\n${body}` };
}

function render(): string {
  const entries = new Map<string, string>();
  for (const root of packageRoots) {
    const entry = describe(root);
    if (entry && !entries.has(entry.key)) entries.set(entry.key, entry.text);
  }
  const sorted = [...entries.entries()].sort(([a], [b]) => a.localeCompare(b));
  const rule = '\n\n' + '='.repeat(78) + '\n\n';
  return (
    'This extension bundles the following third-party packages.\n' +
    'Their licenses are reproduced below.' +
    rule +
    sorted.map(([, text]) => text).join(rule) +
    '\n'
  );
}

export function thirdPartyLicenses(): Plugin {
  return {
    name: 'third-party-licenses',
    apply: 'build',
    generateBundle(_options, bundle) {
      for (const chunk of Object.values(bundle)) {
        if (chunk.type !== 'chunk') continue;
        for (const id of Object.keys(chunk.modules)) {
          const root = packageRoot(id);
          if (root) packageRoots.add(root);
        }
      }
      if (packageRoots.size === 0) return;
      this.emitFile({ type: 'asset', fileName: FILE_NAME, source: render() });
    },
  };
}
