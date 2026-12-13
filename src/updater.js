/* Общий модуль автообновления для AG+G Switcher (1-file EXE + фоллбэк на ZIP).
 * - Проверяет GitHub Releases репозитория owl-builds/ag-g-switcher
 * - Публикует состояние обновления в оба оверлея (Antigravity и Gemini Desktop)
 * - При обновлении скачивает новый AG+G Switcher.exe, заменяет запущенный файл и перезапускает программу
 */
'use strict';

const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');
const { execFile } = require('child_process');
const store = require('./shared_store');

const REPO = process.env.AGG_UPDATE_REPO || 'owl-builds/antigravity-auto-switcher';
const UPDATE_API = process.env.AGG_UPDATE_API || ('https://api.github.com/repos/' + REPO + '/releases/latest');
const UPDATE_CHECK_MS = 6 * 60 * 60 * 1000;
const PS_EXE = path.join(process.env.WINDIR || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const VERSION = (
  store.readJson(path.join(__dirname, 'version.json'), null) ||
  store.readJson(path.join(__dirname, '..', 'version.json'), { version: '0.0.0' })
).version || '0.0.0';

const uState = {
  update: null,        // { version, url, size, name, isExe }
  updateBusy: false,
  updateProgress: 0,
  updateError: '',
  updateChecking: false,
  updateStatus: '',    // краткий статус после ручной проверки ('Актуально' / ошибка)
};

let initTimer = null;
let pollTimer = null;
let statusClearTimer = null;

function emitUpdate() {
  store.bus.emit('updateChanged', getState());
}

function getState() {
  return {
    version: VERSION,
    update: uState.update,
    updateBusy: uState.updateBusy,
    updateProgress: uState.updateProgress,
    updateError: uState.updateError,
    updateChecking: uState.updateChecking,
    updateStatus: uState.updateStatus,
  };
}

function cmpVersion(a, b) {
  const pa = String(a).replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b).replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] || 0;
    const y = pb[i] || 0;
    if (x !== y) return x > y ? 1 : -1;
  }
  return 0;
}

function requestJson(url, timeout) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const mod = u.protocol === 'http:' ? http : https;
    const req = mod.get(
      {
        hostname: u.hostname,
        port: u.port || (u.protocol === 'http:' ? 80 : 443),
        path: u.pathname + u.search,
        headers: {
          'User-Agent': 'AG-G-Switcher/' + VERSION,
          Accept: 'application/vnd.github+json',
        },
        timeout: timeout || 12000,
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try { json = JSON.parse(text); } catch (e) { /* ignore */ }
          resolve({ status: res.statusCode, text, json });
        });
      }
    );
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
  });
}

function downloadFile(url, dest, onProgress) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const mod = u.protocol === 'http:' ? http : https;
    const req = mod.get(
      {
        hostname: u.hostname,
        port: u.port || (u.protocol === 'http:' ? 80 : 443),
        path: u.pathname + u.search,
        headers: { 'User-Agent': 'AG-G-Switcher/' + VERSION },
        timeout: 180000,
      },
      (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          downloadFile(res.headers.location, dest, onProgress).then(resolve, reject);
          return;
        }
        if (res.statusCode !== 200) {
          res.resume();
          reject(new Error('HTTP ' + res.statusCode));
          return;
        }
        const total = parseInt(res.headers['content-length'] || '0', 10);
        let got = 0;
        const out = fs.createWriteStream(dest);
        res.on('data', (chunk) => {
          got += chunk.length;
          if (total && onProgress) onProgress(Math.min(100, Math.round((got / total) * 100)));
        });
        res.pipe(out);
        out.on('finish', () => out.close(() => resolve(dest)));
        out.on('error', reject);
      }
    );
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
  });
}

