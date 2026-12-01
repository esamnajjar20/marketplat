#!/usr/bin/env node
// Regenerates docs/maps/*.md: compact, name-only indexes of each app so humans
// and AI assistants can navigate without opening many files. Run: pnpm map
import { readdirSync, readFileSync, statSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, relative, extname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(fileURLToPath(new URL('.', import.meta.url)), '..');
const outDir = join(root, 'docs', 'maps');
mkdirSync(outDir, { recursive: true });

const SKIP = new Set(['node_modules', 'dist', '.next', 'coverage', '.git', '.turbo', '.expo', 'android', 'ios', 'build', '__snapshots__']);
const list = (dir) => (existsSync(dir) ? readdirSync(dir, { withFileTypes: true }).filter((e) => !SKIP.has(e.name)).sort((a, b) => a.name.localeCompare(b.name)) : []);
const files = (dir, exts) => list(dir).filter((e) => e.isFile() && (!exts || exts.includes(extname(e.name)))).map((e) => e.name);
const dirs = (dir) => list(dir).filter((e) => e.isDirectory()).map((e) => e.name);
const rel = (p) => relative(root, p).split('\\').join('/');
const header = (title, note) => `# ${title}\n\n> مولَّد آليًا بـ \`pnpm map\` — لا تعدّله يدويًا. ${note}\n\n`;
const isTest = (n) => /\.(test|spec)\.[mc]?[jt]sx?$/.test(n) || n.endsWith('_test.go');

function walkFiles(dir, exts, acc = []) {
  for (const e of list(dir)) {
    const p = join(dir, e.name);
    if (e.isDirectory()) walkFiles(p, exts, acc);
    else if (!exts || exts.includes(extname(e.name))) acc.push(p);
  }
  return acc;
}

// ---- API ----
{
  const base = join(root, 'apps/api/src/modules');
  let out = header('خريطة API', 'المسار: apps/api/src/modules/<مجال>/<ميزة>');
  for (const domain of dirs(base)) {
    out += `## ${domain}\n`;
    for (const feature of dirs(join(base, domain))) {
      const names = walkFiles(join(base, domain, feature), ['.ts']).filter((p) => !isTest(p)).map((p) => relative(join(base, domain, feature), p).split('\\').join('/'));
      out += `- **${feature}**: ${names.join(', ') || '—'}\n`;
    }
    out += '\n';
  }
  const shared = join(root, 'apps/api/src/shared');
  out += '## shared\n';
  for (const d of dirs(shared)) out += `- **${d}/**: ${files(join(shared, d), ['.ts']).filter((n) => !isTest(n)).join(', ')}\n`;
  out += '\n## routes\n' + files(join(root, 'apps/api/src/routes'), ['.ts']).map((n) => `- ${n}`).join('\n') + '\n';
  writeFileSync(join(outDir, 'api.md'), out);
}

// ---- Go worker ----
{
  const base = join(root, 'apps/go-worker');
  let out = header('خريطة عامل Go', 'internal/<حزمة> = منطق + SQL؛ cmd/server = ربط فقط.');
  out += '## cmd/server\n' + files(join(base, 'cmd/server'), ['.go']).filter((n) => !isTest(n)).map((n) => `- ${n}`).join('\n') + '\n\n## internal\n';
  for (const pkg of dirs(join(base, 'internal'))) {
    const dir = join(base, 'internal', pkg);
    const src = files(dir, ['.go']).filter((n) => !isTest(n));
    let doc = '';
    for (const n of src) {
      const m = readFileSync(join(dir, n), 'utf8').match(/^\/\/ Package \w+ ((?:[^\n]*\n\/\/ ?)*[^\n]*)/m);
      if (m) {
        const sentence = m[1].replace(/\n\/\/ ?/g, ' ').trim().split(/\.(\s|$)/)[0];
        doc = sentence.length > 120 ? `${sentence.slice(0, 117)}...` : sentence;
        break;
      }
    }
    out += `- **${pkg}**: ${src.join(', ')}${doc ? ` — ${doc}` : ''}\n`;
  }
  const routes = readFileSync(join(base, 'cmd/server/server.go'), 'utf8');
  out += '\n## HTTP routes\n' + [...routes.matchAll(/mux\.HandleFunc\("([A-Z]+ [^"]+)", s\.(\w+)\)/g)].map((m) => `- \`${m[1]}\` → ${m[2]}`).join('\n') + '\n';
  const locks = readFileSync(join(base, 'cmd/server/locks.go'), 'utf8');
  out += '\n## Advisory lock IDs (مشتركة مع Express — لا تُعاد ترقيمها)\n' + [...locks.matchAll(/^\s+(\w+)\s+int64 = (\d+)/gm)].map((m) => `- ${m[1]} = ${m[2]}`).join('\n') + '\n';
  writeFileSync(join(outDir, 'go-worker.md'), out);
}

// ---- Frontend ----
{
  const base = join(root, 'frontend/app');
  let out = header('خريطة الواجهة (Next.js)', 'الصفحات = مجلدات تحتوي page.tsx؛ (group) لا تظهر في الرابط.');
  const pages = walkFiles(base, ['.tsx', '.ts']).filter((p) => /\/(page|route)\.tsx?$/.test(rel(p)));
  out += '## الصفحات والمسارات\n' + pages.map((p) => `- ${rel(p).replace('frontend/app/', '')}`).join('\n') + '\n';
  for (const d of ['components', 'hooks', 'lib', 'store', 'providers', 'api']) {
    const dir = join(root, 'frontend', d);
    out += `\n## ${d}/\n` + (dirs(dir).length ? dirs(dir).map((s) => `- **${s}/** (${walkFiles(join(dir, s)).length} ملف)`).join('\n') + '\n' : '') + (files(dir).length ? `- ملفات: ${files(dir).filter((n) => !isTest(n)).join(', ')}\n` : '');
  }
  writeFileSync(join(outDir, 'frontend.md'), out);
}

// ---- Mobile ----
{
  const base = join(root, 'apps/mobile');
  let out = header('خريطة تطبيق الموبايل (Expo)', 'الشاشات في app/ (expo-router)، والمنطق في src/.');
  out += '## الشاشات (app/)\n' + walkFiles(join(base, 'app'), ['.tsx', '.ts']).map((p) => `- ${relative(join(base, 'app'), p).split('\\').join('/')}`).join('\n') + '\n\n## src/\n';
  for (const d of dirs(join(base, 'src'))) out += `- **${d}/** (${walkFiles(join(base, 'src', d)).length} ملف): ${files(join(base, 'src', d)).filter((n) => !isTest(n)).slice(0, 12).join(', ')}\n`;
  writeFileSync(join(outDir, 'mobile.md'), out);
}

// ---- Workflows / tools ----
{
  let out = header('خريطة CI والأدوات', '');
  out += '## .github/workflows\n' + files(join(root, '.github/workflows')).map((n) => `- ${n}`).join('\n') + '\n\n## tools/\n' + list(join(root, 'tools')).map((e) => `- ${e.name}${e.isDirectory() ? '/' : ''}`).join('\n') + '\n';
  writeFileSync(join(outDir, 'ci-tools.md'), out);
}
console.log('wrote', files(outDir).map((n) => `docs/maps/${n}`).join(', '));
