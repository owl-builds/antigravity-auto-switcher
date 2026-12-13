/* AG+G Switcher — единый автономный оркестратор для Antigravity и Gemini Desktop.
 * - Один запуск, единый фоновый процесс и общий синхронизированный реестр аккаунтов
 * - Независимое включение/отключение каждого оверлея (AG / Gemini) на лету из любой панели
 * - Полная остановка по кнопке «Выход» или stop_agg_switcher.vbs
 */
'use strict';

const fs = require('fs');
const { execFileSync } = require('child_process');
const store = require('./shared_store');
const agMod = require('./ag_module');
const gemMod = require('./gemini_module');

let shuttingDown = false;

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
  store.log('core', 'остановка AG+G Switcher...');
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
  process.on('exit', removePidFile);
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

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

  store.log('core', 'старт AG+G Switcher (AG=' + mods.ag + ', Gemini=' + mods.gemini + ')');
  await applyModules(mods);
}

main().catch((e) => {
  store.log('core', 'fatal:', e.message);
  removePidFile();
  process.exit(1);
});
