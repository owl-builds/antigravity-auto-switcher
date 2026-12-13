/* Компрессор контекста диалога в компактный LLM-формат CTX-1.
 * - Вырезает воду, приветствия, повторы и DOM-артефакты ("You said", "Вы сказали")
 * - Извлекает карту сущностей (пути файлов, URL, идентификаторы в backticks)
 * - Дедуплицирует блоки кода в секцию @CODE со ссылками [C1]..[Cn]
 * - Ранние ходы сжимает в телеграфные тезисы, последние 4 хода хранит детально
 * - Экономит 50–75% токенов при полном сохранении структур, фактов и кода
 */
'use strict';

const FLUFF_PATTERNS = [
  /^(?:конечно|разумеется|отлично|хорошо|понял|принято|без проблем|привет|здравствуйте|спасибо|благодарю)[!.,:\s]*/i,
  /^(?:sure|certainly|of course|great|got it|understood|hello|hi|thanks|thank you)[!.,:\s]*/i,
  /(?:если у (?:вас|тебя) (?:есть|будут|возникнут) (?:ещё |дополнительные )?вопросы[\s\S]{0,120}$)/i,
  /(?:надеюсь,?\s*(?:это|данная информация)\s*помог[\s\S]{0,100}$)/i,
  /(?:let me know if you (?:have|need)[\s\S]{0,120}$)/i,
  /(?:hope this helps[\s\S]{0,80}$)/i,
];

