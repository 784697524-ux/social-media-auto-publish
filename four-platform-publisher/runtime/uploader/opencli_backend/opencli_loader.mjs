/**
 * opencli 模块解析器：自动定位 @jackwener/opencli 安装位置。
 *
 * 查找顺序：
 *   1. 环境变量 SAU_OPENCLI_ROOT（显式指定优先）
 *   2. 技能自带 vendor/opencli（免安装，开箱可用）
 *   3. 从当前文件向上找 node_modules
 *   4. 全局 npm 目录 / nvm / volta / pnpm / homebrew
 */
import { createRequire } from 'node:module';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));

/** 候选根目录 */
function candidates() {
  const out = [];
  if (process.env.SAU_OPENCLI_ROOT) out.push(process.env.SAU_OPENCLI_ROOT);

  // 1. 技能自带 vendor/opencli：bridge 目录是 <skill>/runtime/uploader/opencli_backend
  //    向上四层即技能根目录，再进 vendor/opencli
  out.push(path.resolve(HERE, '..', '..', '..', 'vendor', 'opencli'));

  // 2. 从当前文件向上找 node_modules
  let dir = HERE;
  for (let i = 0; i < 6; i++) {
    out.push(path.join(dir, 'node_modules', '@jackwener', 'opencli'));
    dir = path.dirname(dir);
  }

  // 3. 全局 npm 目录
  try {
    const globalRoot = require('child_process')
      .execSync('npm root -g', { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] })
      .trim();
    if (globalRoot) out.push(path.join(globalRoot, '@jackwener', 'opencli'));
  } catch (e) {}

  // 4. 扫描 nvm 所有版本目录
  const home = process.env.HOME || process.env.USERPROFILE || '';
  if (home) {
    const nvmDir = path.join(home, '.nvm', 'versions', 'node');
    try {
      if (fs.existsSync(nvmDir)) {
        for (const v of fs.readdirSync(nvmDir)) {
          out.push(path.join(nvmDir, v, 'lib', 'node_modules', '@jackwener', 'opencli'));
        }
      }
    } catch (e) {}

    // 5. 其他常见全局位置
    out.push(path.join(home, '.npm-global', 'lib', 'node_modules', '@jackwener', 'opencli'));
    out.push(path.join(home, '.volta', 'lib', 'node_modules', '@jackwener', 'opencli'));
    out.push(path.join(home, 'Library', 'pnpm', 'global', '5', 'node_modules', '@jackwener', 'opencli'));
    out.push(path.join(home, 'AppData', 'Roaming', 'npm', 'node_modules', '@jackwener', 'opencli'));
  }
  out.push('/usr/local/lib/node_modules/@jackwener/opencli');
  out.push('/opt/homebrew/lib/node_modules/@jackwener/opencli');

  return out;
}

/** 找到 opencli 根目录 */
export function findOpencliRoot() {
  for (const c of candidates()) {
    if (!c) continue;
    try {
      if (fs.existsSync(path.join(c, 'dist', 'src', 'browser', 'bridge.js'))) return c;
    } catch (e) {}
  }
  throw new Error(
    '找不到 @jackwener/opencli。\n' +
    '本技能自带 vendor/opencli，若已丢失请重装技能包，或执行：npm i -g @jackwener/opencli\n' +
    '也可设置环境变量 SAU_OPENCLI_ROOT 指向安装目录'
  );
}

let _root = null;
export function opencliRoot() {
  if (!_root) _root = findOpencliRoot();
  return _root;
}

/** 动态导入 opencli 模块 */
export async function loadOpencli() {
  const root = opencliRoot();
  const bridgeUrl = pathToFileURL(path.join(root, 'dist', 'src', 'browser', 'bridge.js')).href;
  const daemonUrl = pathToFileURL(path.join(root, 'dist', 'src', 'browser', 'daemon-client.js')).href;

  const { BrowserBridge } = await import(bridgeUrl);
  const { setDaemonCommandTimeoutSeconds, bindTab, sendCommand, fetchDaemonStatus } = await import(daemonUrl);
  return { BrowserBridge, setDaemonCommandTimeoutSeconds, bindTab, sendCommand, fetchDaemonStatus, root };
}