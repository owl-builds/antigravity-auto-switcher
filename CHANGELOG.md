# AG+G Switcher v2.1.7

## Русский

Детект пробного тарифа `Google AI Pro · Trial`, точный вывод процентов квот, уведомление о снижении лимитов и авто-обновление инжектированной панели без перезапуска Antigravity.

### Что нового
- **Флаг и бейдж `AI Pro · Trial` (`src/ag_module.js`, `src/ag_ui.js`):** свитчер распознаёт пробные тарифы (`Trial`) по метаданным API (`tierId`/`tierName`/`description`), косвенно по урезанию флагманских (`Neon`/`Carbon`) или 3P (`Claude`) моделей на `AI Pro`, а также через DOM-перехватчик уведомления Antigravity (`Google AI Pro · Trial`). Для таких аккаунтов отображается отдельный бейдж `AI Pro · Trial`.
- **Точные проценты квот (`src/ag_ui.js`):** прогресс-бары показывают десятые доли процента (`0.1%`, без грубого округления `99.6%` в `100%`), а всплывающий тултип — сотые (`0.01%`).
- **Баннер снижения лимитов (`computeLimitDrop`, `renderLimitDropLine`):** при переходе аккаунта на `Trial`, потере флагманских/сторонних моделей или резкой просадке квоты между опросами под прогресс-барами появляется инлайн-уведомление с точной дельтой (`5ч −X.X%`, `нед −Y.Y%`), списком скрытых моделей и кнопкой закрытия `×`.
- **Горячее обновление оверлея (`UI_REV` в `src/ag_ui.js`):** при обновлении свитчера старая инжектированная панель в открытом окне Antigravity автоматически заменяется новой без перезагрузки окна.

---

## English

Adds `Google AI Pro · Trial` detection and badge, decimal quota precision, limit-drop alerts, and automatic hot-replacement of the injected panel without restarting Antigravity.

### What's New
- **`AI Pro · Trial` detection & badge (`src/ag_module.js`, `src/ag_ui.js`):** detects trial plans from API tier metadata (`tierId`/`tierName`/`description`), indirectly when frontier (`Neon`/`Carbon`) or 3P (`Claude`) models are stripped on `AI Pro`, and via DOM interception of Antigravity's `Google AI Pro · Trial` banner. Displays a distinct `AI Pro · Trial` badge.
- **Exact quota precision (`src/ag_ui.js`):** quota bars now display `0.1%` precision (no longer rounding `99.6%` up to `100%`), with `0.01%` precision inside tooltips.
- **Limit-drop alert banner (`computeLimitDrop`, `renderLimitDropLine`):** tracks quota and model changes between polls and renders a dismissible inline banner under the account's bars when a plan switches to `Trial`, models are restricted, or quota drops sharply (`5h −X.X%`, `weekly −Y.Y%`).
- **Automatic UI hot-reload (`UI_REV` in `src/ag_ui.js`):** stale injected panels in already-open Antigravity windows are automatically destroyed and replaced on switcher updates without needing a window reload.

---

# AG+G Switcher v2.1.6

## Русский

Релиз совместимости с изменениями на стороне Google: исправлено определение подписки и раздельных квот `5ч / нед` для личных аккаунтов на едином OAuth-клиенте (`unified`), добавлена поддержка официальных окон квот для `Team Premium` (с сохранением локального оценщика `~XX%` как резерва), усилена защита `ag_cache.json` и добавлено динамическое определение версии Antigravity.

### Изменения на стороне Google для личных аккаунтов (`AI Pro` и др.)
- **Явная передача трека аккаунта (`src/ag_module.js`):** Google начал переводить личные аккаунты на единый OAuth-клиент (`unified`). Без явного указания типа аккаунта в заголовке (`X-Aicode-Account-Track: consumer`) фоновые запросы попадали в корпоративный трек (`business`), из-за чего у неактивных аккаунтов пропадал бейдж подписки (`AI Pro`), а вместо раздельных полос `5ч` и `нед` приходила общая группа `"All Models"` (в панели отображалась одна полоса `Квота 100%`).
- **Автоматический откат на `consumer`:** функция `resolveAccountTrack()` теперь выставляет корректный заголовок `X-Aicode-Account-Track` для каждого аккаунта, а при пустом ответе `loadCodeAssist` на корпоративном треке `directQuota()` автоматически повторяет запрос с треком `consumer`. Благодаря этому бейдж тарифа и раздельные окна `5ч / нед` (для Gemini и Claude/GPT) снова стабильно определяются в фоне.

### Изменения на стороне Google для корпоративного тарифа `Team Premium`
- **Официальные бакеты `5ч` и `нед` (`src/ag_module.js`):** серверы Google начали отдавать официальные числовые бакеты `5ч` и `нед` для корпоративного тарифа `Team Premium`. Свитчер автоматически распознаёт официальные данные и сразу показывает точные полосы `5ч / нед`.
- **Локальный оценщик как автоматический резерв:** для корпоративных тарифов и сред, где официальные проценты по-прежнему не возвращаются, локальный оценщик `~XX%` автоматически остаётся резервным источником.

### Защита кэша и совместимость с обновлениями Antigravity
- **Динамическая версия клиента Antigravity (`resolveAgLsVersion`, `getAgUserAgent`):** `User-Agent` для прямых запросов к Google API теперь берёт актуальный `lsVersion` из свежего `hub_*.json` (с кэшем на 30 секунд и откатом на `2.42.0`) вместо захардкоженной версии.
- **Защита `ag_cache.json` (`tryOnlineQuotas`, `applyModelQuotaFallback`, `fetchLoadCodeAssist`):** пустой ответ о тарифе (без `planName`/`planTierId`/`projectId`) и безтаймерный резерв `Квота 100%` (`pct >= 0.995` без `reset`) больше не затирают валидные неистёкшие окна `5ч / нед` и бейдж подписки. При `thirdPartyAllowed === false` старый слот Claude очищается, а ошибочно сохранённый Gemini-резерв внутри `existing.claude` игнорируется.
- **Корректный разбор `"All Models"` и фильтрация служебных моделей (`parseQuota`, `parseModelsQuota`, `lsUserStatus`):** модели Gemini из сводной группы `"All Models"` больше не попадают в слот Claude (группа помечается как резервный формат `allModelsFallback` с раздельным разбором Gemini и Claude/GPT); усилена фильтрация служебных моделей автодополнения (`tab_*` и `*autocomplete*`).
- **Анти-спам диагностика (`logDiag`):** аномальные ответы API (сбои `loadCodeAssist` на основном и резервном хостах, пустые метаданные тарифа и причины `ineligibleTiers`, сбой `retrieveUserQuotaSummary`, возврат сводной группы `"All Models"`) пишутся в `panel.log` не чаще одного раза в 10 минут на ключ.

---

## English

Google-side compatibility release: restores subscription badges and split `5h / weekly` quotas for personal accounts migrated to the unified OAuth client, displays official `5h / weekly` buckets when Google returns them for `Team Premium` (keeping the local `~XX%` estimator as an automatic fallback), hardens `ag_cache.json`, and dynamically detects the Antigravity client version.

