import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'src');
const DIST = path.join(ROOT, 'dist');
const MAX_GZIP_BYTES = 15 * 1024;

function stripLocalModuleLinks(code) {
  return code.replace(
    /^(?:import|export)\s*(?:\*|\{[\s\S]*?\})\s*from\s*['"]\.\/[^'"]+['"];?\s*\n?/gm,
    '',
  );
}

/**
 * Strip JS comments and redundant whitespace while preserving strings, regexes, and template literals.
 */
function minifyJsSafe(source) {
  let out = '';
  let i = 0;
  const len = source.length;
  let lastNonWs = '';

  const isIdent = (ch) => /[A-Za-z0-9_$#]/.test(ch);

  while (i < len) {
    const ch = source[i];
    const next = source[i + 1];

    if (ch === '/' && next === '/') {
      i += 2;
      while (i < len && source[i] !== '\n') i++;
      continue;
    }

    if (ch === '/' && next === '*') {
      i += 2;
      while (i < len && !(source[i] === '*' && source[i + 1] === '/')) i++;
      i += 2;
      continue;
    }

    if (ch === "'" || ch === '"' || ch === '`') {
      const quote = ch;
      let literal = ch;
      i++;
      while (i < len) {
        const c = source[i];
        literal += c;
        if (c === '\\') {
          i++;
          if (i < len) literal += source[i];
          i++;
          continue;
        }
        if (c === quote) {
          i++;
          break;
        }
        i++;
      }
      if (quote === '`') {
        literal = literal.replace(/\n[ \t]+/g, '\n');
      }
      out += literal;
      lastNonWs = quote;
      continue;
    }

    if (/\s/.test(ch)) {
      let hasNewline = ch === '\n';
      while (i + 1 < len && /\s/.test(source[i + 1])) {
        i++;
        if (source[i] === '\n') hasNewline = true;
      }
      const nextChar = source[i + 1] || '';
      if (hasNewline) {
        if (
          isIdent(lastNonWs) ||
          lastNonWs === ')' ||
          lastNonWs === ']' ||
          lastNonWs === '}' ||
          lastNonWs === "'" ||
          lastNonWs === '"' ||
          lastNonWs === '`'
        ) {
          if (![';', ',', '.', ')', ']', '}', ':', '?'].includes(nextChar)) {
            out += '\n';
          }
        }
      } else if (
        (lastNonWs === '+' && nextChar === '+') ||
        (lastNonWs === '-' && nextChar === '-') ||
        (isIdent(lastNonWs) &&
          (isIdent(nextChar) || ['{', '(', '[', "'", '"', '`'].includes(nextChar)))
      ) {
        out += ' ';
      }
      i++;
      continue;
    }

    out += ch;
    lastNonWs = ch;
    i++;
  }

  return out.trim() + '\n';
}

const mathSrc = stripLocalModuleLinks(fs.readFileSync(path.join(SRC, 'math.js'), 'utf8'));
const indexSrc = stripLocalModuleLinks(fs.readFileSync(path.join(SRC, 'index.js'), 'utf8'));

const banner = '// relight-portrait (MIT License) — zero-dependency WebGL 2.5D relighting component\n';
const bundled = `${banner}${mathSrc.trim()}\n\n${indexSrc.trim()}\n`;
const minified = `${banner}${minifyJsSafe(bundled)}`;

fs.mkdirSync(DIST, { recursive: true });
const bundlePath = path.join(DIST, 'relight-portrait.js');
const minPath = path.join(DIST, 'relight-portrait.min.js');
const dtsPath = path.join(DIST, 'relight-portrait.d.ts');

fs.writeFileSync(bundlePath, bundled);
fs.writeFileSync(minPath, minified);
fs.copyFileSync(path.join(SRC, 'index.d.ts'), dtsPath);

execFileSync(process.execPath, ['--check', bundlePath], { stdio: 'inherit' });
execFileSync(process.execPath, ['--check', minPath], { stdio: 'inherit' });

const rawBytes = Buffer.byteLength(bundled);
const minBytes = Buffer.byteLength(minified);
const rawGzip = zlib.gzipSync(bundled, { level: 9 }).length;
const minGzip = zlib.gzipSync(minified, { level: 9 }).length;

console.log(
  `Built dist/relight-portrait.js (${rawBytes} B raw / ${rawGzip} B gzip) & .min.js (${minBytes} B raw / ${minGzip} B gzip)`,
);

if (minGzip >= MAX_GZIP_BYTES) {
  throw new Error(`Gzip size ${minGzip} B exceeds ${MAX_GZIP_BYTES} B limit`);
}