function psQuote(s) {
  return "'" + String(s).replace(/'/g, "''") + "'";
}

function startDetached(commandLine) {
  return new Promise((resolve, reject) => {
    const psCmd =
      'Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{CommandLine=' +
      psQuote(commandLine) + '} | Out-Null';
    execFile(
      PS_EXE,
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', psCmd],
      { windowsHide: true, timeout: 20000 },
      (err, stdout, stderr) => {
        if (err) reject(new Error((stderr || err.message || '').trim().slice(0, 300)));
        else resolve();
      }
    );
  });
}

function setTempStatus(text) {
  uState.updateStatus = text || '';
  if (statusClearTimer) { clearTimeout(statusClearTimer); statusClearTimer = null; }
  emitUpdate();
  if (text) {
    statusClearTimer = setTimeout(() => {
      uState.updateStatus = '';
      emitUpdate();
    }, 4500);
  }
}

async function checkUpdates(manual) {
  if (uState.updateChecking || uState.updateBusy) return;
  if (manual) {
    uState.updateChecking = true;
    uState.updateStatus = '';
    emitUpdate();
  }
  try {
    const res = await requestJson(UPDATE_API, 12000);
    if (res.status !== 200 || !res.json) {
      store.log('update', 'check HTTP', res.status);
      if (manual) setTempStatus('Нет релизов');
      return;
    }
    const remote = String(res.json.tag_name || res.json.name || '').replace(/^v/i, '');
    if (!remote || cmpVersion(remote, VERSION) <= 0) {
      if (uState.update) {
        uState.update = null;
        emitUpdate();
      }
      if (manual) setTempStatus('Актуально');
      return;
    }
    const assets = Array.isArray(res.json.assets) ? res.json.assets : [];
    const exeAsset = assets.find((a) => /\.exe$/i.test(String(a.name)));
    const zipAsset = assets.find((a) => /\.zip$/i.test(String(a.name)));
    const asset = exeAsset || zipAsset;
    if (!asset || !asset.browser_download_url) {
      if (manual) setTempStatus('Нет файла');
      return;
    }

    uState.update = {
      version: remote,
      url: asset.browser_download_url,
      size: asset.size || 0,
      name: String(asset.name || ''),
      isExe: !!exeAsset,
    };
    store.log('update', 'доступно обновление:', remote, '(текущая ' + VERSION + ', файл ' + uState.update.name + ')');
    emitUpdate();
  } catch (e) {
    store.log('update', 'ошибка проверки:', e.message);
    if (manual) setTempStatus('Ошибка сети');
  } finally {
    if (uState.updateChecking) {
      uState.updateChecking = false;
      emitUpdate();
    }
  }
}

function buildExeApplyScript(waitPid, trayPid, downloadedExe, targetExe) {
  return [
    "$ErrorActionPreference = 'SilentlyContinue'",
    '$WaitPid = ' + waitPid,
    '$TrayPid = ' + (trayPid || 0),
    '$Src = ' + psQuote(downloadedExe),
    '$Dst = ' + psQuote(targetExe),
    'try { Wait-Process -Id $WaitPid -Timeout 30 } catch { }',
    'if ($TrayPid -gt 0) { try { Wait-Process -Id $TrayPid -Timeout 15 } catch { } }',
    'Start-Sleep -Milliseconds 700',
    'for ($i = 0; $i -lt 12; $i++) {',
    '  try {',
    '    Copy-Item -LiteralPath $Src -Destination $Dst -Force -ErrorAction Stop',
    '    break',
    '  } catch {',
    '    Start-Sleep -Milliseconds 500',
    '  }',
    '}',
    'Remove-Item -LiteralPath $Src -Force',
    'Start-Sleep -Milliseconds 300',
    'Start-Process -FilePath $Dst',
  ].join('\r\n');
}

function buildZipApplyScript(waitPid, zipFile, targetDir, exeToRun) {
  return [
    "$ErrorActionPreference = 'SilentlyContinue'",
    '$WaitPid = ' + waitPid,
    '$Zip = ' + psQuote(zipFile),
    '$Stage = ' + psQuote(path.join(path.dirname(zipFile), 'stage')),
    '$Target = ' + psQuote(targetDir),
    '$Exe = ' + psQuote(exeToRun),
    'try { Wait-Process -Id $WaitPid -Timeout 30 } catch { }',
    'Start-Sleep -Milliseconds 700',
    'if (Test-Path $Stage) { Remove-Item $Stage -Recurse -Force }',
    'Expand-Archive -LiteralPath $Zip -DestinationPath $Stage -Force',
    '$items = Get-ChildItem -LiteralPath $Stage',
    '$srcRoot = if ($items.Count -eq 1 -and $items[0].PSIsContainer) { $items[0].FullName } else { $Stage }',
    'robocopy $srcRoot $Target /E /COPY:DAT /R:5 /W:1 /NFL /NDL /NJH /NJS | Out-Null',
    'Remove-Item -LiteralPath $Zip -Force',
    'Remove-Item -LiteralPath $Stage -Recurse -Force',
    'Start-Sleep -Milliseconds 400',
    'if (Test-Path $Exe) { Start-Process -FilePath $Exe -WorkingDirectory $Target }',
  ].join('\r\n');
}

async function doUpdate() {
  if (uState.updateBusy) return;
  if (!uState.update) {
    await checkUpdates(false);
    if (!uState.update) return;
  }
  uState.updateBusy = true;
  uState.updateProgress = 0;
  uState.updateError = '';
  emitUpdate();

  try {
    const dir = path.join(store.SW_DATA, 'update');
    fs.mkdirSync(dir, { recursive: true });
    const fileName = uState.update.isExe ? 'AG+G Switcher.new.exe' : 'update.zip';
    const dest = path.join(dir, fileName);
    if (fs.existsSync(dest)) fs.unlinkSync(dest);

    store.log('update', 'скачиваю', uState.update.version, uState.update.url);
    let lastPushed = -10;
    await downloadFile(uState.update.url, dest, (p) => {
      uState.updateProgress = p;
      if (p - lastPushed >= 5 || p === 100) {
        lastPushed = p;
        emitUpdate();
      }
    });

    const launcherExe = process.env.AGG_LAUNCHER_EXE || '';
    const trayPid = parseInt(process.env.AGG_TRAY_PID || '0', 10) || 0;
    const scriptPath = path.join(dir, 'apply_update.ps1');

    if (uState.update.isExe) {
      const targetExe = (launcherExe && fs.existsSync(launcherExe))
        ? launcherExe
        : path.join(dir, 'AG+G Switcher.exe');
      const psBody = buildExeApplyScript(process.pid, trayPid, dest, targetExe);
      fs.writeFileSync(scriptPath, '\uFEFF' + psBody, 'utf8');
      store.log('update', 'запускаю замену EXE ->', targetExe);
    } else {
      const targetDir = path.resolve(__dirname, '..');
      const exeToRun = launcherExe || path.join(targetDir, 'AG+G Switcher.exe');
      const psBody = buildZipApplyScript(process.pid, dest, targetDir, exeToRun);
      fs.writeFileSync(scriptPath, '\uFEFF' + psBody, 'utf8');
      store.log('update', 'запускаю распаковку ZIP ->', targetDir);
    }

    await startDetached(
      'powershell.exe -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "' + scriptPath + '"'
    );
    uState.updateProgress = 100;
    emitUpdate();
    setTimeout(() => {
      store.bus.emit('quitAll');
    }, 600);
  } catch (e) {
    uState.updateError = 'Не удалось обновить: ' + (e.message || e);
    uState.updateBusy = false;
    uState.updateProgress = 0;
    store.log('update', 'ошибка:', e.message);
    emitUpdate();
  }
}

function start() {
  stop();
  initTimer = setTimeout(checkUpdates, 6000);
  pollTimer = setInterval(checkUpdates, UPDATE_CHECK_MS);
}

function stop() {
  if (initTimer) { clearTimeout(initTimer); initTimer = null; }
  if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
}

module.exports = {
  VERSION,
  REPO,
  start,
  stop,
  checkUpdates,
  doUpdate,
  getState,
};
