/* Модуль патча и запуска официального Gemini Desktop с поддержкой CDP.
 * - Находит самую свежую версию app-* в %LOCALAPPDATA%\Google\Gemini
 * - Делает резервные копии (.bak) перед любыми изменениями
 * - Переключает ровно 2 байта:
 *     1) Electron Fuse EnableEmbeddedAsarIntegrityValidation ('1' -> '0') в Gemini.exe
 *     2) Первый символ "port" -> "p0rt" в строке "remote-debugging-port" внутри app.asar
 * - Умеет полностью откатывать патч из .bak и запускать Gemini.exe с --remote-debugging-port
 */
'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const http = require('http');
const { execFileSync, spawn } = require('child_process');

const LOCALAPPDATA = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
const GEMINI_ROOT = path.join(LOCALAPPDATA, 'Google', 'Gemini');
const DEFAULT_CDP_PORT = 9229;

const FUSE_SENTINEL = Buffer.from('dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX', 'ascii');
// Индекс 4 в Electron Fuses v1 = EnableEmbeddedAsarIntegrityValidation
const FUSE_ASAR_INTEGRITY_INDEX = 4;
const BLOCKED_SWITCH = Buffer.from('"remote-debugging-port"', 'utf8');
const PATCHED_SWITCH = Buffer.from('"remote-debugging-p0rt"', 'utf8');

function cmpSemver(a, b) {
  const pa = String(a).replace(/^app-/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b).replace(/^app-/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] || 0;
    const y = pb[i] || 0;
    if (x !== y) return x > y ? 1 : -1;
  }
  return 0;
}

/** Возвращает пути к самой свежей установленной версии Gemini Desktop. */
function findLatestAppDir() {
  if (!fs.existsSync(GEMINI_ROOT)) return null;
  const dirs = fs.readdirSync(GEMINI_ROOT)
    .filter((name) => /^app-\d+/i.test(name))
    .filter((name) => {
      const full = path.join(GEMINI_ROOT, name);
      try {
        return fs.statSync(full).isDirectory() &&
          fs.existsSync(path.join(full, 'Gemini.exe')) &&
          fs.existsSync(path.join(full, 'resources', 'app.asar'));
      } catch (e) {
        return false;
      }
    })
    .sort((a, b) => cmpSemver(b, a));
  if (!dirs.length) return null;
  const appDir = path.join(GEMINI_ROOT, dirs[0]);
  return {
    version: dirs[0],
    appDir,
    exePath: path.join(appDir, 'Gemini.exe'),
    exeBak: path.join(appDir, 'Gemini.exe.bak'),
    asarPath: path.join(appDir, 'resources', 'app.asar'),
    asarBak: path.join(appDir, 'resources', 'app.asar.bak'),
  };
}

/** Проверяет состояние fuse в Gemini.exe и флага remote-debugging-port в app.asar. */
function inspectPatchStatus(info) {
  const app = info || findLatestAppDir();
  if (!app) return { found: false };

  const exeBuf = fs.readFileSync(app.exePath);
  const sIdx = exeBuf.indexOf(FUSE_SENTINEL);
  let fuseOffset = -1;
  let fuseValue = null;
  if (sIdx >= 0) {
    const ver = exeBuf[sIdx + FUSE_SENTINEL.length];
    const len = exeBuf[sIdx + FUSE_SENTINEL.length + 1];
    if (ver === 1 && len > FUSE_ASAR_INTEGRITY_INDEX) {
      fuseOffset = sIdx + FUSE_SENTINEL.length + 2 + FUSE_ASAR_INTEGRITY_INDEX;
      fuseValue = String.fromCharCode(exeBuf[fuseOffset]);
    }
  }

  const asarBuf = fs.readFileSync(app.asarPath);
  const blockedIdx = asarBuf.indexOf(BLOCKED_SWITCH);
  const patchedIdx = asarBuf.indexOf(PATCHED_SWITCH);

  return {
    found: true,
    version: app.version,
    appDir: app.appDir,
    exePath: app.exePath,
    asarPath: app.asarPath,
    hasBackup: fs.existsSync(app.exeBak) || fs.existsSync(app.asarBak),
    fuseOffset,
    fusePatched: fuseValue === '0',
    asarPatched: blockedIdx < 0 && patchedIdx >= 0,
    asarBlockedOffset: blockedIdx,
    ready: fuseValue === '0' && blockedIdx < 0 && patchedIdx >= 0,
  };
}