### Google-Side Change for Personal Accounts (`AI Pro`, etc.)
- **Explicit account-track header (`src/ag_module.js`):** Google started migrating personal accounts to the unified OAuth client (`unified`). Without an explicit `X-Aicode-Account-Track: consumer` header, background requests landed on the `business` track, causing inactive accounts to lose their subscription badge (`AI Pro`) and receive a legacy `"All Models"` summary group (rendered as a single `Квота 100%` bar) instead of split `5h` and `weekly` buckets.
- **Automatic `consumer` fallback:** `resolveAccountTrack()` now sets `X-Aicode-Account-Track` per account, and if `loadCodeAssist` returns empty tier metadata on a non-consumer track, `directQuota()` automatically retries on `consumer`. Subscription badges and split `5h / weekly` windows (for Gemini and Claude/GPT) now resolve reliably in the background again.

### Google-Side Change for `Team Premium`
- **Official `5h` and `weekly` buckets (`src/ag_module.js`):** Google servers started returning official numeric `5h` and `weekly` buckets for corporate `Team Premium` plans. The switcher automatically detects official values and immediately renders exact `5h / weekly` bars.
- **Local estimator preserved as fallback:** the local `~XX%` estimator automatically remains the fallback for corporate plans and environments where official percentages are still unavailable.

### Cache Protection & Antigravity Update Compatibility
- **Dynamic Antigravity client version (`resolveAgLsVersion`, `getAgUserAgent`):** `User-Agent` for direct Google API requests now reads the live `lsVersion` from the freshest `hub_*.json` (cached for 30s with `2.42.0` fallback) instead of a hardcoded version.
- **`ag_cache.json` protection (`tryOnlineQuotas`, `applyModelQuotaFallback`, `fetchLoadCodeAssist`):** empty tier responses (missing `planName`/`planTierId`/`projectId`) and timerless `100%` fallback responses (`pct >= 0.995` with no `reset`) no longer overwrite valid non-expired `5h / weekly` windows or subscription badges. Stale Claude slots are cleared when `thirdPartyAllowed === false`, and any Gemini fallback previously stored under `existing.claude` is ignored.
- **Safe `"All Models"` parsing & stricter internal-model filtering (`parseQuota`, `parseModelsQuota`, `lsUserStatus`):** Gemini buckets inside the legacy `"All Models"` group no longer leak into the Claude slot (marked as `allModelsFallback` with separate Gemini vs Claude/GPT parsing); filtering of autocomplete utility models (`tab_*` and `*autocomplete*`) is hardened across all parsers.
- **Rate-limited diagnostic logging (`logDiag`):** anomalous API responses (`loadCodeAssist` failures on primary/fallback hosts, empty tier metadata and `ineligibleTiers` reason codes, `retrieveUserQuotaSummary` failures, and `"All Models"` fallback responses) are logged to `panel.log` at most once per 10 minutes per key.

---

# AG+G Switcher v2.1.5

## Русский

Крупный сводный выпуск (**v2.1.3 – v2.1.5**): полный редизайн и **нативное встраивание переключателей в композер Antigravity и Gemini Desktop** с живой адаптацией под темы, чистые карточки корпоративных аккаунтов Gemini Workspace / Enterprise без фейковых лимитов (с сохранением реакции на реальный `HTTP/API 429`), полная поддержка **Native Sign-In**, бронебойный перенос чатов с защитой от смены чата (`expectedChatId`) и перезагрузки окна (`-32000`), переработанный экспорт Markdown, персистентность настроек и обновлённый апдейтер.

### Новый дизайн и нативное встраивание в композер
- **Нативное встраивание в композер Antigravity (`ag_ui.js`):**
  - Вместо плавающей поверх интерфейса плашки свитчер встроен прямо в нижнюю панель композера Antigravity рядом с кнопкой выбора модели (безопасный `appendChild` в левый flex-контейнер без конфликтов с React `removeChild` при обновлении соседей).
  - Выпадающее меню-поповер оформлено в языке родного меню выбора модели (всегда стартует закрытым, закрывается кликом снаружи или по `Escape`, выравнивается по левому краю триггера с clamp внутри viewport и автоматическим fallback в угол экрана).
  - Добавлены 3 адаптивных режима ширины триггера через `ResizeObserver` (`wide` / `mid` / `narrow`) — чип никогда не сжимает кнопку модели и не налезает на Turbo / микрофон; `MutationObserver` с rAF-дебаунсом мгновенно возвращает триггер при смене чата, `New Conversation` и переключении вкладок.
  - **Живая адаптивная темизация под любую тему Antigravity:** реальное определение светлой и тёмной палитры по вычисленной яркости CSS-переменных и поверхности композера (`Dark`, `Dracula`, `Catppuccin`, `Solarized Light` и пользовательские темы) с гарантированным контрастом акцентов и адаптивным hover-тултипом прогресс-баров.
- **Нативное встраивание в тулбар композера Gemini Desktop и стиль Material 3 (`gemini_ui.js`):**
  - Триггер встроен прямо в тулбар композера Gemini (в `.leading-actions-wrapper` с `margin-left:auto` вплотную слева от кнопки выбора модели) без сжатия соседних кнопок (например, `Share screen`).
  - Выпадающее меню-поповер переработано в стиле **Material 3** с автоматической адаптацией под светлую и тёмную тему `gemini.google.com`, адаптивными режимами ширины триггера (`wide` / `mid` / `narrow`), авто-перевстраиванием при перерисовках Angular и плавными анимациями.
  - Исправлено визуальное отображение и стилизация чекбоксов **«Автоотправка»** и **«Автосмена при лимите»** в тёмной и светлой темах.

### Корпоративные аккаунты Gemini Workspace / Enterprise и точные квоты
- **Чистый интерфейс Workspace / Enterprise без фейковых лимитов (`quota_estimator.js`, `gemini_module.js`, `gemini_ui.js`, `shared_store.js`):**
  - Для корпоративных аккаунтов Gemini Desktop (`Workspace` / `Enterprise`) полностью отключены искусственный расчёт квот, полосы процентов, `~XX%`, «Возврат квоты», счётчики запросов за `5ч`/`нед`, DOM-сканер баннеров/промптов и запись `gemini_workspace_quota.json` (удалены и мёртвые константы `GEM_WORKSPACE_QUOTA_FILE` / `WORKSPACE_QUOTA_FILE`).
  - В карточке и триггере корпоративного аккаунта больше нет шкал и текстов про лимиты/админку — отображаются только статус аккаунта (`Активен`, бейдж `Workspace` / `Enterprise`) и переключение (`WS` / `Ent` / `Workspace` / `Enterprise`).
  - Оставлена только чистая сетевая реакция на реальный `HTTP/API 429` (`fetch` / `XHR`: статус `429` или HTTP-ошибка `≥ 400` с `RESOURCE_EXHAUSTED` / `QUOTA_EXHAUSTED` / `RATE_LIMIT_EXCEEDED`) с in-memory cooldown — и только при включённой опции «Автосмена при лимите».
  - Раздельные точные бакеты `5ч` и `нед` для consumer-аккаунтов (`AI Pro` / `AI Ultra`) в Gemini и корпоративный расчёт квот в Antigravity сохранены без изменений.

