# AG+G Switcher v2.0.0

## Русский

Крупное обновление форка **Antigravity Auto Switcher** -> **AG+G Switcher**: единый портативный свитчер для **Antigravity** и **Google Gemini Desktop** в одном фоновом процессе.

### Что нового
- **Единый запуск (`AG+G Switcher.exe`):** один фоновый процесс (`agg_switcher.js`) держит независимые CDP-подключения к Antigravity и Gemini Desktop. Оба оверлея стартуют свёрнутыми.
- **Двусторонняя синхронизация аккаунтов:** добавление или удаление аккаунта в одном окне сразу отражается во втором; при первом запуске автоматически импортируются аккаунты из старых папок `AntigravitySwitcher` и `GeminiDesktopSwitcher`.
- **Независимые тумблеры модулей:** внизу каждого оверлея можно отдельно включать/отключать `AG` и `Gemini` на лету, либо полностью остановить фон кнопкой `Выход` / `stop_agg_switcher.vbs`.
- **Реальные 5ч и недельные квоты:** отображение актуальных лимитов в обоих приложениях + отложенное автопереключение при активной генерации (`promptBusy`).
- **Перенос контекста чата в Gemini Desktop:** режим AI-брифа через быструю модель (`Fast`) с передачей файлом и автоматическим удалением временного файла, а также локальный режим (`CTX-1`) и выбор чата из сайдбара или локального архива.
- **Безопасный патч Gemini Desktop:** минимальный 2-байтный патч с автоматическим созданием `.bak`-резервных копий и откатом в один клик через `restore_gemini.bat`.
- **Портативная сборка Windows:** встроенный `runtime\node.exe`, иконка, автоматические ярлыки на рабочем столе и в автозагрузке, автообновление через GitHub Releases (`owl-builds/antigravity-auto-switcher`).

---

## English

Major upgrade of the **Antigravity Auto Switcher** fork -> **AG+G Switcher**: a unified portable account switcher for both **Antigravity** and **Google Gemini Desktop** in a single background process.

### What's New
- **Single launcher (`AG+G Switcher.exe`):** one background daemon (`agg_switcher.js`) manages independent CDP sessions for Antigravity and Gemini Desktop. Both overlays start collapsed.
- **Two-way account sync:** adding or removing an account in either overlay immediately reflects in the other; legacy accounts from `AntigravitySwitcher` and `GeminiDesktopSwitcher` are migrated automatically on first run.
- **Independent module toggles:** enable or disable `AG` and `Gemini` overlays independently on the fly, or exit completely via `Выход` / `stop_agg_switcher.vbs`.
- **Real 5h & weekly quotas:** live quota tracking in both windows with deferred auto-switching while generation is active (`promptBusy`).
- **Gemini chat handoff:** AI brief generation via the `Fast` model delivered as an auto-cleaned attachment file, plus local `CTX-1` mode and chat selection from sidebar or local archive.
- **Safe Gemini Desktop patch:** minimal 2-byte patch with automatic `.bak` backups and one-click rollback via `restore_gemini.bat`.
- **Portable Windows build:** bundled `runtime\node.exe`, desktop & startup shortcuts on first launch, and built-in GitHub Releases self-updater (`owl-builds/antigravity-auto-switcher`).