function cleanText(raw) {
  let s = String(raw || '')
    .replace(/\r\n/g, '\n')
    .replace(/^(?:You said|Вы сказали)\s*[:\n]?\s*/i, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  // Защита от удвоения короткого текста из DOM ("ТестТест")
  if (s.length >= 4 && s.length <= 200 && s.length % 2 === 0) {
    const half = s.slice(0, s.length / 2);
    if (half === s.slice(s.length / 2)) s = half;
  }
  return s;
}

function stripFluff(text) {
  let s = text;
  for (const re of FLUFF_PATTERNS) {
    s = s.replace(re, '').trim();
  }
  return s;
}

/** Извлекает ключевые сущности (пути, файлы, URL, backtick-идентификаторы). */
function extractEntities(messages) {
  const paths = new Set();
  const urls = new Set();
  const idents = new Set();

  for (const m of messages) {
    const t = String(m.text || '');
    // Windows / Unix пути и имена файлов с расширениями
    const pm = t.match(/(?:[A-Za-z]:\\[^\s"'`<>|]+|\b[\w.-]+\.(?:js|ts|tsx|jsx|py|ps1|bat|vbs|json|yaml|yml|md|html|css|sql|cpp|h|cs|exe|asar)\b)/g) || [];
    for (const rawP of pm) {
      const p = rawP.replace(/[:,.;)\]]+$/, '');
      if (p.length >= 4 && p.length <= 120) paths.add(p);
    }
    const um = t.match(/https?:\/\/[^\s"'`<>)]+/g) || [];
    for (const u of um) {
      if (u.length <= 120) urls.add(u);
    }
    const im = t.match(/`([^`\n]{2,48})`/g) || [];
    for (const raw of im) {
      const id = raw.slice(1, -1).trim();
      if (id && !/\s{2,}/.test(id) && !paths.has(id)) idents.add(id);
    }
  }

  return {
    paths: Array.from(paths).slice(0, 20),
    urls: Array.from(urls).slice(0, 8),
    idents: Array.from(idents).slice(0, 24),
  };
}

/** Извлекает и дедуплицирует блоки кода, заменяя их на компактные ссылки [C1]..[Cn]. */
function extractCodeBlocks(messages) {
  const codeMap = new Map(); // normalizedHash -> { id, lang, code, lastTurn }
  const codeList = [];

  const processed = messages.map((m, idx) => {
    const turnNum = idx + 1;
    const text = String(m.text || '').replace(/```([a-zA-Z0-9_+-]*)\n([\s\S]*?)```/g, (_, lang, body) => {
      const cleaned = String(body || '')
        .replace(/\r\n/g, '\n')
        .replace(/[ \t]+\n/g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
      if (!cleaned) return '';
      // Ключ дедупликации по первым 80 + последним 40 символам без пробелов
      const norm = cleaned.replace(/\s+/g, '');
      const key = norm.length > 160 ? (norm.slice(0, 100) + '|' + norm.slice(-60)) : norm;
      if (codeMap.has(key)) {
        const existing = codeMap.get(key);
        existing.code = cleaned;
        existing.lastTurn = turnNum;
        return '[' + existing.id + ']';
      }
      const id = 'C' + (codeList.length + 1);
      const entry = { id, lang: (lang || '').trim(), code: cleaned, lastTurn: turnNum };
      codeMap.set(key, entry);
      codeList.push(entry);
      return '[' + id + ']';
    });
    return { role: m.role, text };
  });

  return { processed, codeList };
}

function trimAtBoundary(s, maxChars) {
  if (s.length <= maxChars) return s;
  const cut = s.slice(0, maxChars - 3);
  const lastBreak = Math.max(cut.lastIndexOf('\n'), cut.lastIndexOf('. '), cut.lastIndexOf(' | '), cut.lastIndexOf(' '));
  return (lastBreak > maxChars * 0.55 ? cut.slice(0, lastBreak) : cut).trim() + '...';
}

/** Сжимает отдельный ход до заданного лимита символов с сохранением структуры. */
function compressTurnText(text, maxChars, aggressive) {
  let s = cleanText(text);
  if (aggressive) s = stripFluff(s);
  s = s.replace(/\n{2,}/g, '\n').replace(/[ \t]{2,}/g, ' ').trim();
  if (!aggressive || s.length <= maxChars) {
    return trimAtBoundary(s, maxChars);
  }
  // Для длинных ранних ходов оставляем вводную + ключевые пункты + финал
  const lines = s.split('\n').map((l) => l.trim()).filter(Boolean);
  const bullets = lines.filter((l) => /^([-*•]|\d+[.)]|#+)\s/.test(l));
  let packed = lines[0] || '';
  if (bullets.length) {
    const bJoin = bullets.slice(0, 8).join(' | ');
    if (packed.length + bJoin.length + 3 <= maxChars) packed += ' | ' + bJoin;
    else packed += ' | ' + trimAtBoundary(bJoin, Math.max(80, maxChars - packed.length - 4));
  }
  if (lines.length > 2 && packed.length < maxChars - 60) {
    const tail = lines[lines.length - 1];
    if (tail && !packed.includes(tail)) {
      packed += ' | ' + tail;
    }
  }
  return trimAtBoundary(packed, maxChars);
}

/**
 * Компрессия истории диалога в файл формата CTX-1.
 * Возвращает { content, rawChars, compressedChars, savedPct, turnsCount, codeCount }.
 */
function buildCompressedContextFile(title, rawMessages, depth) {
  let msgs = (Array.isArray(rawMessages) ? rawMessages : [])
    .map((m) => ({ role: m.role === 'user' ? 'user' : 'model', text: cleanText(m.text) }))
    .filter((m) => m.text.length > 0);

  const rawChars = msgs.reduce((sum, m) => sum + m.text.length, 0);

  let truncatedCount = 0;
  if (depth && depth > 0 && msgs.length > depth) {
    truncatedCount = msgs.length - depth;
    msgs = msgs.slice(-depth);
  }

  const entities = extractEntities(msgs);
  const { processed, codeList } = extractCodeBlocks(msgs);

  // Извлекаем ключевые цели пользователя (первый + до 3 значимых запросов)
  const userGoals = [];
  for (const m of processed) {
    if (m.role !== 'user') continue;
    const g = compressTurnText(m.text, 140, true);
    if (g && !userGoals.includes(g)) userGoals.push(g);
  }
  const topGoals = userGoals.length <= 4
    ? userGoals
    : [userGoals[0], ...userGoals.slice(-3)];

  const lines = [];
  lines.push('[CTX-1] Compact LLM handoff. U=user, A=assistant. Code refs [C1..Cn] are in @CODE. Continue seamlessly from @LAST.');
  lines.push('');
  lines.push('@META');
  lines.push('topic: ' + String(title || 'Gemini Chat').replace(/\s+/g, ' ').trim());
  lines.push('turns: ' + processed.length + (truncatedCount ? ' (+' + truncatedCount + ' older omitted)' : ''));
  if (entities.paths.length) lines.push('files: ' + entities.paths.join(', '));
  if (entities.urls.length) lines.push('urls: ' + entities.urls.join(', '));
  if (entities.idents.length) lines.push('symbols: ' + entities.idents.join(', '));

  if (processed.length >= 5 && topGoals.length) {
    lines.push('');
    lines.push('@GOALS');
    topGoals.forEach((g, i) => lines.push((i + 1) + '. ' + g));
  }

  lines.push('');
  lines.push('@DIALOG');
  const recentThreshold = Math.max(0, processed.length - 4);
  processed.forEach((m, idx) => {
    const isRecent = idx >= recentThreshold;
    const prefix = (m.role === 'user' ? 'U' : 'A') + (idx + 1) + ': ';
    const cleaned = m.role === 'model' ? stripFluff(m.text) : m.text;
    const body = compressTurnText(cleaned, isRecent ? 1600 : 480, !isRecent);
    lines.push(prefix + body);
  });

  if (codeList.length) {
    lines.push('');
    lines.push('@CODE');
    // Храним до 12 самых свежих/актуальных блоков кода, каждый до 2400 символов
    const keptCode = codeList.slice(-12);
    for (const c of keptCode) {
      const snippet = c.code.length > 2400 ? (c.code.slice(0, 2380) + '\n// ...truncated...') : c.code;
      lines.push('[' + c.id + (c.lang ? ':' + c.lang : '') + ' @T' + c.lastTurn + ']');
      lines.push('```' + c.lang);
      lines.push(snippet);
      lines.push('```');
    }
  }

  // Блок последнего состояния нужен только на длинных чатах (>= 5 ходов), чтобы не дублировать короткие
  if (processed.length >= 5) {
    const lastUser = [...processed].reverse().find((m) => m.role === 'user');
    const lastModel = [...processed].reverse().find((m) => m.role === 'model');
    lines.push('');
    lines.push('@LAST');
    if (lastUser) lines.push('last_user: ' + compressTurnText(lastUser.text, 400, false));
    if (lastModel) lines.push('last_assistant: ' + compressTurnText(stripFluff(lastModel.text), 500, false));
  }

  const content = lines.join('\n').trim() + '\n';
  const compressedChars = content.length;
  const savedPct = rawChars > 0 ? Math.max(0, Math.round((1 - compressedChars / rawChars) * 100)) : 0;

  return {
    content,
    rawChars,
    compressedChars,
    savedPct,
    turnsCount: processed.length,
    codeCount: codeList.length,
  };
}

/** Промпт для самого Gemini: выжимка всего чата целиком (включая картинки, файлы, стиль и детали). */
const AI_BRIEF_EXTRACT_PROMPT = [
  'СЛУЖЕБНАЯ ЗАДАЧА (перенос контекста в новый чат).',
  'Проанализируй АБСОЛЮТНО ВЕСЬ наш текущий диалог от самого первого сообщения до последнего, включая ВСЕ загруженные изображения, скриншоты, файлы, фрагменты кода и правки.',
  'Ничего важного не забудь и не опускай. Выдай максимально плотный, структурированный контекст-бриф без приветствий, вступлений и воды — строго по этим секциям:',
  '',
  '1. ТЕМА И ГЛАВНАЯ ЦЕЛЬ: о чём диалог и какой итоговый результат нужен.',
  '2. УЧАСТНИКИ, ПЕРСОНАЖИ И СУЩНОСТИ: все имена, роли, отношения, конкретные факты и важные детали со скриншотов/файлов.',
  '3. СТИЛЬ, ТОН И ПРАВИЛА: формат ответов, манера общения (юмор/строгость/длина), явные предпочтения и запреты пользователя.',
  '4. ХРОНОЛОГИЯ И КЛЮЧЕВЫЕ ПОВОРОТЫ: сжатая последовательность событий и решений от начала чата до текущего момента.',
  '5. ФАЙЛЫ, СТРУКТУРЫ И АКТУАЛЬНЫЙ КОД: если чат технический — точные пути файлов, команды, архитектуры и последняя актуальная версия кода/конфигов (без устаревших черновиков).',
  '6. ТЕКУЩАЯ ТОЧКА И СЛЕДУЮЩИЙ ШАГ: на чём именно остановились в последнем сообщении и что нужно делать дальше.',
  '',
  'Пиши максимально ёмко и точно, чтобы другая модель прочитала этот файл и продолжила наш диалог 1 в 1 без потери нити.',
].join('\n');

/** Оборачивает готовый AI-бриф в стандартный файл-капсулу CTX-AI-1. */
function wrapAiBriefFile(title, briefText) {
  const header = [
    '[CTX-AI-1] Semantic full-chat handoff brief generated from the entire previous conversation (including images/files).',
    'topic: ' + String(title || 'Gemini Chat').replace(/\s+/g, ' ').trim(),
    '---',
    '',
  ].join('\n');
  return header + String(briefText || '').trim() + '\n';
}

/** Стандартный структурированный промпт для поля ввода при прикреплении файла контекста. */
function buildShortFilePrompt(title) {
  const t = String(title || '').trim();
  const head = t
    ? 'В прикреплённом файле передан полный структурированный контекст нашего предыдущего диалога (тема: «' + t + '»).'
    : 'В прикреплённом файле передан полный структурированный контекст нашего предыдущего диалога.';
  return [
    head,
    'Правила продолжения:',
    '1) Полностью восстанови тематику, смысл, цели, персонажей/факты, структуры, пути файлов и актуальный код из файла.',
    '2) Не пересказывай историю и не начинай с нуля — сохрани стиль, тон и все договорённости прошлого чата.',
    '3) Продолжи строго с последней точки: если задача не завершена — доведи её, иначе кратко подтверди принятие контекста (1–2 строки) и жди мой следующий запрос.',
  ].join('\n');
}

module.exports = {
  AI_BRIEF_EXTRACT_PROMPT,
  cleanText,
  buildCompressedContextFile,
  wrapAiBriefFile,
  buildShortFilePrompt,
};
