# AG+G Switcher v2.0.1

## Русский

Исправления стабильности для Antigravity, Gemini Desktop и системного трея Windows.

### Что исправлено
- **Тумблеры модулей в трее (`Antigravity` / `Gemini`):** исправлена запись `config.json` без UTF-8 BOM — теперь выключение и включение каждого оверлея из трея срабатывает мгновенно.
- **Уведомления Windows:** убраны лишние системные тосты (при актуальной версии, сбросе кэша и т.д.). Уведомление показывается только при ручном запуске программы и при появлении нового обновления (1 раз за запуск); статус актуальности отображается прямо в меню трея.
- **Автонастройка CDP для Antigravity:** при старте программа сама добавляет `--remote-debugging-port=0` в существующие ярлыки Antigravity; если АГ уже запущен без CDP, в меню трея появляется кнопка **«Перезапустить AG с оверлеем»** в 1 клик.
- **Меню системного трея:** исправлено перекрытие панелью скрытых значков Windows (`NotifyIconOverflowWindow`) и добавлено мгновенное закрытие по клику вне меню.
- **Вход в новый аккаунт Gemini Desktop:** исправлен редирект на `/u/0` и обрыв сканирования слотов на неактивированной OSID-сессии.

---

## English

Stability fixes for Antigravity, Google Gemini Desktop, and the Windows system tray.

### Fixes
- **Tray module toggles (`Antigravity` / `Gemini`):** fixed UTF-8 BOM when writing `config.json` so toggling either overlay from the tray takes effect immediately.
- **Windows notifications:** removed noisy tray balloons (up-to-date checks, cache resets, etc.). Notifications are now shown only on manual launch and when a new update is found (once per session); status is displayed inline in the tray menu.
- **Antigravity CDP setup:** automatically ensures `--remote-debugging-port=0` on existing Antigravity shortcuts and adds a 1-click **Restart AG with overlay** button in the tray when Antigravity was started without CDP.
- **System tray popup:** fixed z-order overlap with the Windows overflow tray (`NotifyIconOverflowWindow`) and instant close on outside click.
- **Gemini Desktop account login:** fixed redirect to `/u/0` and slot scan interruption on unbootstrapped OSID sessions.