### Поддержка Native Sign-In и мультиаккаунтности Gemini Desktop
- **Нативная авторизация `window.geminiNative` (`gemini_module.js`, `gemini_ui.js`):**
  - Полная поддержка `window.geminiNative` в Gemini Desktop `app-1.29+`: кнопка «Войти» запускает официальный нативный OAuth (или переключает на сохранённый профиль через `switchAccount(nativeId)`) с мгновенной обратной связью и подпиской `onAccountsChanged`.
  - Устранены ложные сбросы сессии: временный пустой ответ `listAccounts()` во время `rf()`/обмена кук не сбрасывает профили, отключена ложная коллизия `slot0Owner` при `nativeSignInActive`, а `selectGeminiTargets()` отфильтровывает скрытые окна `MergeSession`/`CheckCookie`/`SetSID`/`SetOSID` с автопереподключением CDP после `loading.html`.
  - Сохраняется кэш окон `fiveh` / `weekly` неактивных consumer-аккаунтов при переключении на Workspace в режиме `nativeSignInActive` (локальный сброс до `100%` только после истечения `resetAt`).
  - Для классического multi-login сохранена жёсткая уникальность слотов `ListAccounts` (`liveSlotOwner`), поддержка `?authuser=N`, `/a/<domain>/` и `business.gemini.google`, а также резерв на живой Workspace/Enterprise в `maybeAutoSwitch()`.

### Надёжный перенос чатов (Handoff) и переработанный экспорт Markdown
- **Защита от смены чата (`expectedChatId`) во время переноса и экспорта (`gemini_module.js`, `gemini_ui.js`):**
  - Строгая проверка ID чата во всех операциях (`generateAiBrief`, `loadFullChatHistory`, `extractCurrentChat`, `doSwitch`, `exportChat`, `copyChatMd`): при переключении на другой чат чтение чужого DOM немедленно останавливается; при переносе выполняется попытка возврата к исходному чату, а при неудаче перенос отменяется с предупреждением без подмены контекста. В прогресс-баре добавлена подсказка не переключать чат.
- **Устойчивость к перезагрузке окна (`-32000`) и спасение контекста (`gemini_module.js`, `gemini_ui.js`):**
  - Перезагрузка или навигация окна Gemini во время `switchAccount()` (`-32000`, `Target closed`, `Execution context was destroyed`) больше не обрывает переключение и не теряет подготовленный контекст — выполняются переподключение CDP и повторы вставки.
  - Сырой JSON ошибок заменён на понятные русские сообщения; при неудачной доставке контекст автоматически сохраняется в `%USERPROFILE%\Downloads\Gemini Chats\` и копируется в буфер обмена.
- **Пустые чаты и работа при 0% лимита (`gemini_module.js`, `gemini_ui.js`):**
  - Пустые чаты полностью пропускают `AI-выжимку` и `CTX-1` и мгновенно переключают аккаунт без служебного промпта.
  - Языконезависимый структурный детектор завершения ответа в `generateAiBrief()` (`.response-footer.complete`, видимые `message-actions`, иконка `stop`, стабильность текста и привязка к DOM-узлу) устранил зависание на 76%.
  - Настраиваемый `timeoutMs` в `Cdp.send()` / `evaluate()` (90с для `extractCurrentChat`), мгновенный откат на локальный `CTX-1` при `<=1%` квоты или `disabled`-отправке, быстрый обрыв на ошибках (2–3с) и `pierce: true` при прикреплении файла с текстовым fallback.
- **Новый экспорт чатов в Markdown (`gemini_module.js`, `gemini_ui.js`):**
  - Точный поиск скроллера истории чата (`findChatScroller`) и адаптивная подгрузка всей истории до первого сообщения со стабильными ключами `turnId` и восстановлением позиции скролла.
  - Сохраняются маркированные, нумерованные и вложенные списки (`ul.query-bullet-list`, `ol.query-numbered-list`, `data-indent`), короткие строки `aria-hidden="true"`, маркеры `[Изображение]` / `[Вложение: имя_файла]` и чистый рекурсивный конвертер HTML → Markdown (язык кода в ```` ```lang ````, без `Plaintext` и кнопок копирования, с заголовками, выделениями, инлайн-кодом, цитатами, ссылками и GFM-таблицами).
  - Исправлены кодировка, z-order поверх `Gemini.exe` и подавление CLIXML в `SaveFileDialog` с авто-fallback в `Downloads\Gemini Chats\`; добавлена кнопка **«Копировать MD»** в 1 клик и учёт `handoffMode === 'pick'`.

### Стабильность, персистентность, трей и апдейтер
- **Персистентность настроек `geminiUi` и `agUi` (`shared_store.js`, `gemini_module.js`, `gemini_ui.js`):** сортировка, скрытие адресов и параметры переноса сохраняются в `%APPDATA%\AG+G Switcher\config.json` (с одноразовой миграцией из `localStorage` и debounce 150 мс) и переживают перезапуски, смену доменов и перезагрузки Native Sign-In.
- **Устойчивость оверлея Gemini (`gemini_module.js`, `gemini_ui.js`):** единый предикат хостов (`gemini.google.com`, `business.gemini.google`, `*.gemini.google`), исключение `/mini`, `app://bundle/*`, `devtools://` и `about:blank`, каскадный фоллбэк Trusted Types (`createPolicy` → `defaultPolicy` с проверкой DOM/SVG → чистый DOM-парсер без `innerHTML`), защита heartbeat `ping/pong` от троттлинга свёрнутых окон и дедупликация `pageInfo`/`render()` с сохранением `scrollTop`.
- **Честный статус трея и диагностика (`agg_switcher.js`, `build\launcher.cs`):** статус Gemini через `gemini.status.json` (`ok | nocdp | no_target | inject_failed | stopped`) с кнопкой переподключения/перезапуска, исправление `NullReferenceException` в popup трея и логирование `unhandledRejection`/`uncaughtException`.
- **Апдейтер дев-билдов, единая метка версии и CI-релизы (`updater.js`, `build\launcher.cs`, `ag_ui.js`, `gemini_ui.js`, `.github/`):** детерминированная проверка `isUpdateAvailable` корректно обновляет дев-билды на релиз той же версии без повторных срабатываний; ручная проверка в трее мгновенно сбрасывает кулдаун и запрашивает GitHub Releases API без кэша; единый формат версии (`vX.Y.Z · DD.MM HH:MM` для дев-билда, `vX.Y.Z` для `-Release`) и автоизвлечение описания одной версии из `CHANGELOG.md` без дубля заголовка.

---

## English

Major consolidated release (**v2.1.3 – v2.1.5**): complete UI redesign with **native composer docking in both Antigravity and Gemini Desktop** and live adaptive theming, clean Gemini Workspace / Enterprise cards without fake quotas (keeping real `HTTP/API 429` auto-switch), full **Native Sign-In** support, hardened chat handoff with mid-flight chat-switch (`expectedChatId`) and navigation (`-32000`) guards, rebuilt Markdown export, persistent UI settings, and an improved updater.

### Native Composer Docking & Redesign
- **Antigravity composer docking & adaptive themes (`ag_ui.js`):**
  - Replaced the floating overlay with an inline trigger docked directly inside the Antigravity composer bar next to the model selector (`appendChild` into the left flex container so React sibling updates never break on `removeChild`).
  - Redesigned the dropdown popover in the native model-menu style (starts closed, dismisses on outside click or `Escape`, aligns to the trigger with viewport clamping and corner fallback), added `ResizeObserver`-driven responsive width tiers (`wide` / `mid` / `narrow`) so the model button and Turbo/mic controls are never squeezed, and auto-reattaches via `MutationObserver` on chat/tab switches.
  - Added live adaptive theming that computes real surface/variable luminance across dark and light Antigravity themes (`Dark`, `Dracula`, `Catppuccin`, `Solarized Light`, custom themes) with guaranteed accent contrast and an adaptive quota hover tooltip.
