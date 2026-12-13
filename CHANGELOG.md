# AG+G Switcher v2.0.0

## Русский

Единый самодостаточный **`AG+G Switcher.exe`** для **Antigravity** и **Google Gemini Desktop** (развитие форка `antigravity-auto-switcher`).

### Ключевые возможности
- **Один портативный файл `AG+G Switcher.exe`:** без `.zip`-архивов, папок рядом и принудительных ярлыков на рабочем столе; рантайм встроен внутрь, кэш обновляется автоматически при каждой сборке.
- **Системный трей (Windows 11):** тёмное popup-меню с раздельными тумблерами **`Antigravity` / `Gemini`**, автозапуском с Windows, ручной проверкой обновлений, перезапуском со сбросом кэша, мягким выходом и пунктом **«Удалить полностью…»** (чистое удаление всех данных, токенов, кэша, автозапуска, откат патча Gemini и самоудаление `.exe`).
- **Общее автообновление:** проверка релизов и обновление `AG+G Switcher.exe` на месте из обоих оверлеев и трея.
- **Оверлей для Google Gemini Desktop:** реальные 5-часовые и недельные квоты (`PRO` / `ULTRA` / `FREE`), мгновенная смена слотов `/u/N/`, отложенное автопереключение без обрыва ответа.
- **Умный перенос чата в Gemini:** полная выжимка всего чата (включая скриншоты, файлы и код) на быстрой модели (`Fast`) с передачей в новый аккаунт файлом и автоудалением временного файла (+ локальный фоллбэк `CTX-1` и ручной экспорт **«Скачать чат…»** в `.md`).
- **Двусторонняя синхронизация аккаунтов:** общий список между Antigravity и Gemini Desktop с входом в 1 клик.
- **Приватность:** шифрование OAuth-токенов через **Windows DPAPI** (`CurrentUser`), отсутствие фонового хранения чатов.

---

## English

Single self-contained **`AG+G Switcher.exe`** for **Antigravity** and **Google Gemini Desktop** (evolution of the `antigravity-auto-switcher` fork).

### Highlights
- **Single portable `AG+G Switcher.exe`:** no ZIP extraction, extra folders, or forced desktop shortcuts; runtime is bundled inside with automatic cache invalidation per build.
- **Windows 11 system tray:** custom dark popup menu with separate **`Antigravity` / `Gemini`** toggles, Start with Windows, manual update check, cache-reset restart, graceful exit, and **Complete Uninstall** (removes all saved accounts/tokens, cache, autostart entry, restores the Gemini Desktop patch from `.bak`, and deletes the `.exe` itself).
- **Unified self-updater:** checks releases and updates `AG+G Switcher.exe` in place from both overlays and the tray.
- **Google Gemini Desktop overlay:** real 5h & weekly quotas (`PRO` / `ULTRA` / `FREE`), instant `/u/N/` switching, and deferred auto-switching while a response is streaming.
- **Smart Gemini chat handoff:** full-chat semantic brief via the `Fast` model (preserving images, files, and code) delivered as an auto-deleted attachment file (+ local `CTX-1` fallback and manual **"Download chat…"** `.md` export).
- **Two-way account sync:** shared account list across Antigravity and Gemini Desktop with 1-click sign-in.
- **Privacy:** OAuth tokens encrypted via **Windows DPAPI** (`CurrentUser`), zero background chat storage on disk.
