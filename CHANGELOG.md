# AG+G Switcher v2.0.1

## Русский

Исправления стабильности для Antigravity, Gemini Desktop и системного трея Windows.

### Что исправлено
- **Тумблеры модулей в трее (`Antigravity` / `Gemini`):** исправлена запись `config.json` без UTF-8 BOM — теперь выключение и включение каждого оверлея из трея срабатывает мгновенно.
- **Обновление прямо из трея:** при наличии новой версии строка `Обновления` показывает `Обновить v…` и запускает скачивание/установку на месте в 1 клик (идти в оверлей больше не нужно).
- **Уведомления Windows:** убраны лишние системные тосты (при ручной проверке, открытом трее, актуальной версии, сбросе кэша и т.д.). Уведомление показывается только при ручном запуске программы и при фоновом обнаружении нового обновления (1 раз за запуск, когда трей закрыт); статус отображается прямо в меню трея.
- **Автонастройка CDP для Antigravity:** при старте программа сама добавляет `--remote-debugging-port=0` в существующие ярлыки Antigravity; если АГ уже запущен без CDP, в меню трея появляется кнопка **«Перезапустить AG с оверлеем»** в 1 клик.
- **Меню системного трея:** исправлено перекрытие панелью скрытых значков Windows (`NotifyIconOverflowWindow`) и добавлено мгновенное закрытие по клику вне меню.
- **Вход в новый аккаунт Gemini Desktop:** исправлен редирект на `/u/0` и обрыв сканирования слотов на неактивированной OSID-сессии.

---

## English

Stability fixes for Antigravity, Google Gemini Desktop, and the Windows system tray.

### Fixes
- **Tray module toggles (`Antigravity` / `Gemini`):** fixed UTF-8 BOM when writing `config.json` so toggling either overlay from the tray takes effect immediately.
- **One-click update from tray:** when a new version is available, the `Обновления` row displays `Обновить v…` and installs the update in place directly from the tray.
- **Windows notifications:** removed noisy tray balloons (manual checks while tray is open, up-to-date checks, cache resets, etc.). Notifications are now shown only on manual launch and on background update detection while the tray is closed (once per session); status is displayed inline in the tray menu.
- **Antigravity CDP setup:** automatically ensures `--remote-debugging-port=0` on existing Antigravity shortcuts and adds a 1-click **Restart AG with overlay** button in the tray when Antigravity was started without CDP.
- **System tray popup:** fixed z-order overlap with the Windows overflow tray (`NotifyIconOverflowWindow`) and instant close on outside click.
- **Gemini Desktop account login:** fixed redirect to `/u/0` and slot scan interruption on unbootstrapped OSID sessions.