- **Gemini Desktop toolbar docking & Material 3 UI (`gemini_ui.js`):**
  - Docked the trigger inline inside Gemini's composer toolbar (`.leading-actions-wrapper` with `margin-left:auto` right beside the model picker) without compressing neighboring buttons such as Share screen.
  - Rebuilt the dropdown menu in **Material 3** (Dark + Light theme adaptation), added responsive trigger tiers (`wide` / `mid` / `narrow`) and Angular DOM re-docking, and fixed dark/light checkbox styling for «Автоотправка» and «Автосмена при лимите».

### Clean Gemini Workspace / Enterprise Cards & Accurate Quotas
- **No fake Workspace / Enterprise limits in Gemini (`quota_estimator.js`, `gemini_module.js`, `gemini_ui.js`, `shared_store.js`):**
  - Disabled estimated quota calculation, percentage bars, `~XX%`, «Возврат квоты», `5h`/`weekly` request counters, DOM prompt/banner scanners, and writing `gemini_workspace_quota.json` (and removed unused `GEM_WORKSPACE_QUOTA_FILE` / `WORKSPACE_QUOTA_FILE` constants).
  - Enterprise / Workspace cards and triggers show only account status (`Активен`, `Workspace` / `Enterprise` badge) and switching — no quota bars or limit/admin notices.
  - Kept strictly network-level reaction to real `HTTP/API 429` responses (`fetch` / `XHR` status `429` or HTTP `≥ 400` with `RESOURCE_EXHAUSTED` / `QUOTA_EXHAUSTED` / `RATE_LIMIT_EXCEEDED`) with in-memory cooldown when auto-switch is enabled.
  - Split `5h` and `weekly` quota buckets for consumer `AI Pro` / `AI Ultra` accounts and Antigravity's corporate quota estimator remain untouched.

### Gemini Native Sign-In & Multi-Account Reliability
- **Full `window.geminiNative` support (`gemini_module.js`, `gemini_ui.js`):** supports native OAuth sign-in and `switchAccount(nativeId)` in Gemini Desktop `app-1.29+`, `onAccountsChanged` subscription, protection against transient empty `listAccounts()` resets during `rf()`/cookie exchange, false `slot0Owner` collision prevention, hidden auth-window filtering (`MergeSession`/`CheckCookie`/`SetSID`/`SetOSID`) with automatic CDP reconnect after `loading.html`, and preservation of cached consumer `fiveh`/`weekly` quotas while switched to Workspace. Classic multi-login keeps strict `ListAccounts` slot uniqueness, `?authuser=N`, `/a/<domain>/`, `business.gemini.google`, and Workspace fallback in `maybeAutoSwitch()`.