/** Останавливает запущенные процессы Gemini.exe, чтобы освободить блокировку файлов. */
function stopGeminiProcesses() {
  try {
    execFileSync('taskkill', ['/F', '/IM', 'Gemini.exe'], {
      windowsHide: true,
      timeout: 8000,
      stdio: 'ignore',
    });
    return true;
  } catch (e) {
    return false;
  }
}

function isGeminiRunning() {
  try {
    const out = execFileSync('tasklist', ['/FI', 'IMAGENAME eq Gemini.exe', '/FO', 'CSV', '/NH'], {
      windowsHide: true,
      timeout: 5000,
      encoding: 'utf8',
    });
    return /Gemini\.exe/i.test(String(out));
  } catch (e) {
    return false;
  }
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

/** Проверяет, слушает ли CDP на указанном порту. */
function isCdpAlive(port) {
  return new Promise((resolve) => {
    const req = http.get(
      { hostname: '127.0.0.1', port: port || DEFAULT_CDP_PORT, path: '/json/version', timeout: 1500 },
      (res) => {
        res.resume();
        resolve(res.statusCode === 200);
      }
    );
    req.on('timeout', () => { req.destroy(); resolve(false); });
    req.on('error', () => resolve(false));
  });
}

/** Применяет 2-байтный патч к свежей версии Gemini Desktop с обязательным бэкапом. */
async function ensurePatched(logFn) {
  const log = typeof logFn === 'function' ? logFn : () => {};
  const app = findLatestAppDir();
  if (!app) {
    throw new Error('Gemini Desktop не найден в ' + GEMINI_ROOT);
  }
  const st = inspectPatchStatus(app);
  if (st.ready) {
    return { patchedNow: false, app, status: st };
  }

  // Если процессы Gemini.exe держат exe/asar — мягко завершаем их перед записью
  const wasRunning = isGeminiRunning();
  if (wasRunning) {
    log('останавливаю Gemini.exe для применения патча (' + app.version + ')');
    stopGeminiProcesses();
    await sleep(1200);
  }

  // 1. Патч Electron Fuse в Gemini.exe
  if (!st.fusePatched) {
    if (st.fuseOffset < 0) {
      throw new Error('Не найден Electron Fuse sentinel в ' + app.exePath);
    }
    if (!fs.existsSync(app.exeBak)) {
      fs.copyFileSync(app.exePath, app.exeBak);
      log('создан бэкап:', app.exeBak);
    }
    const exeBuf = fs.readFileSync(app.exePath);
    exeBuf[st.fuseOffset] = 0x30; // '0'
    fs.writeFileSync(app.exePath, exeBuf);
    log('патч Gemini.exe (fuse EnableEmbeddedAsarIntegrityValidation -> 0) выполнен');
  }

  // 2. Патч списка r7 в app.asar (замена той же длины: 23 байта -> 23 байта)
  if (!st.asarPatched) {
    if (st.asarBlockedOffset < 0) {
      throw new Error('Строка "remote-debugging-port" не найдена в ' + app.asarPath);
    }
    if (!fs.existsSync(app.asarBak)) {
      fs.copyFileSync(app.asarPath, app.asarBak);
      log('создан бэкап:', app.asarBak);
    }
    const asarBuf = fs.readFileSync(app.asarPath);
    PATCHED_SWITCH.copy(asarBuf, st.asarBlockedOffset);
    fs.writeFileSync(app.asarPath, asarBuf);
    log('патч app.asar (разблокировка --remote-debugging-port) выполнен');
  }

  const after = inspectPatchStatus(app);
  if (!after.ready) {
    throw new Error('Проверка после патча не пройдена');
  }
  return { patchedNow: true, wasRunning, app, status: after };
}

/** Откатывает патч из .bak файлов. */
async function restoreBackup(logFn) {
  const log = typeof logFn === 'function' ? logFn : () => {};
  const app = findLatestAppDir();
  if (!app) throw new Error('Gemini Desktop не найден в ' + GEMINI_ROOT);

  if (isGeminiRunning()) {
    log('останавливаю Gemini.exe перед откатом...');
    stopGeminiProcesses();
    await sleep(1200);
  }

  let restored = 0;
  if (fs.existsSync(app.exeBak)) {
    fs.copyFileSync(app.exeBak, app.exePath);
    fs.unlinkSync(app.exeBak);
    restored++;
    log('восстановлен:', app.exePath);
  }
  if (fs.existsSync(app.asarBak)) {
    fs.copyFileSync(app.asarBak, app.asarPath);
    fs.unlinkSync(app.asarBak);
    restored++;
    log('восстановлен:', app.asarPath);
  }
  return { restored, version: app.version };
}

/** Запускает Gemini.exe с включённым CDP-портом. */
function launchGeminiWithCdp(appInfo, port) {
  const app = appInfo || findLatestAppDir();
  if (!app) throw new Error('Gemini Desktop не найден');
  const p = port || DEFAULT_CDP_PORT;
  const child = spawn(app.exePath, ['--remote-debugging-port=' + p], {
    cwd: app.appDir,
    detached: true,
    stdio: 'ignore',
    windowsHide: false,
  });
  child.unref();
  return { pid: child.pid, port: p, exePath: app.exePath };
}

/** Гарантирует, что Gemini Desktop пропатчен и запущен с открытым CDP-портом. */
async function ensureGeminiWithCdp(port, logFn, restartIfNoCdp) {
  const log = typeof logFn === 'function' ? logFn : () => {};
  const p = port || DEFAULT_CDP_PORT;

  if (await isCdpAlive(p)) {
    return { alreadyAlive: true, port: p };
  }

  const res = await ensurePatched(log);
  if (await isCdpAlive(p)) {
    return { alreadyAlive: true, port: p, app: res.app };
  }

  const running = isGeminiRunning();
  if (running && !restartIfNoCdp) {
    return { alreadyAlive: false, needsRestart: true, port: p, app: res.app };
  }

  if (running) {
    log('перезапускаю Gemini.exe с --remote-debugging-port=' + p);
    stopGeminiProcesses();
    await sleep(1200);
  } else {
    log('запускаю Gemini.exe с --remote-debugging-port=' + p);
  }

  launchGeminiWithCdp(res.app, p);
  for (let i = 0; i < 20; i++) {
    await sleep(600);
    if (await isCdpAlive(p)) {
      log('CDP порт ' + p + ' готов');
      return { alreadyAlive: false, launched: true, port: p, app: res.app };
    }
  }
  return { alreadyAlive: false, launched: true, timeout: true, port: p, app: res.app };
}

module.exports = {
  DEFAULT_CDP_PORT,
  GEMINI_ROOT,
  findLatestAppDir,
  inspectPatchStatus,
  ensurePatched,
  restoreBackup,
  launchGeminiWithCdp,
  ensureGeminiWithCdp,
  isCdpAlive,
  isGeminiRunning,
  stopGeminiProcesses,
};

// CLI-интерфейс для ручного запуска/отката из командной строки или .bat
if (require.main === module) {
  const arg = (process.argv[2] || '--status').toLowerCase();
  const port = parseInt(process.argv[3] || String(DEFAULT_CDP_PORT), 10) || DEFAULT_CDP_PORT;
  const log = (...a) => console.log('[gemini_patch]', ...a);
  (async () => {
    if (arg === '--status') {
      const st = inspectPatchStatus();
      const cdp = await isCdpAlive(port);
      console.log(JSON.stringify(Object.assign({}, st, { cdpAlive: cdp, cdpPort: port }), null, 2));
    } else if (arg === '--patch') {
      const r = await ensurePatched(log);
      console.log('OK:', r.app.version, r.patchedNow ? '(patched)' : '(already patched)');
    } else if (arg === '--launch') {
      const r = await ensureGeminiWithCdp(port, log, true);
      console.log('OK:', JSON.stringify(r));
    } else if (arg === '--restore') {
      const r = await restoreBackup(log);
      console.log('Restored files:', r.restored, 'for', r.version);
    } else {
      console.log('Usage: node gemini_patch.js [--status|--patch|--launch|--restore] [port]');
    }
  })().catch((e) => {
    console.error('Error:', e.message);
    process.exit(1);
  });
}
