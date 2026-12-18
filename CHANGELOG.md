# AG+G Switcher v2.0.2

## Русский

Исправления стабильности авторизации (Antigravity / Gemini Desktop) и надёжности автозапуска оверлея Gemini Desktop.

### Что исправлено
- **Защита от `Error Unauthenticated` в Antigravity:**
  - Перед переключением аккаунта `access_token` принудительно продлевается, если до истечения осталось < 15 минут.
  - Добавлен фоновый Keep-Alive активного аккаунта (< 12 минут до истечения) с атомарным `read-modify-write` (`cred.ps1 patch-token`) — никогда не затирает более свежий токен Antigravity и не перезагружает окно во время `promptBusy`.
  - Строгая изоляция `unified` vs `legacy` OAuth-клиентов и авто-исправление рассинхронизированного флага `unified` в Windows Credential Manager.
  - Детект отозванной сессии (`invalid_grant`) с исключением из автопереключения и кнопкой **«Нужен вход»** в оверлее; перехват `Error Unauthenticated` в DOM для тихого восстановления токена без потери чата.
- **Стабильность сессий Gemini Desktop:**
  - Фоновый опрос `/u/N/usage` переведён на `redirect: 'manual'` (не уводит основное окно на `accounts.google.com` и не прерывает активный чат).
  - Разлогиненные и переназначенные слоты помечаются в оверлее как **«Сессия истекла — нужен вход»**, исключаются из автопереключения и позволяют перелогиниться по клику.
- **Автозапуск, watchdog CDP и трей для Gemini Desktop:**
  - Автоматический 2-байтный патч и настройка `--remote-debugging-port=9229` в ярлыках и автозапуске, безопасный перезапуск свежего процесса Gemini без обрыва активных чатов.
  - Чистый переинжект оверлея (`destroy()` + `scheduleInject`), флаг `gemini.nocdp` и кнопка **«Перезапустить Gemini с оверлеем»** в системном трее.

---

## English

Authentication stability fixes (Antigravity / Gemini Desktop) and reliable Gemini Desktop CDP overlay startup.

### Fixes
- **Antigravity `Error Unauthenticated` prevention:**
  - Forces an `access_token` refresh before account switching whenever remaining TTL is under 15 minutes.
  - Background keep-alive for the active account (< 12 min TTL) via atomic read-modify-write (`cred.ps1 patch-token`) — never overwrites fresher tokens refreshed by Antigravity and never reloads while `promptBusy` is true.
  - Strict `unified` vs `legacy` OAuth client isolation with automatic self-healing of mismatched `unified` flags in Windows Credential Manager.
  - Detects revoked sessions (`invalid_grant`), excludes them from auto-switch, adds a 1-click re-login button, and silently refreshes the token when `Error Unauthenticated` appears in the DOM without losing the chat.
- **Gemini Desktop session safety:**
  - Background `/u/N/usage` quota polling now uses `redirect: 'manual'` so it never redirects the active window to `accounts.google.com` or interrupts active prompts.
  - Expired/reassigned slots are flagged in the overlay, excluded from auto-switch, and offer manual 1-click re-login.
- **Gemini Desktop CDP watchdog & tray recovery:**
  - Automatic shortcut/autostart CDP configuration, safe restart of fresh processes without disrupting active chats, clean overlay re-injection (`destroy()` + `scheduleInject`), `gemini.nocdp` status flag, and a 1-click **Restart Gemini with overlay** tray action.

---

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
