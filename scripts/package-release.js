// scripts/package-release.js - 打「解压即跑」发行包（零依赖）
//
// 产物包含已构建的 web/dist、唯一运行期依赖 playwright-core、登录助手、
// 启动脚本与当前 fork 的 compose.yaml。明确不带 data/（凭证和运行时状态）
// 与 web/src（改前端请使用源码仓库）。
//
// 用法：
//   node scripts/package-release.js
//   node scripts/package-release.js --version=2.1.0
//   node scripts/package-release.js --no-deps
// 产出：release/dumate2api-v<version>.zip 与同名 .sha256
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

function argOf(name) {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : null;
}

const VERSION = argOf('version') || pkg.version;
const NO_DEPS = process.argv.includes('--no-deps');
const NAME = `dumate2api-v${VERSION}`;
const OUT_DIR = path.join(ROOT, 'release');

const FILES = [
  'package.json',
  'pnpm-lock.yaml',
  'channels.def.json',
  '.env.example',
  'README.md',
  'CHANGELOG.md',
  'ARCHITECTURE.md',
  'LICENSE',
  'Dockerfile',
  'compose.yaml',
  'start.sh', 'stop.sh', 'restart.sh',
  'start.bat', 'admin.bat', 'stop.bat', 'restart.bat', 'start-dev.bat',
];

const DIRS = [
  'src',
  'web/dist',
  'docs',
  'launcher',
  'assets',
  'docker',
  'scripts',
  'login-helper',
];

const SKIP_NAMES = new Set(['.DS_Store', 'Thumbs.db', 'node_modules', '.git', '__pycache__', 'data']);
const SKIP_RE = /\.(log|err|tmp|lock)$/i;

function walk(abs, rel, out) {
  const st = fs.statSync(abs);
  if (st.isDirectory()) {
    for (const name of fs.readdirSync(abs).sort()) {
      if (SKIP_NAMES.has(name) || SKIP_RE.test(name)) continue;
      walk(path.join(abs, name), `${rel}/${name}`, out);
    }
    return;
  }
  if (!st.isFile()) return;
  out.push({ rel, abs, mtimeMs: st.mtimeMs });
}

function collect() {
  const entries = [];
  for (const file of FILES) {
    const abs = path.join(ROOT, file);
    if (!fs.existsSync(abs)) {
      console.error(`缺少必需文件：${file}`);
      process.exit(2);
    }
    entries.push({ rel: file, abs, mtimeMs: fs.statSync(abs).mtimeMs });
  }
  for (const dir of DIRS) {
    const abs = path.join(ROOT, dir);
    if (!fs.existsSync(abs)) {
      console.error(`缺少必需目录：${dir}`);
      process.exit(2);
    }
    walk(abs, dir, entries);
  }

  const depDir = path.join(ROOT, 'node_modules', 'playwright-core');
  if (!NO_DEPS) {
    if (!fs.existsSync(depDir)) {
      console.error('node_modules/playwright-core 不存在；先安装依赖或加 --no-deps');
      process.exit(2);
    }
    walk(depDir, 'node_modules/playwright-core', entries);
  }
  return entries;
}

function checkDistFreshness() {
  const distIndex = path.join(ROOT, 'web', 'dist', 'index.html');
  if (!fs.existsSync(distIndex)) {
    console.error('web/dist/index.html 不存在；先运行 pnpm --dir web run build');
    process.exit(2);
  }

  const distMtime = fs.statSync(distIndex).mtimeMs;
  let newest = 0;
  let newestFile = '';
  const srcDir = path.join(ROOT, 'web', 'src');
  if (fs.existsSync(srcDir)) {
    const stack = [srcDir];
    while (stack.length) {
      const current = stack.pop();
      for (const name of fs.readdirSync(current)) {
        const abs = path.join(current, name);
        const st = fs.statSync(abs);
        if (st.isDirectory()) stack.push(abs);
        else if (st.mtimeMs > newest) {
          newest = st.mtimeMs;
          newestFile = path.relative(ROOT, abs);
        }
      }
    }
  }
  if (newest > distMtime) {
    console.warn(`web/dist 比 ${newestFile} 旧；请确认前端改动已构建`);
  }
}

function entryMode(rel, abs) {
  if (process.platform === 'win32') {
    return /\.sh$/i.test(rel) ? 0o755 : undefined;
  }
  const mode = fs.statSync(abs).mode & 0o777;
  return mode & 0o111 ? mode : undefined;
}

function main() {
  checkDistFreshness();
  const files = collect();
  const { buildZip } = require(path.join(ROOT, 'src', 'admin', 'logarchive'));
  const zip = buildZip(files.map((file) => {
    const entry = {
      name: `${NAME}/${file.rel}`,
      data: fs.readFileSync(file.abs),
      mtimeMs: file.mtimeMs,
    };
    const mode = entryMode(file.rel, file.abs);
    if (mode !== undefined) entry.mode = mode;
    return entry;
  }));

  fs.mkdirSync(OUT_DIR, { recursive: true });
  const zipPath = path.join(OUT_DIR, `${NAME}.zip`);
  fs.writeFileSync(zipPath, zip);
  const sha = crypto.createHash('sha256').update(zip).digest('hex');
  fs.writeFileSync(`${zipPath}.sha256`, `${sha}  ${NAME}.zip\n`);

  const mb = (zip.length / 1048576).toFixed(2);
  console.log(`生成 ${path.relative(ROOT, zipPath)}（${files.length} 个文件，${mb} MB）`);
  console.log(`生成 ${path.relative(ROOT, `${zipPath}.sha256`)}`);
  console.log(`版本 ${VERSION}${NO_DEPS ? '（未打包依赖）' : '（含 playwright-core）'}`);
}

main();
