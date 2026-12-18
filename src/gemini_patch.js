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
const { execFile, execFileSync, spawn } = require('child_process');

const LOCALAPPDATA = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
const GEMINI_ROOT = path.join(LOCALAPPDATA, 'Google', 'Gemini');
const PS_EXE = path.join(process.env.WINDIR || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const DEFAULT_CDP_PORT = 9229;

const FUSE_SENTINEL = Buffer.from('dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX', 'ascii');
// Индекс 4 в Electron Fuses v1 = EnableEmbeddedAsarIntegrityValidation
const FUSE_ASAR_INTEGRITY_INDEX = 4;
const BLOCKED_SWITCH = Buffer.from('"remote-debugging-port"', 'utf8');
const PATCHED_SWITCH = Buffer.from('"remote-debugging-p0rt"', 'utf8');
const LOCK_ERR_CODES = new Set(['EBUSY', 'EACCES', 'EPERM', 'ENOLCK']);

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

/** Останавливает запущенные процессы Gemini.exe (мягко, затем принудительно) и ждёт освобождения файлов. */
function stopGeminiProcesses() {
  try {
    execFileSync('taskkill', ['/F', '/T', '/IM', 'Gemini.exe'], {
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

function isLockError(err) {
  return !!(err && (err.isLockError || LOCK_ERR_CODES.has(err.code)));
}

/** Асинхронно инспектирует живые процессы Gemini.exe (главный PID, CommandLine, порт CDP, возраст). */
function inspectGeminiProcess() {
  return new Promise((resolve) => {
    const ps = [
      '$ErrorActionPreference = "SilentlyContinue"',
      '$procs = @(Get-CimInstance Win32_Process -Filter "Name=\'Gemini.exe\'" | ForEach-Object {',
      '  $createdMs = 0',
      '  try { if ($_.CreationDate) { $createdMs = [DateTimeOffset]::new($_.CreationDate).ToUnixTimeMilliseconds() } } catch {}',
      '  [PSCustomObject]@{',
      '    pid = [int]$_.ProcessId',
      '    ppid = [int]$_.ParentProcessId',
      '    exe = [string]$_.ExecutablePath',
      '    cmd = [string]$_.CommandLine',
      '    createdMs = $createdMs',
      '  }',
      '})',
      'if ($procs.Count -eq 0) { Write-Output "[]" } else { ConvertTo-Json -InputObject $procs -Compress }',
    ].join('\n');
    execFile(
      PS_EXE,
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', ps],
      { windowsHide: true, timeout: 8000, encoding: 'utf8' },
      (err, stdout) => {
        if (err) {
          const alive = isGeminiRunning();
          return resolve({
            running: alive,
            count: alive ? 1 : 0,
            mainPid: 0,
            exePath: '',
            commandLine: '',
            hasCdpArg: false,
            cdpPortArg: null,
            createdMs: 0,
            uptimeMs: 0,
            pids: [],
          });
        }
        let rows = [];
        try {
          const parsed = JSON.parse(String(stdout || '').replace(/^\uFEFF/, '').trim() || '[]');
          rows = Array.isArray(parsed) ? parsed : (parsed ? [parsed] : []);
        } catch (e) {
          rows = [];
        }
        if (!rows.length) {
          return resolve({
            running: false,
            count: 0,
            mainPid: 0,
            exePath: '',
            commandLine: '',
            hasCdpArg: false,
            cdpPortArg: null,
            createdMs: 0,
            uptimeMs: 0,
            pids: [],
          });
        }
        const mains = rows.filter((r) => !/\s--type=/i.test(String(r.cmd || '')));
        mains.sort((a, b) => (a.createdMs || 0) - (b.createdMs || 0));
        const main = mains[0] || rows[0];
        const cmd = String(main.cmd || '');
        const mPort = cmd.match(/--remote-debugging-port(?:=|\s+)(\d+)/i);
        const createdMs = Number(main.createdMs) || 0;
        const uptimeMs = createdMs > 0 ? Math.max(0, Date.now() - createdMs) : 0;
        resolve({
          running: true,
          count: rows.length,
          mainPid: Number(main.pid) || 0,
          exePath: String(main.exe || ''),
          commandLine: cmd,
          hasCdpArg: !!mPort,
          cdpPortArg: mPort ? parseInt(mPort[1], 10) : null,
          createdMs,
          uptimeMs,
          pids: rows.map((r) => Number(r.pid) || 0).filter(Boolean),
        });
      }
    );
  });
}

/** Останавливает Gemini.exe (мягко, затем принудительно) и дожидается полного освобождения файлов. */
async function stopGeminiProcessesAsync(logFn) {
  const log = typeof logFn === 'function' ? logFn : () => {};
  if (!isGeminiRunning()) return { stopped: true, wasRunning: false };

  try {
    execFileSync('taskkill', ['/IM', 'Gemini.exe'], { windowsHide: true, timeout: 6000, stdio: 'ignore' });
  } catch (e) { /* ignore */ }

  for (let i = 0; i < 10; i++) {
    await sleep(250);
    if (!isGeminiRunning()) return { stopped: true, wasRunning: true };
  }

  log('принудительно завершаю зависшие процессы Gemini.exe…');
  stopGeminiProcesses();
  for (let i = 0; i < 20; i++) {
    await sleep(250);
    if (!isGeminiRunning()) {
      await sleep(350);
      return { stopped: true, wasRunning: true };
    }
  }
  return { stopped: !isGeminiRunning(), wasRunning: true };
}

/** Копирование/запись файла с retry при EBUSY/EACCES/EPERM. */
async function copyFileWithRetry(src, dst) {
  const delays = [300, 600, 1000, 1500, 2000];
  let lastErr = null;
  for (let i = 0; i <= delays.length; i++) {
    try {
      fs.copyFileSync(src, dst);
      return;
    } catch (e) {
      lastErr = e;
      if (!isLockError(e) || i === delays.length) {
        if (isLockError(e)) e.isLockError = true;
        throw e;
      }
      await sleep(delays[i]);
    }
  }
  throw lastErr;
}

async function writeFileWithRetry(filePath, buf) {
  const delays = [300, 600, 1000, 1500, 2000];
  let lastErr = null;
  for (let i = 0; i <= delays.length; i++) {
    try {
      fs.writeFileSync(filePath, buf);
      return;
    } catch (e) {
      lastErr = e;
      if (!isLockError(e) || i === delays.length) {
        if (isLockError(e)) e.isLockError = true;
        throw e;
      }
      await sleep(delays[i]);
    }
  }
  throw lastErr;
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

/**
 * Добавляет --remote-debugging-port=<port> в ярлыки Gemini Desktop и прямые/Squirrel записи автозапуска.
 * Не ломает stub-лончер, GeminiAppLauncher.exe и механизм автообновлений.
 */
function ensureGeminiShortcuts(port, logFn) {
  const log = typeof logFn === 'function' ? logFn : () => {};
  const p = Number(port) || DEFAULT_CDP_PORT;
  const flag = '--remote-debugging-port=' + p;
  return new Promise((resolve) => {
    const ps = [
      '$ErrorActionPreference = "SilentlyContinue"',
      '$flag = "' + flag + '"',
      '$q = [string][char]34',
      '$roots = @(',
      '  [Environment]::GetFolderPath("Desktop"),',
      '  [Environment]::GetFolderPath("CommonDesktopDirectory"),',
      '  (Join-Path $env:APPDATA "Microsoft\\Windows\\Start Menu\\Programs"),',
      '  (Join-Path $env:APPDATA "Microsoft\\Windows\\Start Menu\\Programs\\Startup"),',
      '  (Join-Path $env:APPDATA "Microsoft\\Internet Explorer\\Quick Launch\\User Pinned\\TaskBar")',
      ') | Where-Object { $_ -and (Test-Path $_) } | Select-Object -Unique',
      '$sh = New-Object -ComObject WScript.Shell',
      '$updatedLinks = 0',
      '$updatedRun = 0',
      'function Add-SquirrelCdpFlag([string]$a, [string]$fl, [string]$dq) {',
      '  if ($a -match "(?i)--remote-debugging-port") { return $a }',
      '  $patEq = "(?i)(--process-start-args\\s*=\\s*" + $dq + "[^" + $dq + "]*)" + $dq',
      '  $patSp = "(?i)(--process-start-args\\s+" + $dq + "[^" + $dq + "]*)" + $dq',
      '  if ($a -match $patEq) { return [regex]::Replace($a, $patEq, ("`$1 " + $fl + $dq)) }',
      '  if ($a -match $patSp) { return [regex]::Replace($a, $patSp, ("`$1 " + $fl + $dq)) }',
      '  return ($a.Trim() + " --process-start-args=" + $dq + $fl + $dq).Trim()',
      '}',
      'foreach ($root in $roots) {',
      '  Get-ChildItem -Path $root -Recurse -Filter "*Gemini*.lnk" | ForEach-Object {',
      '    try {',
      '      $sc = $sh.CreateShortcut($_.FullName)',
      '      $target = [string]$sc.TargetPath',
      '      $args = [string]$sc.Arguments',
      '      if ($target -match "(?i)\\\\Google\\\\Gemini\\\\(app-[^\\\\]+\\\\)?Gemini\\.exe$") {',
      '        if ($args -match "(?i)--remote-debugging-port=\\d+") {',
      '          $newArgs = [regex]::Replace($args, "(?i)--remote-debugging-port=\\d+", $flag)',
      '        } else {',
      '          $newArgs = ($args.Trim() + " " + $flag).Trim()',
      '        }',
      '        if ($newArgs -ne $args) {',
      '          $sc.Arguments = $newArgs',
      '          $sc.Save()',
      '          $updatedLinks++',
      '        }',
      '      } elseif ($target -match "(?i)\\\\Update\\.exe$" -and $args -match "(?i)--processStart\\s+.*Gemini\\.exe") {',
      '        $newArgs = Add-SquirrelCdpFlag $args $flag $q',
      '        if ($newArgs -ne $args) {',
      '          $sc.Arguments = $newArgs',
      '          $sc.Save()',
      '          $updatedLinks++',
      '        }',
      '      }',
      '    } catch {}',
      '  }',
      '}',
      '$runPath = "HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run"',
      '$props = Get-ItemProperty -Path $runPath -ErrorAction SilentlyContinue',
      'if ($props) {',
      '  foreach ($pObj in $props.PSObject.Properties) {',
      '    if ($pObj.Name -like "PS*") { continue }',
      '    $val = [string]$pObj.Value',
      '    if (-not $val) { continue }',
      '    if ($val -match "(?i)GeminiAppLauncher\\.exe") { continue }',
      '    $newVal = $val',
      '    if ($val -match "(?i)\\\\Google\\\\Gemini\\\\(app-[^\\\\]+\\\\)?Gemini\\.exe") {',
      '      if ($val -match "(?i)--remote-debugging-port=\\d+") {',
      '        $newVal = [regex]::Replace($val, "(?i)--remote-debugging-port=\\d+", $flag)',
      '      } else {',
      '        $newVal = ($val.Trim() + " " + $flag)',
      '      }',
      '    } elseif ($val -match "(?i)\\\\Update\\.exe" -and $val -match "(?i)--processStart\\s+.*Gemini\\.exe") {',
      '      $newVal = Add-SquirrelCdpFlag $val $flag $q',
      '    }',
      '    if ($newVal -ne $val) {',
      '      Set-ItemProperty -Path $runPath -Name $pObj.Name -Value $newVal',
      '      $updatedRun++',
      '    }',
      '  }',
      '}',
      'Write-Output ("$updatedLinks,$updatedRun")',
    ].join('\n');

    execFile(
      PS_EXE,
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', ps],
      { windowsHide: true, timeout: 12000, encoding: 'utf8' },
      (err, stdout, stderr) => {
        if (err) {
          log('предупреждение обновления ярлыков Gemini:', String(stderr || err.message || err).trim().slice(0, 180));
          return resolve({ updatedLinks: 0, updatedRun: 0 });
        }
        const parts = String(stdout || '').trim().split(',');
        const updatedLinks = parseInt(parts[0], 10) || 0;
        const updatedRun = parseInt(parts[1], 10) || 0;
        if (updatedLinks > 0 || updatedRun > 0) {
          log('обновлены точки запуска Gemini (+ ' + flag + '): ярлыков=' + updatedLinks + ', автозапуск Run=' + updatedRun);
        }
        resolve({ updatedLinks, updatedRun });
      }
    );
  });
}

/** Применяет 2-байтный патч к свежей версии Gemini Desktop с обязательным бэкапом и retry при EBUSY/EACCES. */
async function ensurePatched(logFn, opts) {
  const log = typeof logFn === 'function' ? logFn : () => {};
  const allowStopProcess = !opts || opts.allowStopProcess !== false;
  const app = findLatestAppDir();
  if (!app) {
    throw new Error('Gemini Desktop не найден в ' + GEMINI_ROOT);
  }
  const st = inspectPatchStatus(app);
  if (st.ready) {
    return { ok: true, patchedNow: false, app, status: st };
  }

  const wasRunning = isGeminiRunning();
  if (wasRunning) {
    if (!allowStopProcess) {
      return { ok: false, patchedNow: false, needsRestartForPatch: true, wasRunning: true, app, status: st };
    }
    log('останавливаю Gemini.exe для применения патча (' + app.version + ')');
    const stopRes = await stopGeminiProcessesAsync(log);
    if (!stopRes.stopped) {
      return {
        ok: false,
        patchedNow: false,
        locked: true,
        errorCode: 'EBUSY',
        error: 'Процесс Gemini.exe не завершился, файлы заблокированы',
        wasRunning: true,
        app,
        status: st,
      };
    }
  }

  try {
    // 1. Патч Electron Fuse в Gemini.exe
    if (!st.fusePatched) {
      if (st.fuseOffset < 0) {
        throw new Error('Не найден Electron Fuse sentinel в ' + app.exePath);
      }
      if (!fs.existsSync(app.exeBak)) {
        await copyFileWithRetry(app.exePath, app.exeBak);
        log('создан бэкап:', app.exeBak);
      }
      const exeBuf = fs.readFileSync(app.exePath);
      exeBuf[st.fuseOffset] = 0x30; // '0'
      await writeFileWithRetry(app.exePath, exeBuf);
      log('патч Gemini.exe (fuse EnableEmbeddedAsarIntegrityValidation -> 0) выполнен (' + app.version + ')');
    }

    // 2. Патч списка r7 в app.asar (замена той же длины: 23 байта -> 23 байта)
    if (!st.asarPatched) {
      if (st.asarBlockedOffset < 0) {
        throw new Error('Строка "remote-debugging-port" не найдена в ' + app.asarPath);
      }
      if (!fs.existsSync(app.asarBak)) {
        await copyFileWithRetry(app.asarPath, app.asarBak);
        log('создан бэкап:', app.asarBak);
      }
      const asarBuf = fs.readFileSync(app.asarPath);
      PATCHED_SWITCH.copy(asarBuf, st.asarBlockedOffset);
      await writeFileWithRetry(app.asarPath, asarBuf);
      log('патч app.asar (разблокировка --remote-debugging-port) выполнен (' + app.version + ')');
    }
  } catch (e) {
    if (isLockError(e)) {
      log('файлы Gemini (' + app.version + ') заблокированы (' + (e.code || 'EBUSY') + ') — патч отложен до освобождения');
      return {
        ok: false,
        patchedNow: false,
        locked: true,
        errorCode: e.code || 'EBUSY',
        error: e.message,
        wasRunning,
        app,
        status: inspectPatchStatus(app),
      };
    }
    throw e;
  }

  const after = inspectPatchStatus(app);
  if (!after.ready) {
    throw new Error('Проверка после патча не пройдена (' + app.version + ')');
  }
  return { ok: true, patchedNow: true, wasRunning, app, status: after };
}

/** Откатывает патч из .bak файлов. */
async function restoreBackup(logFn) {
  const log = typeof logFn === 'function' ? logFn : () => {};
  const app = findLatestAppDir();
  if (!app) throw new Error('Gemini Desktop не найден в ' + GEMINI_ROOT);

  if (isGeminiRunning()) {
    log('останавливаю Gemini.exe перед откатом...');
    await stopGeminiProcessesAsync(log);
  }

  let restored = 0;
  if (fs.existsSync(app.exeBak)) {
    await copyFileWithRetry(app.exeBak, app.exePath);
    fs.unlinkSync(app.exeBak);
    restored++;
    log('восстановлен:', app.exePath);
  }
  if (fs.existsSync(app.asarBak)) {
    await copyFileWithRetry(app.asarBak, app.asarPath);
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
  return { pid: child.pid, port: p, exePath: app.exePath, version: app.version };
}

/** Гарантирует, что Gemini Desktop пропатчен и (при необходимости) запущен с открытым CDP-портом. */
async function ensureGeminiWithCdp(port, logFn, optsOrRestart) {
  const log = typeof logFn === 'function' ? logFn : () => {};
  const p = port || DEFAULT_CDP_PORT;
  const opts = typeof optsOrRestart === 'object' && optsOrRestart !== null
    ? optsOrRestart
    : { restartIfNoCdp: !!optsOrRestart, launchIfStopped: !!optsOrRestart };
  const restartIfNoCdp = !!opts.restartIfNoCdp;
  const launchIfStopped = !!opts.launchIfStopped;
  const forceRestart = !!opts.forceRestart;

  const latest = findLatestAppDir();
  if (!latest) {
    throw new Error('Gemini Desktop не найден в ' + GEMINI_ROOT);
  }
  const stBefore = inspectPatchStatus(latest);

  if (!forceRestart && stBefore.ready && (await isCdpAlive(p))) {
    return { ok: true, alreadyAlive: true, port: p, app: latest, status: stBefore };
  }

  const runningBefore = isGeminiRunning();
  if (runningBefore && !restartIfNoCdp && !forceRestart) {
    return {
      ok: false,
      alreadyAlive: false,
      needsRestart: true,
      needsPatch: !stBefore.ready,
      port: p,
      app: latest,
      status: stBefore,
    };
  }

  if (runningBefore) {
    log('перезапускаю Gemini.exe (' + latest.version + ') с --remote-debugging-port=' + p);
    const stopRes = await stopGeminiProcessesAsync(log);
    if (!stopRes.stopped) {
      return {
        ok: false,
        alreadyAlive: false,
        patchLocked: true,
        error: 'Не удалось завершить текущий процесс Gemini.exe',
        port: p,
        app: latest,
      };
    }
  }

  const patchRes = await ensurePatched(log, { allowStopProcess: true });
  if (!patchRes.ok) {
    return {
      ok: false,
      alreadyAlive: false,
      patchLocked: !!patchRes.locked,
      needsRestartForPatch: !!patchRes.needsRestartForPatch,
      error: patchRes.error || 'Патч Gemini не применён',
      port: p,
      app: patchRes.app || latest,
      status: patchRes.status,
    };
  }

  if (!runningBefore && !launchIfStopped && !forceRestart) {
    return {
      ok: true,
      alreadyAlive: false,
      notRunning: true,
      patchedNow: !!patchRes.patchedNow,
      port: p,
      app: patchRes.app,
      status: patchRes.status,
    };
  }

  if (!runningBefore) {
    log('запускаю Gemini.exe (' + patchRes.app.version + ') с --remote-debugging-port=' + p);
  }
  launchGeminiWithCdp(patchRes.app, p);
  for (let i = 0; i < 25; i++) {
    await sleep(600);
    if (await isCdpAlive(p)) {
      log('CDP порт ' + p + ' готов (' + patchRes.app.version + ')');
      return {
        ok: true,
        alreadyAlive: false,
        launched: true,
        restarted: runningBefore,
        patchedNow: !!patchRes.patchedNow,
        port: p,
        app: patchRes.app,
      };
    }
  }
  return {
    ok: false,
    alreadyAlive: false,
    launched: true,
    restarted: runningBefore,
    timeout: true,
    patchedNow: !!patchRes.patchedNow,
    port: p,
    app: patchRes.app,
  };
}

module.exports = {
  DEFAULT_CDP_PORT,
  GEMINI_ROOT,
  findLatestAppDir,
  inspectPatchStatus,
  inspectGeminiProcess,
  ensurePatched,
  ensureGeminiShortcuts,
  restoreBackup,
  launchGeminiWithCdp,
  ensureGeminiWithCdp,
  isCdpAlive,
  isGeminiRunning,
  stopGeminiProcesses,
  stopGeminiProcessesAsync,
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
