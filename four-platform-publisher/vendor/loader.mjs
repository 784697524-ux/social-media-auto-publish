/**
 * opencli 定位与加载（自带 vendor，无需 npm 安装）
 *
 * 查找顺序：
 *   1. 环境变量 VC_OPENCLI_ROOT
 *   2. 包内 vendor/opencli
 *   3. 全局 npm / nvm / volta / pnpm / homebrew
 */
import { createRequire } from 'node:module';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));

function candidates() {
  const out = [];
  if (process.env.VC_OPENCLI_ROOT) out.push(process.env.VC_OPENCLI_ROOT);

  // 包内 vendor/opencli（本文件在 vendor/ 下）
  out.push(path.join(HERE, 'opencli'));

  let dir = HERE;
  for (let i = 0; i < 6; i++) {
    out.push(path.join(dir, 'node_modules', '@jackwener', 'opencli'));
    dir = path.dirname(dir);
  }

  try {
    const globalRoot = require('child_process')
      .execSync('npm root -g', { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] })
      .trim();
    if (globalRoot) out.push(path.join(globalRoot, '@jackwener', 'opencli'));
  } catch (e) {}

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
    out.push(path.join(home, '.npm-global', 'lib', 'node_modules', '@jackwener', 'opencli'));
    out.push(path.join(home, '.volta', 'lib', 'node_modules', '@jackwener', 'opencli'));
    out.push(path.join(home, 'Library', 'pnpm', 'global', '5', 'node_modules', '@jackwener', 'opencli'));
    out.push(path.join(home, 'AppData', 'Roaming', 'npm', 'node_modules', '@jackwener', 'opencli'));
  }
  out.push('/usr/local/lib/node_modules/@jackwener/opencli');
  out.push('/opt/homebrew/lib/node_modules/@jackwener/opencli');
  return out;
}

export function findOpencliRoot() {
  for (const c of candidates()) {
    if (!c) continue;
    try {
      if (fs.existsSync(path.join(c, 'dist', 'src', 'browser', 'bridge.js'))) return c;
    } catch (e) {}
  }
  throw new Error(
    '找不到 @jackwener/opencli。\n' +
    '本包自带 vendor/opencli，若丢失请重新解压，或执行 npm i -g @jackwener/opencli\n' +
    '也可设置 VC_OPENCLI_ROOT 指向安装目录'
  );
}

let _root = null;
export function opencliRoot() {
  if (!_root) _root = findOpencliRoot();
  return _root;
}

export async function loadOpencli() {
  const root = opencliRoot();
  const bridgeUrl = pathToFileURL(path.join(root, 'dist', 'src', 'browser', 'bridge.js')).href;
  const daemonUrl = pathToFileURL(path.join(root, 'dist', 'src', 'browser', 'daemon-client.js')).href;
  const { BrowserBridge } = await import(bridgeUrl);
  const { setDaemonCommandTimeoutSeconds } = await import(daemonUrl);
  return { BrowserBridge, setDaemonCommandTimeoutSeconds, root };
}
