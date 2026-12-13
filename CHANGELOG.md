# AG+G Switcher v2.0.0

## Русский

Крупное обновление форка **Antigravity Auto Switcher** -> **AG+G Switcher**: единый самодостаточный **`AG+G Switcher.exe`** для **Antigravity** и **Google Gemini Desktop** с современным системным треем, двусторонней синхронизацией аккаунтов и защитой токенов через Windows DPAPI.

### Что нового
- **Один портативный `AG+G Switcher.exe` (1-file EXE):** никаких архивов, распаковки, лишних папок рядом, навязчивых ярлыков на рабочем столе и всплывающих окон с «ОК». Встроенный сжатый рантайм (`AGGPAYLOAD`) с уникальным `AGGBUILDID` (SHA256) автоматически обновляет кэш `%LOCALAPPDATA%\AG+G Switcher\runtime` и чистит старые версии.
- **Современный системный трей (Windows 11):** кастомное DPI-aware тёмное меню с версией `v2.0.0`, быстрыми тумблерами **`Antigravity` / `Gemini`**, тумблером **`Автозапуск с Windows`** (по умолчанию ВКЛ с `--silent`), живым статусом обновлений, ссылкой на GitHub, перезапуском со сбросом кэша и мягким выходом (`cmd.shutdown`, снимает оба оверлея и закрывает CDP).
- **Общее автообновление (`updater.js`):** проверка релизов `owl-builds/antigravity-auto-switcher`, баннер «Обновить» с прогрессом в **обоих** оверлеях и в трее, замена запущенного `AG+G Switcher.exe` на месте и автоперезапуск. В футерах оверлеев — версия `v2.0.0` и кнопка ручной проверки обновлений.
- **Двусторонняя синхронизация аккаунтов:** добавление/удаление аккаунта в одной панели сразу отражается во второй, быстрый вход в 1 клик (`Войти в АГ` / `Войти`), автомиграция старых списков из `AntigravitySwitcher` и `GeminiDesktopSwitcher`.
- **Реальные 5ч и недельные квоты:** отображение актуальных лимитов в обоих окнах, переключатель `Gemini / Claude` в Antigravity, бейджи `PRO`/`ULTRA` в Gemini Desktop и отложенное автопереключение при активной генерации (`promptBusy`).
- **Перенос чата в Gemini Desktop:** AI-бриф через быструю модель (`Fast`) файлом с автоматическим удалением временного файла `.handoff_tmp`, плюс локальный режим сжатия (`CTX-1`).
- **Безопасность и прозрачность данных:** OAuth-токены в `ag_accounts.json` шифруются через **Windows DPAPI** (`CurrentUser`, `DPAPI1:`). Фоновое хранение чатов полностью убрано — добавлена кнопка **«Скачать чат…»** (системный диалог «Сохранить как…» в `.md`).
- **Безопасный патч Gemini Desktop:** минимальный 2-байтный патч с автоматическим созданием `.bak`-копий и откатом через `restore_gemini.bat`.

---

## English

Major upgrade of the **Antigravity Auto Switcher** fork -> **AG+G Switcher**: a single self-contained **`AG+G Switcher.exe`** for **Antigravity** and **Google Gemini Desktop** with a modern Windows 11 system tray, two-way account sync, and Windows DPAPI token encryption.

### What's New
- **Single-file portable `AG+G Switcher.exe`:** no ZIP archives, extra folders, forced desktop shortcuts, or modal popups. Bundled compressed runtime (`AGGPAYLOAD`) with a SHA256-based `AGGBUILDID` automatically updates `%LOCALAPPDATA%\AG+G Switcher\runtime` and prunes older builds.
- **Modern Windows 11 system tray:** custom DPI-aware dark popup menu with version `v2.0.0`, quick **`Antigravity` / `Gemini`** overlay toggles, **`Start with Windows`** toggle (enabled by default with `--silent`), live update status, GitHub link, cache-reset restart, and graceful exit (`cmd.shutdown` cleanly tears down both overlays and CDP sessions).
- **Unified self-updater (`updater.js`):** checks `owl-builds/antigravity-auto-switcher` releases, shows update banner & progress in **both** overlays and tray, replaces the running `AG+G Switcher.exe` in place, and restarts automatically. Both overlay footers show `v2.0.0` and a manual check button.
- **Two-way account sync:** adding or removing an account in either overlay immediately reflects in the other, with 1-click sign-in and automatic migration from legacy `AntigravitySwitcher` / `GeminiDesktopSwitcher` stores.
- **Real 5h & weekly quotas:** live quota bars in both apps, `Gemini / Claude` switch in Antigravity, `PRO`/`ULTRA` badges in Gemini Desktop, and deferred auto-switching during active responses (`promptBusy`).
- **Gemini chat handoff:** full-chat AI brief via the `Fast` model delivered as an auto-deleted attachment file (`.handoff_tmp`), plus offline local compression (`CTX-1`).
- **Security & privacy:** OAuth tokens in `ag_accounts.json` are encrypted via native **Windows DPAPI** (`CurrentUser`, `DPAPI1:`). Background chat storage is completely removed — replaced by a manual **"Download chat…"** button (native Windows Save As dialog to `.md`).
- **Safe Gemini Desktop patch:** minimal 2-byte CDP patch with automatic `.bak` backups and rollback via `restore_gemini.bat`.
