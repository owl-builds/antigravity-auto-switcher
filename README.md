# Antigravity Auto Switcher (Fork)

<p>
  <img src="https://img.shields.io/github/v/release/owl-builds/antigravity-auto-switcher?color=8b5cf6&label=%D0%92%D0%B5%D1%80%D1%81%D0%B8%D1%8F&style=flat-square" alt="Release">
  <img src="https://img.shields.io/badge/Windows-10%20%7C%2011%20x64-slate?style=flat-square" alt="Platform">
  <img src="https://img.shields.io/badge/License-MIT-22c55e?style=flat-square" alt="License">
</p>

Форк оригинального проекта [xRAYNERx/antigravity-auto-switcher](https://github.com/xRAYNERx/antigravity-auto-switcher).

Компактная панель-оверлей поверх окна Antigravity: показывает остатки лимитов **Gemini** и **Claude/GPT**, позволяет добавлять аккаунты через браузер без выхода из АГ, перетаскивать/закреплять окно и автоматически переключает аккаунт при 10% без обрыва активного ответа.

---

## Скачать

* **[Releases → `Antigravity Switcher.zip`](https://github.com/owl-builds/antigravity-auto-switcher/releases/latest)** — портативная сборка (Windows 10/11 x64). Распаковать в любую папку и запустить `Antigravity Switcher.exe`.

---

## Что изменено в форке

* **Лимиты Gemini и Claude/GPT:** исправлен парсинг квот, добавлен переключатель `Gemini / Claude` в шапке.
* **Отложенное автопереключение (10% / 1%):** если лимит падает до ≤ 10% (5ч) или ≤ 1% (неделя) во время генерации ответа, смена ждёт завершения промпта и не обрывает чат (есть кнопки «Переключить сейчас» и «Отмена»).
* **Перетаскивание и замок:** панель и свёрнутую плашку можно двигать мышкой, фиксировать кнопкой с замочком и сбрасывать в угол двойным кликом по «Аккаунты».
* **Вход через браузер:** по кнопке **«+»** можно добавить новый Google-аккаунт через браузер, не выходя из текущего аккаунта в Antigravity.
* **Управление внизу окна:** кнопка **«Отключить программу»** и ссылка на оригинальный репозиторий.

Подробный список технических правок — в [PATCHNOTES_TECH.md](PATCHNOTES_TECH.md).

---

## Добавление аккаунта

* Нажать **«+»** → **«Войти через браузер»** (добавит новый аккаунт без выхода из текущего в АГ) или **«Сохранить текущий из АГ»**.

---

## Сборка из исходников

Нужны Node.js и .NET Framework (`csc.exe`):

```powershell
powershell -ExecutionPolicy Bypass -File build\build.ps1
```

---

## Лицензия

[MIT](LICENSE). Внутри распространяется Node.js ([THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)).
Проект не связан с Google. «Antigravity» и «Gemini» — товарные знаки Google LLC.
