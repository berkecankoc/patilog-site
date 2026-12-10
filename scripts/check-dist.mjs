// Post-build checks for the static site. Run after `npm run build`.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

const DIST = resolve('dist');
const BASE = '/patilog-site/';
// These URLs are entered in the App Store and Google Play and must keep working.
const REQUIRED = ['', 'tr/', 'privacy/', 'tr/privacy/', 'support/', 'tr/support/'];

const errors = [];

const walk = (dir) =>
	readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
		e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)],
	);

if (!existsSync(DIST)) {
	console.error('dist/ not found. Run `npm run build` first.');
	process.exit(1);
}

for (const route of REQUIRED) {
	const file = join(DIST, route, 'index.html');
	if (!existsSync(file)) {
		errors.push(`missing required page ${BASE}${route}`);
		continue;
	}
	const html = readFileSync(file, 'utf8');
	const lang = route.startsWith('tr/') ? 'tr' : 'en';
	if (!html.includes(`<html lang="${lang}"`)) errors.push(`${BASE}${route}: expected lang="${lang}"`);
	if (!/<title>[^<]+<\/title>/.test(html)) errors.push(`${BASE}${route}: missing <title>`);
	if (!/<meta name="description" content="[^"]+"/.test(html)) errors.push(`${BASE}${route}: missing meta description`);
}

// GitHub Pages shows this file for any missing URL; without it visitors get GitHub's generic 404.
const notFound = join(DIST, '404.html');
if (!existsSync(notFound)) errors.push('missing 404.html');
else if (!readFileSync(notFound, 'utf8').includes('<meta name="robots" content="noindex"')) errors.push('404.html: missing noindex');

const isExternal =(ref) => /^([a-z]+:)?\/\//i.test(ref);

// Resolves an internal reference to a file in dist/, or returns null.
function targetFile(ref, fromFile) {
	const path = decodeURIComponent(ref.split(/[?#]/)[0]);
	let abs;
	if (path.startsWith(BASE)) abs = join(DIST, path.slice(BASE.length));
	else if (path.startsWith('/')) return null; // Outside the base path: would 404 on GitHub Pages.
	else abs = resolve(dirname(fromFile), path);
	return path.endsWith('/') ? join(abs, 'index.html') : abs;
}

function checkInternal(ref, file, rel) {
	const target = targetFile(ref, file);
	if (!target || !existsSync(target)) errors.push(`${rel}: broken internal link ${ref}`);
}

// Something the browser fetches without a click: it must come from this site.
function checkResource(ref, file, rel) {
	if (isExternal(ref)) errors.push(`${rel}: external resource ${ref}`);
	else checkInternal(ref, file, rel);
}

// Network-capable code in an inline script or a .js file (e.g. a pasted analytics loader).
const NETWORK_CODE = /https?:|\/\/[a-z0-9]|createElement\(\s*['"]script|fetch\(|sendBeacon|XMLHttpRequest|WebSocket|import\(/i;

// Attributes that make the browser load or send something. xmlns and similar identifiers are
// not listed: they hold absolute URLs but never cause a request.
const URL_ATTRS = /\s(?:xlink:)?(href|src|srcset|imagesrcset|poster|data|action|formaction|ping|background)="([^"]*)"/gi;

for (const file of walk(DIST).filter((f) => /\.(html|css|js)$/.test(f))) {
	const rel = relative(DIST, file);
	const text = readFileSync(file, 'utf8');

	// The site's only JavaScript is inline; a generated script file must not reach the network.
	if (file.endsWith('.js')) {
		if (NETWORK_CODE.test(text)) errors.push(`${rel}: script contains network-capable code`);
		continue;
	}

	if (text.includes('{{')) errors.push(`${rel}: unfilled {{placeholder}}`);

	// Only small first-party inline scripts are allowed; nothing may be loaded from a src.
	if (/<script\b[^>]*\bsrc=/i.test(text)) errors.push(`${rel}: script loaded from a src`);
	// Inline scripts must not reach the network either (e.g. a pasted analytics loader).
	for (const [, code] of text.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)) {
		if (NETWORK_CODE.test(code)) errors.push(`${rel}: inline script contains network-capable code`);
	}

	// The privacy policy promises no third-party requests: resources (images, styles, fonts,
	// icons...) must come from this site. Plain <a href> navigation links may point elsewhere.
	for (const [tag, name] of text.matchAll(/<([a-z][a-z0-9-]*)\b[^>]*>/gi)) {
		for (const [, attr, value] of tag.matchAll(URL_ATTRS)) {
			const refs = /srcset$/i.test(attr) ? value.split(',').map((s) => s.trim().split(/\s+/)[0]) : [value];
			for (const ref of refs) {
				if (!ref || /^(#|mailto:|data:)/.test(ref)) continue;
				if (name.toLowerCase() === 'a' && attr.toLowerCase() === 'href') {
					if (/^http:/i.test(ref)) errors.push(`${rel}: insecure link ${ref}`);
					else if (!isExternal(ref)) checkInternal(ref, file, rel);
				} else checkResource(ref, file, rel);
			}
		}
		// The site has no redirects; a meta refresh leaves the page on its own, and its target
		// can be written in several ways, so any refresh fails.
		if (name.toLowerCase() === 'meta' && /\shttp-equiv="refresh"/i.test(tag)) errors.push(`${rel}: meta refresh`);
	}
	// CSS url(...) and @import with a plain string (e.g. a pasted Google Fonts line).
	// CSS keywords are case-insensitive, and inline style attributes are not minified.
	const cssRefs = [...text.matchAll(/url\(([^)]+)\)/gi), ...text.matchAll(/@import\s*(["'][^"']*["'])/gi)];
	for (const [, raw] of cssRefs) {
		const ref = raw.trim().replace(/^['"]|['"]$/g, '');
		if (!ref || ref.startsWith('data:') || ref.startsWith('#')) continue;
		checkResource(ref, file, rel);
	}
}

for (const e of errors) console.error(`error: ${e}`);
if (errors.length) process.exit(1);
console.log(`dist OK: ${REQUIRED.length} required pages, no external resources or script sources, internal links resolve, no placeholders.`);