### Hardened Chat Handoff & Rebuilt Markdown Export
- **Mid-flight chat-switch guard (`expectedChatId`) & navigation resilience (`-32000`):** validates `expectedChatId` across `generateAiBrief()`, `loadFullChatHistory()`, `extractCurrentChat()`, `doSwitch()`, and export/copy (aborting foreign DOM reads with a single auto-return attempt or clean cancel + warning); survives window reloads/navigation (`-32000`, `Target closed`, `Execution context was destroyed`) during `switchAccount()` via CDP reconnect and context-insertion retries; replaces raw error JSON with readable messages and rescues context to `%USERPROFILE%\Downloads\Gemini Chats\` plus clipboard on delivery failure.
- **Empty chats & 0% quota fallback:** skips AI brief and `CTX-1` on empty chats; uses structural completion detection in `generateAiBrief()` (fixing the 76% hang); adds configurable CDP timeouts (90s for extraction), instant local `CTX-1` fallback at `<=1%` quota or disabled composer, fast 2–3s error aborts, and `pierce: true` file attachment with inline fallback.
- **Rebuilt Markdown export:** locates the true chat scroller (`findChatScroller`), adaptively loads full history down to the first turn with stable `turnId` keys and scroll restoration, preserves bullet/numbered/nested lists and `[Изображение]` / `[Вложение: ...]` markers, cleanly converts HTML → Markdown (fenced code languages, no `Plaintext` header leaks, GFM tables, quotes, links), fixes `SaveFileDialog` encoding/z-order/CLIXML with auto-fallback to `Downloads\Gemini Chats\`, and adds 1-click **«Копировать MD»**.

### Stability, Persistence, Tray & Updater
- **Persistent `geminiUi` / `agUi` settings:** stores UI preferences in `%APPDATA%\AG+G Switcher\config.json` with one-time `localStorage` migration and 150ms debounce.
- **Overlay & tray stability:** excludes `/mini` and internal pages, cascades Trusted Types (`createPolicy` → sanitized `defaultPolicy` check → pure DOM parser), shields `ping/pong` heartbeat from minimized-window throttling, deduplicates `pageInfo`/`render()` while keeping `scrollTop`, reports honest tray status via `gemini.status.json` with reconnect/restart controls, fixes a tray popup `NullReferenceException`, and logs unhandled Node errors.
- **Deterministic dev-build updater & CI release notes:** updates dev builds cleanly to official same-version releases via `isUpdateAvailable`, makes manual tray checks bypass cooldown/cache immediately, unifies version labels (`vX.Y.Z · DD.MM HH:MM` vs `vX.Y.Z`), and extracts single-version release notes from `CHANGELOG.md` without duplicate headers.

---

# AG+G Switcher v2.1.4

## Русский

Единая система расчётных квот для корпоративных аккаунтов Google Workspace / Enterprise в Gemini Desktop, сохранение настроек панели `geminiUi` в `config.json`, исправление апдейтера для дев-билдов и единый формат метки сборки во всех трёх интерфейсах.

### Что добавлено и исправлено
- **Единый расчёт корпоративных квот для Gemini Workspace / Enterprise (`quota_estimator.js`, `gemini_module.js`, `gemini_ui.js`, `shared_store.js`):**
  - Убрана статическая заглушка `Google Workspace · корпоративные лимиты не отображаются в /usage` — корпоративные аккаунты переведены на единую архитектуру скользящих окон `5ч` и `7д` и визуальный стандарт `Antigravity` с отдельным хранилищем `%APPDATA%\AG+G Switcher\gemini_workspace_quota.json`.
  - Перехват реальных отправленных запросов на Workspace/Enterprise (`StreamGenerate` / `batchexecute` в `fetch` и `XHR` + страховочный детектор нового `user-query` в DOM с дедупликацией в окне 3с, учётом веса модели `Pro`/`Thinking` vs `Fast` и объёма текста `~chars/4`), со строгим исключением служебных промптов `generateAiBrief` (`СЛУЖЕБНАЯ ЗАДАЧА`) и подгрузки старой истории чата.
  - Автоматический перехват лимитов `HTTP 429` и системных баннеров лимита в DOM с парсингом времени сброса, калибровкой потолка (`оценка` → `по 429` в `recordLimitHit`) и кнопкой ручного сброса статуса.
  - Карточка корпоративного аккаунта в `gemini_ui.js` приведена 1 в 1 к стандарту `ag_ui.js`: одна широкая недельная полоса (`нед · <возврат квоты>` / `нед · расхода нет`), нейтральный чип `за 5ч: N запр.`, `~XX%`, плашка `Лимит 429`, точные бейджи `Workspace` / `Enterprise`, свёрнутая плашка `Workspace · ~XX%` (`Workspace · Лимит 429` при активном лимите) и кастомный popover-тултип (совместимый с Trusted Types / `renderHtmlViaDom`).
  - В `quotaScore` и сортировке корпоративные аккаунты оцениваются строго по `weekly.pct` (`0` при активном `Лимит 429`), участвуют как резерв при автосмене с `PRO` (`0%`) и обходятся стороной при активном `429`.
- **Персистентность настроек `geminiUi` и защита кэша квот при Native Sign-In (`shared_store.js`, `gemini_module.js`, `gemini_ui.js`):**
  - Позиция панели, закрепление замочком, свёрнутость, сортировка, скрытие почты и параметры переноса (`geminiUi`) сохраняются в `%APPDATA%\AG+G Switcher\config.json` (с одноразовой миграцией из `localStorage`, debounce 150 мс и применением координат до снятия `visibility: hidden` без скачка из угла при смене домена и перезагрузках Native Sign-In).
  - При переключении с consumer-аккаунта на Workspace в режиме `nativeSignInActive` сохранённые окна `fiveh` / `weekly` неактивного consumer-аккаунта не затираются пустотой/прочерками (расход окна локально сбрасывается до `100%` только после истечения его `resetAt`).
- **Защита переноса и экспорта чата в Gemini Desktop (`gemini_module.js`, `gemini_ui.js`):**
  - Если во время подготовки переноса или экспорта переключиться на другой чат, чтение чужого чата сразу останавливается; при переносе выполняется попытка вернуться к исходному чату, а при неудаче перенос отменяется с предупреждением без подмены контекста. В индикаторе прогресса добавлена подсказка не переключать чат.
- **Устойчивость переноса контекста при переключении аккаунтов (`gemini_module.js`, `gemini_ui.js`):**
  - Перезагрузка окна Gemini во время смены аккаунта больше не обрывает перенос и не теряет подготовленный контекст: добавлены переподключение и повторы вставки после перезагрузки окна.
  - Сырой JSON в сообщениях об ошибках заменён на понятные русские тексты; при неудачной доставке выгрузка автоматически сохраняется в `Downloads\Gemini Chats\` и копируется в буфер обмена.
- **Флажки в панели Gemini Desktop (`gemini_ui.js`):**
  - Исправлено отображение флажков «Автоотправка» и «Автосмена при лимите» в тёмной и светлой темах.
- **Апдейтер дев-билдов и единая метка версии (`updater.js`, `build\launcher.cs`, `ag_ui.js`, `gemini_ui.js`):**
  - Детерминированная функция `isUpdateAvailable` корректно предлагает обновление дев-билда (собранного без `-Release`) на опубликованный официальный релиз той же версии с `.exe`, не срабатывая повторно на релизном билде или более новой локальной версии.
  - Ручной клик на «Обновления» в системном трее сбрасывает кулдаун, мгновенно выставляет `Проверяю…` и выполняет свежий запрос к GitHub Releases API без кэша.
  - Единый формат метки версии в системном трее, футере Antigravity и футере Gemini: `vX.Y.Z · DD.MM HH:MM` для дев-билда и `vX.Y.Z` для `-Release`.

---

## English

Unified estimated quota engine for Google Workspace / Enterprise accounts in Gemini Desktop, persistent `geminiUi` preferences in `config.json`, deterministic dev-build updater logic, and unified build version labels across all three UIs.

### Highlights
- **Unified Gemini Workspace / Enterprise quota estimator (`quota_estimator.js`, `gemini_module.js`, `gemini_ui.js`, `shared_store.js`):**
  - Replaced the static `Google Workspace` placeholder with rolling `5h` and `7d` windows backed by `%APPDATA%\AG+G Switcher\gemini_workspace_quota.json`, matching the Antigravity corporate card standard.
  - Captures real outgoing prompts on Workspace/Enterprise accounts (`StreamGenerate` / `batchexecute` via `fetch`/`XHR` plus DOM `user-query` fallback with 3s deduplication, model weights, and `~chars/4` token estimates) while strictly excluding internal `generateAiBrief` (`СЛУЖЕБНАЯ ЗАДАЧА`) prompts and chat history scrolling.
  - Tracks `HTTP 429` responses and DOM quota banners with reset-time parsing, automatic ceiling calibration (`recordLimitHit`: `оценка` → `по 429`), and manual limit reset.
  - Renders a full-width weekly bar with neutral `5h` request chip, `Лимит 429` banner, accurate `Workspace` / `Enterprise` badges, `Workspace · ~XX%` (`Workspace · Лимит 429`) collapsed pill, and a Trusted-Types-safe popover tooltip (`renderHtmlViaDom`).
  - Scores corporate accounts by `weekly.pct` (`0` while `429` is active) so live Workspace accounts act as auto-switch fallbacks for exhausted `PRO` (`0%`) accounts while `429`-limited accounts are skipped.
- **Persistent `geminiUi` preferences & Native Sign-In quota cache protection (`shared_store.js`, `gemini_module.js`, `gemini_ui.js`):**
  - Stores Gemini overlay position, lock state, collapsed state, sort mode, masked emails, and handoff preferences under `geminiUi` in `config.json` (with one-time `localStorage` migration, 150ms debounce, and pre-paint positioning before clearing `visibility: hidden` across domain changes and Native Sign-In reloads).
  - Preserves cached `fiveh` / `weekly` windows of inactive consumer accounts when switching to Workspace under `nativeSignInActive`, resetting a window locally only after its `resetAt` expires.
- **Mid-flight chat-switch guard for handoff & export (`gemini_module.js`, `gemini_ui.js`):**
  - Enforced strict `expectedChatId` validation across `generateAiBrief()`, `loadFullChatHistory()`, `extractCurrentChat()`, `doSwitch()`, and `exportChat` / `copyChatMd`: switching to another chat mid-flight immediately aborts foreign DOM reads (`reason: 'chat_changed'`), triggers a single auto-return attempt in `doSwitch()` (cancelling handoff with a warning rather than attaching foreign context on failure), and shows a do-not-switch hint in the progress bar.
- **Context handoff resilience across account switches & checkbox fix (`gemini_module.js`, `gemini_ui.js`):**
  - Window reloads/navigation during `window.geminiNative.switchAccount()` (`-32000`, `Target closed`, `Execution context was destroyed`) no longer abort the switch or discard `preparedHandoff` — the module reconnects and retries context insertion after reload.
  - Replaced raw error JSON with readable messages; on delivery failure, the exported context is saved to `%USERPROFILE%\Downloads\Gemini Chats\` and copied to the clipboard, and the «Автоотправка» / «Автосмена при лимите» checkboxes are properly styled for dark and light themes.
- **Dev-build updater & unified version badge (`updater.js`, `build\launcher.cs`, `ag_ui.js`, `gemini_ui.js`):**
  - Added deterministic `isUpdateAvailable` comparison so dev builds (built without `-Release`) upgrade cleanly to an official same-version GitHub Release `.exe`, while manual tray update checks immediately reset cooldowns, display `Проверяю…`, and bypass caches.
  - Unified version formatting across the Windows 11 tray, Antigravity footer, and Gemini footer: `vX.Y.Z · DD.MM HH:MM` for dev builds and `vX.Y.Z` for `-Release` builds.

---

# AG+G Switcher v2.1.3

## Русский

Крупное исправление модуля Gemini Desktop: полная поддержка Native Sign-In (`window.geminiNative`) и Enterprise/Workspace, надёжный перенос чатов с защитой от пустого чата и 0% лимита, переработанный экспорт Markdown, исключение `/mini` и честный статус в системном трее.

### Что исправлено
- **Поддержка Native Sign-In и Workspace/Enterprise (`gemini_module.js`, `gemini_ui.js`):**
  - Поддержан нативный режим авторизации `window.geminiNative` в Gemini Desktop `app-1.29.2`: кнопка «Войти» запускает официальный нативный OAuth (или переключает на уже сохранённый профиль) с мгновенной обратной связью в панели, переключение профилей идёт через `switchAccount(nativeId)`, добавлена подписка `onAccountsChanged`.
  - Устранены ложные сбросы сессии: пустой ответ `listAccounts()` во время `rf()`/обмена кук больше не сбрасывает профили, отключена ложная коллизия `slot0Owner` при `nativeSignInActive`, а `selectGeminiTargets()` отфильтровывает скрытые окна `MergeSession`/`CheckCookie`/`SetSID`/`SetOSID` с автопереподключением CDP после `loading.html`.
  - Для классического multi-login сохранена жёсткая уникальность слотов `ListAccounts` (`liveSlotOwner`), поддержка `?authuser=N`, `/a/<domain>/` и резервный переход на живой Workspace/Enterprise в `maybeAutoSwitch()`.
- **Перенос чата и работа при 0% лимите (`gemini_module.js`, `gemini_ui.js`):**
  - Пустые чаты (`isEmptyChat` / `userMsgCount === 0`) полностью пропускают `AI-выжимку` и `CTX-1` и сразу переключают аккаунт без вставки служебного промпта.
  - В `generateAiBrief()` добавлен языконезависимый детектор завершения ответа (`.response-footer.complete`, видимые `message-actions`, структурная проверка иконки `stop` и стабильность текста) с привязкой к DOM-узлу нового ответа — устранено зависание на 76%.
  - Настраиваемый `timeoutMs` в `Cdp.send()` / `evaluate()` (90с для `extractCurrentChat`), превентивный откат на локальный `CTX-1` при `<=1%` квоты, баннере лимита или `disabled`-отправке, быстрый обрыв на ошибках (2–3с) и `pierce: true` при прикреплении файла с текстовым fallback.
- **Переработанный экспорт чата в Markdown (`gemini_module.js`, `gemini_ui.js`):**
  - `findChatScroller()` и `loadFullChatHistory()` точно находят скроллер истории чата (не боковую панель), адаптивно догружают весь длинный чат до первого сообщения со стабильными ключами `turnId` и возвращают исходную позицию скролла.
  - Сохраняются маркированные, нумерованные и вложенные списки пользователя (`ul.query-bullet-list`, `ol.query-numbered-list`, `data-indent`) и короткие строки `aria-hidden="true"`, а ходы со скриншотами и файлами получают маркеры `[Изображение]` / `[Вложение: имя_файла]` без пропусков.
  - Новый рекурсивный конвертер HTML → Markdown аккуратно извлекает язык кода в ```` ```lang ````, исключает шапку `Plaintext` и кнопки копирования, сохраняет заголовки, выделения, инлайн-код, списки, цитаты, ссылки и GFM-таблицы.
  - Исправлена кодировка и привязка `SaveFileDialog` поверх `Gemini.exe` с подавлением CLIXML и авто-fallback в `%USERPROFILE%\Downloads\Gemini Chats\`, добавлена кнопка быстрого копирования `Копировать MD` и учёт `handoffMode === 'pick'`.
- **Стабильность оверлея Gemini и трея (`gemini_module.js`, `gemini_ui.js`, `agg_switcher.js`, `build\launcher.cs`):**
  - Введён единый предикат хостов/URL (`gemini.google.com`, `business.gemini.google`, `*.gemini.google`), исключены `/mini`, `app://bundle/*`, `devtools://` и `about:blank`; перед сменой таргета уничтожается старый оверлей (таймаут 800мс).
  - Каскадный фоллбэк Trusted Types (`createPolicy` → `defaultPolicy` с проверкой сохранности DOM/SVG → чистый DOM-парсер без `innerHTML`), защита от троттлинга `ping/pong` heartbeat в свёрнутых окнах и дедупликация `pageInfo`/`render()` с сохранением `scrollTop`.
  - Честный статус в трее через `gemini.status.json` (`ok | nocdp | no_target | inject_failed | stopped`) с кнопкой переподключения/перезапуска Gemini, фикс `NullReferenceException` в popup трея и логирование `unhandledRejection`/`uncaughtException` в `agg_switcher.js`.

