/* AG+G Switcher — единый автономный оркестратор для Antigravity и Gemini Desktop.
 * - Один запуск, единый фоновый процесс и общий синхронизированный реестр аккаунтов
 * - Независимое включение/отключение каждого оверлея (AG / Gemini) на лету из любой панели
 * - Полная остановка по кнопке «Выход» или stop_agg_switcher.vbs
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const store = require('./shared_store');
const updater = require('./updater');
const agMod = require('./ag_module');
const gemMod = require('./gemini_module');

const SHUTDOWN_FLAG = path.join(store.SW_DATA, 'cmd.shutdown');
const CHECK_UPD_FLAG = path.join(store.SW_DATA, 'cmd.check_update');
const DO_UPD_FLAG = path.join(store.SW_DATA, 'cmd.do_update');
const RELOAD_CFG_FLAG = path.join(store.SW_DATA, 'cmd.reload_config');
const RESTART_AG_FLAG = path.join(store.SW_DATA, 'cmd.restart_ag');
const RESTART_GEMINI_FLAG = path.join(store.SW_DATA, 'cmd.restart_gemini');
const RECONNECT_GEMINI_FLAG = path.join(store.SW_DATA, 'cmd.reconnect_gemini');
let shuttingDown = false;
let shutdownWatchTimer = null;

function isNodeProcess(pid) {
  try {
    const out = execFileSync('tasklist', ['/FI', 'PID eq ' + pid, '/FO', 'CSV', '/NH'], {
      windowsHide: true,
      timeout: 5000,
      encoding: 'utf8',
    });
    return /node\.exe/i.test(String(out));
  } catch (e) {
    return false;
  }
}

function removePidFile() {
  try {
    if (parseInt(fs.readFileSync(store.LOCK_FILE, 'utf8'), 10) === process.pid) {
      fs.unlinkSync(store.LOCK_FILE);
    }
  } catch (e) { /* ignore */ }
}

async function applyModules(mods) {
  if (shuttingDown) return;
  const agOn = !!(mods && mods.ag);
  const gemOn = !!(mods && mods.gemini);

  if (agOn && !agMod.isRunning()) {
    agMod.start().catch((e) => store.log('ag', 'ошибка старта:', e.message));
  } else if (!agOn && agMod.isRunning()) {
    await agMod.stop().catch(() => {});
  }

  if (gemOn && !gemMod.isRunning()) {
    gemMod.start().catch((e) => store.log('gemini', 'ошибка старта:', e.message));
  } else if (!gemOn && gemMod.isRunning()) {
    await gemMod.stop().catch(() => {});
  }

  // Если пользователь выключил оба модуля по отдельности — завершаем фоновый процесс
  if (!agOn && !gemOn) {
    store.log('core', 'оба модуля отключены — завершаю процесс AG+G Switcher');
    await shutdown();
  }
}

async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  if (shutdownWatchTimer) { clearInterval(shutdownWatchTimer); shutdownWatchTimer = null; }
  try { if (fs.existsSync(SHUTDOWN_FLAG)) fs.unlinkSync(SHUTDOWN_FLAG); } catch (e) { /* ignore */ }
  store.log('core', 'остановка AG+G Switcher...');
  updater.stop();
  await Promise.all([
    agMod.stop().catch(() => {}),
    gemMod.stop().catch(() => {}),
  ]);
  removePidFile();
  process.exit(0);
}

async function main() {
  store.initStorage();
  store.rotateLog();

  // Single-instance защита
  try {
    const pid = parseInt(fs.readFileSync(store.LOCK_FILE, 'utf8'), 10);
    if (pid && pid !== process.pid && isNodeProcess(pid)) {
      store.log('core', 'AG+G Switcher уже запущен (PID ' + pid + ')');
      return;
    }
  } catch (e) { /* ignore */ }

  fs.writeFileSync(store.LOCK_FILE, String(process.pid));
  try { if (fs.existsSync(SHUTDOWN_FLAG)) fs.unlinkSync(SHUTDOWN_FLAG); } catch (e) { /* ignore */ }
  process.on('exit', removePidFile);
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  process.on('unhandledRejection', (reason) => {
    store.log('core', 'unhandledRejection:', String(reason && reason.stack || reason).slice(0, 400));
  });
  process.on('uncaughtException', (err) => {
    store.log('core', 'uncaughtException:', String(err && err.stack || err).slice(0, 400));
  });

  // Сигналы от хоста в трее (выход, проверка обновлений и переключение модулей)
  shutdownWatchTimer = setInterval(() => {
    if (shuttingDown) return;
    if (fs.existsSync(SHUTDOWN_FLAG)) {
      shutdown().catch(() => process.exit(0));
      return;
    }
    if (fs.existsSync(CHECK_UPD_FLAG)) {
      try { fs.unlinkSync(CHECK_UPD_FLAG); } catch (e) { /* ignore */ }
      updater.checkUpdates(true).catch(() => {});
    }
    if (fs.existsSync(DO_UPD_FLAG)) {
      try { fs.unlinkSync(DO_UPD_FLAG); } catch (e) { /* ignore */ }
      updater.doUpdate().catch((e) => store.log('update', 'ошибка doUpdate из трея:', e.message));
    }
    if (fs.existsSync(RELOAD_CFG_FLAG)) {
      try { fs.unlinkSync(RELOAD_CFG_FLAG); } catch (e) { /* ignore */ }
      const mods = store.getModules();
      store.bus.emit('modulesChanged', mods);
    }
    if (fs.existsSync(RESTART_AG_FLAG)) {
      try { fs.unlinkSync(RESTART_AG_FLAG); } catch (e) { /* ignore */ }
      agMod.restartAntigravityWithCdp().catch((e) => store.log('ag', 'ошибка перезапуска AG:', e.message));
    }
    if (fs.existsSync(RESTART_GEMINI_FLAG)) {
      try { fs.unlinkSync(RESTART_GEMINI_FLAG); } catch (e) { /* ignore */ }
      gemMod.restartGeminiWithCdp().catch((e) => store.log('gemini', 'ошибка перезапуска Gemini:', e.message));
    }
    if (fs.existsSync(RECONNECT_GEMINI_FLAG)) {
      try { fs.unlinkSync(RECONNECT_GEMINI_FLAG); } catch (e) { /* ignore */ }
      gemMod.reconnectOrRestartGemini().catch((e) => store.log('gemini', 'ошибка переподключения Gemini:', e.message));
    }
  }, 250);

  store.bus.on('modulesChanged', (mods) => {
    applyModules(mods).catch((e) => store.log('core', 'applyModules error:', e.message));
  });
  store.bus.on('quitAll', () => {
    shutdown().catch(() => process.exit(0));
  });

  // Если при предыдущем выходе оба модуля были выключены — включаем оба заново
  let mods = store.getModules();
  if (!mods.ag && !mods.gemini) {
    mods = store.saveConfig({ modules: { ag: true, gemini: true } }).modules;
  }

  store.log(
    'core',
    'старт AG+G Switcher v' + updater.VERSION +
      (updater.IS_DEV_BUILD ? ' · ' + updater.BUILD_DATE : '') +
      ' (AG=' + mods.ag + ', Gemini=' + mods.gemini + ')'
  );
  updater.start();
  await applyModules(mods);
}

main().catch((e) => {
  store.log('core', 'fatal:', e.message);
  removePidFile();
  process.exit(1);
});
