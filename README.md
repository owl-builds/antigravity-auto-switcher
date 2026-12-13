# AG+G Switcher

<p>
  <a href="https://github.com/owl-builds/antigravity-auto-switcher/releases/latest">
    <img src="https://img.shields.io/github/v/release/owl-builds/antigravity-auto-switcher?color=8b5cf6&label=Release&style=flat-square" alt="Release">
  </a>
  <img src="https://img.shields.io/github/downloads/owl-builds/antigravity-auto-switcher/total?color=0ea5e9&label=Downloads&style=flat-square" alt="Downloads">
  <img src="https://img.shields.io/badge/Windows-10%20%7C%2011%20x64-slate?style=flat-square" alt="Platform">
  <img src="https://img.shields.io/badge/License-MIT-22c55e?style=flat-square" alt="License">
</p>

Единый портативный свитчер аккаунтов для **Antigravity** и **Google Gemini Desktop** в одном файле `AG+G Switcher.exe`.  
Развитие форка [xRAYNERx/antigravity-auto-switcher](https://github.com/xRAYNERx/antigravity-auto-switcher).

![AG+G Switcher — Antigravity, Gemini Desktop и системный трей](docs/agg-showcase.png)

## Скачать

**[Скачать `AG+G Switcher.exe` (последний релиз)](https://github.com/owl-builds/antigravity-auto-switcher/releases/latest)**

* Один исполняемый файл без архивов, распаковки и папок рядом — можно хранить в любом месте и запускать напрямую.
* **Требования:** Windows 10/11 x64. Устанавливать Node.js или Python не нужно — рантайм встроен внутрь.
* При первом запуске Windows SmartScreen может показать предупреждение на неподписанный `.exe`: **Подробнее → Выполнить в любом случае**.

---

## Возможности

* **Реальные 5-часовые и недельные лимиты в обоих приложениях.**
  * В **Antigravity** — полоски квот с переключением `Gemini / Claude & GPT`, таймером восстановления квоты картинок и сортировкой по остатку или времени сброса.
  * В **Gemini Desktop** — реальные квоты из аккаунта Google (`PRO` / `ULTRA` / `FREE`) и таймеры сброса без переходов в настройки.
* **Бесшовное переключение и автосмена без обрыва ответа.**
  * Antigravity меняет аккаунт на лету без перезапуска окна; Gemini Desktop мгновенно переключает слот `/u/N/`.
  * Автопереключение срабатывает при остатке `≤ 10%` (5ч) или `≤ 1%` (неделя) и ждёт завершения текущей генерации, не обрывая ответ.
* **Двусторонняя синхронизация аккаунтов.**
  * Добавление или удаление аккаунта в одном оверлее сразу отражается во втором; если во втором приложении аккаунт ещё не авторизован, рядом появляется кнопка входа в 1 клик.
  * Добавление новых аккаунтов в Antigravity через OAuth в браузере без выхода из активного аккаунта.
* **Перенос чата в Gemini Desktop на другой аккаунт.**
  * **AI-бриф (`Fast`):** перед сменой аккаунта быстрая модель делает полную структурированную выжимку всего чата (с учётом загруженных скриншотов, файлов и кода) и прикрепляет её файлом с промптом продолжения в новом аккаунте. Временный файл удаляется сразу после отправки.
  * При нулевом лимите старого аккаунта автоматически используется локальный фоллбэк (`CTX-1`).
  * **«Скачать чат…»:** ручной экспорт выбранного чата в `.md` в любую папку через стандартный диалог Windows.
* **Системный трей и независимое управление модулями.**
  * Тёмное меню в трее Windows 11 с раздельными тумблерами **`Antigravity` / `Gemini`** (можно выключить один оверлей, оставив второй работать), автозапуском с Windows, перезапуском со сбросом кэша и автообновлением `.exe` на месте.
  * Оба оверлея стартуют свёрнутыми в компактную плашку, свободно перетаскиваются и закрепляются замочком; почты скрываются кнопкой-глазиком.
* **Приватность и чистое удаление без следов.**
  * OAuth-токены шифруются через нативный **Windows DPAPI** (`CurrentUser`); чаты в фоне на диске не сохраняются.
  * Пункт **«Удалить полностью…»** в трее снимает оба оверлея, откатывает 2-байтный CDP-патч Gemini Desktop из `.bak`, удаляет автозапуск из реестра, стирает все сохранённые аккаунты, токены, кэш и удаляет сам `AG+G Switcher.exe`.

---

## Темы оформления

Оверлей автоматически подстраивается под активную тему Antigravity и светлую/тёмную тему Gemini Desktop:

![Antigravity Overlay в четырёх темах](docs/panel-themes.png)

---

## Быстрый старт

1. Скачай `AG+G Switcher.exe` со страницы [Releases](https://github.com/owl-builds/antigravity-auto-switcher/releases/latest) и запусти его.
2. Появится иконка в системном трее (автозапуск с Windows можно переключить там же).
3. Открой Antigravity и/или Gemini Desktop — оверлеи появятся свёрнутыми в плашки.

---

## Сборка из исходников

Требования: Windows 10/11 x64, Node.js 18+ и `.NET Framework 4` (`csc.exe`).

```powershell
powershell -ExecutionPolicy Bypass -File .\build\build.ps1
```

Скрипт соберёт единый `AG+G Switcher.exe` в корне репозитория. Для отладки без сборки: `node src/agg_switcher.js`.

---

## Примечания и лицензия

* Квоты запрашиваются напрямую у Google; при отсутствии сети показываются последние кэшированные значения.
* Конфигурация и зашифрованные токены хранятся в `%APPDATA%\AG+G Switcher\`, временный кэш рантайма — в `%LOCALAPPDATA%\AG+G Switcher\runtime\`.
* Лицензия: [MIT](LICENSE) · Сторонние компоненты: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).  
* Проект не аффилирован с Google. Antigravity и Gemini — товарные знаки Google LLC.