---

## English

Major Gemini Desktop module fix: full Native Sign-In (`window.geminiNative`) and Enterprise/Workspace support, reliable chat handoff with empty-chat skip and 0% quota fallback, rebuilt Markdown export, `/mini` exclusion, and honest system tray status.

### Highlights
- **Native Sign-In & Workspace/Enterprise support (`gemini_module.js`, `gemini_ui.js`):** supports `window.geminiNative` in Gemini Desktop `app-1.29.2` so the Sign-in button launches native OAuth (or switches to an existing profile) with immediate UI feedback, switches profiles via `switchAccount(nativeId)`, subscribes to `onAccountsChanged`, ignores transient empty `listAccounts()` responses during `rf()`/cookie exchange, disables false `slot0Owner` collisions, and filters hidden `MergeSession`/`CheckCookie`/`SetSID`/`SetOSID` windows with automatic CDP reconnection after `loading.html`. Classic multi-login keeps strict `ListAccounts` slot uniqueness (`liveSlotOwner`), `?authuser=N`, `/a/<domain>/`, and Workspace fallback in `maybeAutoSwitch()`.
- **Reliable handoff & 0% quota handling (`gemini_module.js`, `gemini_ui.js`):** skips `AI brief` and `CTX-1` completely on empty chats (`isEmptyChat` / `userMsgCount === 0`); replaces language-dependent polling in `generateAiBrief()` with structural completion detection (`.response-footer.complete`, visible `message-actions`, `stop` icon check, text stability, and new-node identity) to eliminate the 76% hang; adds configurable CDP timeouts (90s for `extractCurrentChat`), instant local `CTX-1` fallback at `<=1%` quota or limit banners, fast 2–3s error aborts, and `pierce: true` file attachment with inline fallback.
- **Rebuilt Markdown chat export (`gemini_module.js`, `gemini_ui.js`):** targets the real chat-history scroller and adaptively loads full history down to the first message with `turnId` keys and scroll restoration; preserves user bullet/numbered/nested lists (`data-indent`) and short `aria-hidden="true"` lines; emits `[Изображение]` / `[Вложение: ...]` markers so attachment-only turns are never dropped; converts HTML → Markdown cleanly without `Plaintext` header leaks while preserving headings, bold/italic, inline code, lists, quotes, links, and GFM tables; fixes `SaveFileDialog` encoding/z-order/CLIXML with auto-fallback to `Downloads\Gemini Chats\` and adds 1-click Markdown copy (`Копировать MD`).
- **Gemini overlay & tray stability (`gemini_module.js`, `gemini_ui.js`, `agg_switcher.js`, `build\launcher.cs`):** excludes `/mini` and internal pages, supports `business.gemini.google`, cascades Trusted Types (`createPolicy` → sanitized-output check on `defaultPolicy` → pure DOM parser), shields `ping/pong` heartbeat from minimized-window throttling, deduplicates `pageInfo`/`render()` while preserving scroll positions, reports honest tray status via `gemini.status.json` with a reconnect/restart action, fixes a `NullReferenceException` in the tray popup, and logs `unhandledRejection`/`uncaughtException` in `agg_switcher.js`.

---

# AG+G Switcher v2.1.2

## Русский

Плавное переключение аккаунтов без мигания окна, сохранение настроек панели в `config.json`, честная визуализация недельных квот для корпоративных тарифов и полная вычистка русского интерфейса.

### Что улучшено и исправлено
- **Чистый перезапуск `language_server` при смене аккаунта (`ag_module.js`):** добавлена функция `restartHubLanguageServer()` — при переключении аккаунта перезапускается локальный `language_server` Hub, Electron сам переводит окно на новый порт без лишнего `Page.reload` и мигания интерфейса, а панель аккуратно переподключается.
- **Сохранение настроек панели в `config.json` (`shared_store.js`, `ag_module.js`, `ag_ui.js`):** позиция, состояние замочка, свёрнутость, режим сортировки, скрытие адресов и активная вкладка моделей (`agUi`) сохраняются в `%APPDATA%\AG+G Switcher\config.json` и больше не сбрасываются при смене локального порта Hub.
- **Защита ручного выбора `manualLowQuotaGuardFor` (`ag_module.js`):** если пользователь вручную переключился на аккаунт с уже низким официальным остатком (например `0.5%` недели), автопереключение не откатывает его обратно через 2 минуты до восстановления квоты или реального `429`.
- **Перехватчики квот v3 (`ag_ui.js`):** отфильтрованы служебные RPC `LanguageServerService` и не-квотные UI-тексты (`paygo-disabled`, меню выбора моделей), исключены диалоги, меню и блоки кода из DOM-скана, убрано клонирование бинарных protobuf/gRPC-ответов `200 OK`.
- **Визуальное и логическое разделение `Team` vs `AI Pro` (`ag_ui.js`, `ag_module.js`):**
  - Для корпоративных тарифов (`Team Premium`, `Team Standard`, `Enterprise`, `Workspace PAYG`) вместо двух одинаковых баров `5ч` и `нед` отображается **одна главная широкая полоса недельной квоты** (`нед · 6д 22ч` — `~XX%`), а расход за последние 5 часов показан спокойным нейтральным чипом (`за 5ч: N шагов`) и никогда не красится в красный.
  - В свёрнутой плашке (`pill`) корпоративных аккаунтов выводится только главный недельный остаток (`Team Premium · ~96%`).
  - В popover-тултипе расчётной квоты добавлена полная разбивка за 7 дней и 5 часов, капсульный бейдж калибровки (`оценка` / `автокалибровка` / `по 429`) и сноска про недельный основной лимит и отдельное отслеживание `429`.
  - Скоринг кандидатов (`quotaScore` в `ag_module.js`) и сортировка в UI (`sortWeight` / `sortReset` в `ag_ui.js`) для корпоративных аккаунтов теперь опираются на недельный остаток `weekly.pct`, а не на `min(fiveh.pct, weekly.pct)`.
- **Полная вычистка русского UI и типографики (`ag_ui.js`, `gemini_ui.js`, `launcher.cs`, `ag_module.js`):** исправлена слипшаяся точка в таймерах (`5ч · 4ч 45м`, `нед · 6д 23ч`), улучшен баланс заголовка карточки (адреса средней длины реже обрезаются), переименованы подписи в тултипе (`Возврат квоты`, `Токены`, `Лимит 429`), приведены к единому живому русскому языку все тексты панелей Antigravity, Gemini Desktop и системного трея Windows 11.

---

## English

Flicker-free account switching via clean `language_server` restart, persistent UI prefs in `config.json`, honest weekly quota display for Workspace/Team plans, and a full Russian UI & typography cleanup.

### Highlights
- **Clean Hub `language_server` restart on account switch (`ag_module.js`):** `restartHubLanguageServer()` restarts the local Hub language server so Electron transitions to the new port natively without unnecessary `Page.reload` flicker, while the panel reattaches cleanly.
- **Persistent panel prefs in `config.json` (`shared_store.js`, `ag_module.js`, `ag_ui.js`):** panel position, lock state, collapsed state, sort mode, masked emails, and active model tab (`agUi`) are stored in `%APPDATA%\AG+G Switcher\config.json` so they survive dynamic Hub port changes.
- **Manual low-quota switch guard (`manualLowQuotaGuardFor` in `ag_module.js`):** manually switching to an account that already has low official quota no longer triggers an automatic bounce-back after the 2-minute cooldown unless quota recovers or an actual `429` occurs.
- **Quota interceptors v3 (`ag_ui.js`):** ignores config/settings `LanguageServerService` RPCs and non-quota UI hints (`paygo-disabled`, model pickers), excludes menus/dialogs/code blocks from DOM scanning, and avoids cloning binary `200 OK` protobuf/gRPC streams.
- **Clear `Team` vs `AI Pro` quota separation (`ag_ui.js`, `ag_module.js`):**
  - Corporate plans (`Team Premium`, `Team Standard`, `Enterprise`, `Workspace PAYG`) now show a single full-width weekly quota bar (`~XX%`) with a neutral 5h activity chip (`за 5ч: N шагов`) instead of two identical bars, and a weekly-only collapsed pill (`Team Premium · ~96%`).
  - Popover tooltip shows both 7-day and 5-hour breakdowns, capsule calibration badge, and a footnote clarifying that the primary limit is weekly while `429` burst limits are tracked separately.
  - Candidate scoring (`quotaScore`) and UI sorting for corporate plans rely on `weekly.pct` instead of `min(fiveh.pct, weekly.pct)`.
- **Full Russian UI & typography polish (`ag_ui.js`, `gemini_ui.js`, `launcher.cs`, `ag_module.js`):** fixed collapsed spacing around timer dots (`5ч · 4ч 45м`), balanced card header padding so medium-length emails truncate less often, and unified labels across Antigravity, Gemini Desktop, and the Windows 11 system tray.

---

# AG+G Switcher v2.1.1

## Русский

Хотфикс фонового опроса квот `5ч / нед` для потребительских аккаунтов (`AI Pro` / `AI Ultra`) через прямой Google API.

### Что исправлено
- **Точный `User-Agent` Antigravity Hub (`ag_module.js`):** `AG_USER_AGENT` обновлён до `antigravity/hub/2.42.0 (windows/amd64)` — фоновый опрос теперь получает раздельные бакеты `gemini-5h` и `gemini-weekly` (а также полный список моделей Gemini 4) напрямую из `v1internal:retrieveUserQuotaSummary` 1 в 1 с локальным Language Server.
- **Защита fallback-маппинга и кэша (`ag_module.js`):** добавлена функция `applyModelQuotaFallback()` и исправлено слияние с `ag_cache.json` в `tryOnlineQuotas` — единый минимум модели с таймером `>5ч` или совпадающим `weekly.reset` больше не попадает в слот `5ч` и не смешивается со старыми значениями кэша.
- **Корректная обработка `0%` (`ag_module.js`):** в `parseModelsQuota` и `lsUserStatus` обрабатывается ситуация, когда Google API при исчерпанном лимите опускает `remainingFraction` и отдаёт только `resetTime`.

---

## English

Hotfix for background `5h / weekly` quota polling on consumer accounts (`AI Pro` / `AI Ultra`) via the direct Google API.

### Fixes
- **Accurate Antigravity Hub `User-Agent` (`ag_module.js`):** updated `AG_USER_AGENT` to `antigravity/hub/2.42.0 (windows/amd64)` so background polling now receives split `gemini-5h` and `gemini-weekly` buckets (and the full Gemini 4 model list) directly from `v1internal:retrieveUserQuotaSummary`, matching the local Language Server.
- **Safe fallback mapping & cache merge (`ag_module.js`):** added `applyModelQuotaFallback()` and fixed `ag_cache.json` merging in `tryOnlineQuotas` so a single model-level minimum with reset `>5h` or matching `weekly.reset` never overwrites the `5h` slot or mixes with stale cached values.
- **Proper `0%` exhaustion handling (`ag_module.js`):** `parseModelsQuota` and `lsUserStatus` now treat omitted `remainingFraction` with a present `resetTime` as `0%`.

---

# AG+G Switcher v2.1.0

## Русский

Полноценная поддержка корпоративных аккаунтов Google Workspace / Gemini for business (`Team Premium`, `Team Standard`, `Workspace PAYG`, `Enterprise`) в модуле Antigravity.

### Что добавлено и исправлено
- **Определение плана и метаданных (`ag_module.js`):**
  - Из локального `GetUserStatus` (`userTier`, `cascadeModelConfigData`) и фонового `loadCodeAssist` (`paidTier`, `isWorkspaceUser`, `gcpManaged`, `cloudaicompanionProject`) определяются `accountKind`, `planName`, `projectId` (кэшируется на 6ч) и доступность 3P-моделей (`thirdPartyAllowed`).
  - Обновлён `User-Agent` до `antigravity/2.42.0`, передаётся `{ project }` в прямых запросах, расширен список моделей в `parseModelsQuota` (линейка Gemini 4: Neon / Carbon / Helium / Hydrogen) с исключением внутренних `tab_*` моделей.
  - В `saveAddedAccount` / `saveLiveToken` / `switchAccount` защищены `auth_method` и доп. метаданные Windows Credential Manager без утечки полей между аккаунтами.
- **Расчётная полоска остатка квоты `~XX%` и самокалибровка (`quota_estimator.js` + `ag_module.js` + `ag_ui.js`):**
  - Для корпоративных тарифов без официальных бакетов `5ч/нед` (как `Gemini Teams Premium`) добавлен инкрементальный парсер локальных `transcript.jsonl` (чтение по byte offset, 15-минутные бакеты в `ag_usage_ledger.json`, первичный backfill по `panel.log`, дедупликация по `step_index`).
  - Рассчитываются взвешенные мега-юниты (`input + cache*0.1 + output*4` с весами моделей Neon/Carbon/Helium/Hydrogen) и скользящие окна `5ч` и `нед` (`~XX%`) с двухуровневой автокалибровкой по официальным дельтам `AI Pro`/`AI Ultra` и по реальным событиям `429`.
  - Перехватчик `fetch` / `WebSocket` / DOM расширен на ошибки лимита всех основных моделей (`429`, `RESOURCE_EXHAUSTED`, `QUOTA_EXHAUSTED`, `quotaResetTimeStamp`, `Out of prepaid AI credits`, `Spending limit reached`, `exhausted your capacity`) с защитой `switchedRecently()` (180с) и исключением блоков кода в чате.
- **Автопереключение и UI (`ag_module.js` + `ag_ui.js`):**
  - Живые корпоративные аккаунты участвуют в автопереключении: триггер ухода с Team — только реальный `429` (`exhaustedUntil`) или официальный API (оценка не дёргает аккаунт преждевременно), а выбор лучшего кандидата и сортировка используют расчётный остаток `min(5ч, нед)` с соблюдением `promptBusy`.
  - **Обновлённый UI оверлея (`ag_ui.js`):** отдельные карточки аккаунтов с вертикальной акцентной полоской и подсветкой активного аккаунта, капсульные бейджи тарифов (`Team Premium`/`Enterprise` с короной, `Team Std`/`PAYG`, `AI Pro`/`AI Ultra`, `AI Plus`/`Starter`), гладкие градиентные прогресс-бары `5ч` и `нед` (`~XX%`) без штриховки, кастомный стилизованный popover-тултип с сеткой `2×2` (шаги, токены, статус 429, выход старых трат, калибровка) вместо системного `title`, строка `Лимит + Сбросить` при 429, свёрнутая плашка `Team Premium · ~XX% / ~YY%` и понятная подсказка во вкладке `Claude` для Team без PAYG.
- **Точный выбор окна Antigravity Hub (`ag_module.js`):** `findPage()` выбирает окно по живым `%USERPROFILE%\.gemini\antigravity\daemon\hub_*.json`, заголовку `Antigravity` и путям `/c/` / `/onboarding` с fallback-пробой LS — свитчер больше не перехватывается чужими `localhost`-вкладками во встроенном браузере, а `attach()` корректно переподключается и переинжектит свежий UI.
- **Совместимость с `gemini_module.js`:** корпоративные домены, где недоступна потребительская страница `/u/N/usage`, не получают ложный статус `sessionExpired`.

---

## English

Full support for Google Workspace / Gemini for business accounts (`Team Premium`, `Team Standard`, `Workspace PAYG`, `Enterprise`) in the Antigravity module.

### Highlights
- **Plan & metadata detection (`ag_module.js`):** detects `accountKind`, `planName`, cached `projectId`, and `thirdPartyAllowed` from local `GetUserStatus` and background `loadCodeAssist`, updates `User-Agent` to `antigravity/2.42.0`, passes `{ project }`, updates Gemini 4 model parsing while ignoring `tab_*` autocomplete models, and preserves `auth_method` / extra Credential Manager metadata across switches.
- **Estimated `~XX%` quota bars & self-calibration (`quota_estimator.js` + `ag_module.js` + `ag_ui.js`):** incrementally tails local `transcript.jsonl` by byte offset into 15-minute buckets (`ag_usage_ledger.json`, initial `panel.log` backfill, `step_index` dedup), computes model-weighted mega-units for rolling 5h/7d windows with two-level auto-calibration (from `AI Pro`/`AI Ultra` deltas and real `429` hits), and intercepts main-model limit errors with `switchedRecently()` protection.
- **Auto-switch & refreshed overlay UI (`ag_module.js` + `ag_ui.js`):** corporate accounts only switch away on real `429` or official API limits (never prematurely on estimates), while candidate ranking and UI sorting use `min(estFiveh, estWeekly)`; overlay features account cards with left accent highlight for the active account, pill plan badges (`Team Premium`/`Enterprise` with crown icon, `Team Std`/`PAYG`, `AI Pro`/`AI Ultra`), smooth gradient `5ч`/`нед` progress bars (`~XX%`) without hatch stripes, a custom styled popover tooltip (`2×2` grid of steps, tokens, 429 status, rollover timer, and calibration) replacing native `title`, `Team Premium · ~XX% / ~YY%` collapsed pill, and a clear Claude PAYG notice.
- **Accurate Antigravity Hub target selection (`ag_module.js`):** `findPage()` prioritizes live `daemon/hub_*.json` ports, `Antigravity` titles, and `/c/` / `/onboarding` paths with an LS probe fallback so local pages open in the built-in browser never hijack injection; `attach()` cleanly reattaches and re-injects fresh UI.
- **`gemini_module.js` compatibility:** prevents false `sessionExpired` flags for Workspace domains where consumer `/u/N/usage` is unavailable.

---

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
