(function(){
'use strict';
// ---- src/errors.js ----
const COMMAND_WORDS = [
  'set', 'show', 'alert', 'ask', 'askYesNo', 'save', 'delete', 'remove', 'clear',
  'change', 'increase', 'decrease', 'multiply', 'divide', 'if', 'otherwise', 'repeat',
  'while', 'for', 'function', 'run', 'return', 'create', 'add', 'push', 'pop', 'shift',
  'unshift', 'reverse', 'sort', 'use', 'when', 'find', 'get', 'post', 'hide', 'toggle',
  'focus', 'blur', 'click', 'validate', 'prevent', 'reload', 'go', 'replace', 'open',
  'javascript', 'random', 'randomBetween', 'round', 'roundUp', 'roundDown', 'absolute',
  'power', 'squareRoot', 'min', 'max', 'pi', 'now', 'today', 'timeNow', 'currentYear',
  'dateIn', 'timeIn', 'dateTimeIn', 'wait', 'after', 'every', 'stop', 'insert'
];

class SimpliJSError extends Error {
  constructor(message, line = null, column = null, sourceLine = null) {
    const location = line == null ? '' : `Line ${line}${column == null ? '' : `, column ${column}`}`;
    const source = sourceLine == null || !String(sourceLine).trim() ? '' : `\n\n  ${String(sourceLine).trim()}`;
    super(`${location ? `${location}: ` : ''}${message}${source}`);
    this.name = 'SimpliJSError';
    this.line = line;
    this.column = column;
    this.sourceLine = sourceLine;
  }
}

// Backwards-compatible export name for the old EasyJS source tree.
const EasyJSError = SimpliJSError;

function distance(a, b) {
  a = String(a).toLowerCase();
  b = String(b).toLowerCase();
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    let previous = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const current = row[j];
      row[j] = Math.min(
        row[j] + 1,
        row[j - 1] + 1,
        previous + (a[i - 1] === b[j - 1] ? 0 : 1)
      );
      previous = current;
    }
  }
  return row[b.length];
}

function commandSuggestion(text) {
  const first = String(text || '').trim().match(/^([A-Za-z_$][\w$]*)/);
  if (!first) return null;
  const word = first[1];
  if (COMMAND_WORDS.includes(word)) return null;
  const candidates = COMMAND_WORDS
    .map(candidate => ({ candidate, score: distance(word, candidate) }))
    .sort((a, b) => a.score - b.score);
  const best = candidates[0];
  const threshold = Math.min(3, Math.max(1, Math.ceil(Math.min(word.length, best.candidate.length) / 2)));
  return best && best.score <= threshold ? best.candidate : null;
}

function syntaxError(message, lineInfo, suggestion = null) {
  const line = lineInfo?.line ?? null;
  const text = lineInfo?.text ?? null;
  let full = message;
  const suggestionText = suggestion || commandSuggestion(text);
  if (suggestionText) full += `\nDid you mean \'${suggestionText}\'?`;
  full += '\nTip: SimpliJS uses short, plain-English commands. Check the spelling and compare the line with the documentation.';
  return new SimpliJSError(full, line, lineInfo?.column ?? null, text);
}


// ---- src/utils.js ----
function indentOf(line) {
  const match = /^( *)/.exec(line);
  return match ? match[1].length : 0;
}

function isBlank(line) {
  return /^\s*$/.test(line);
}

function stripTrailingWhitespace(lines) {
  while (lines.length && isBlank(lines[lines.length - 1])) lines.pop();
  return lines;
}

function normalizeExpression(value) {
  return value.trim();
}

function escapeTemplateRaw(text) {
  return text.replace(/`/g, '\\`').replace(/\\(?![${])/g, '\\\\');
}

function transformInterpolations(text) {
  let out = '';
  let i = 0;
  while (i < text.length) {
    if (text[i] === '{') {
      let depth = 1;
      let j = i + 1;
      let quote = null;
      while (j < text.length && depth > 0) {
        const c = text[j];
        if (quote) {
          if (c === '\\') j += 2;
          else if (c === quote) { quote = null; j += 1; }
          else j += 1;
          continue;
        }
        if (c === '"' || c === "'" || c === '`') quote = c;
        else if (c === '{') depth += 1;
        else if (c === '}') depth -= 1;
        j += 1;
      }
      if (depth === 0) {
        const expr = text.slice(i + 1, j - 1).trim();
        out += `\${${expr}}`;
        i = j;
        continue;
      }
    }
    out += text[i];
    i += 1;
  }
  return escapeTemplateRaw(out);
}

/**
 * Interpolate `{variable}` placeholders inside JavaScript single- and double-quoted
 * string literals. Values are wrapped in String(...) so numbers, arrays, objects,
 * booleans, null and undefined are converted automatically instead of causing a
 * type-specific code path in SimpliJS.
 *
 * Template literals and comments are intentionally left alone: they already have
 * JavaScript interpolation semantics and may contain nested source code.
 */
function transformQuotedStringInterpolations(code) {
  const source = String(code);
  let output = '';
  let i = 0;

  while (i < source.length) {
    // Preserve line and block comments without interpreting their contents.
    if (source.startsWith('//', i)) {
      const end = source.indexOf('\n', i + 2);
      if (end === -1) return output + source.slice(i);
      output += source.slice(i, end + 1);
      i = end + 1;
      continue;
    }
    if (source.startsWith('/*', i)) {
      const close = source.indexOf('*/', i + 2);
      const end = close === -1 ? source.length : close + 2;
      output += source.slice(i, end);
      i = end;
      continue;
    }

    if (source[i] === '/' && isRegexLiteralStart(source, i)) {
      const end = skipRegexLiteral(source, i);
      output += source.slice(i, end);
      i = end;
      continue;
    }

    const quote = source[i];
    if (quote === '`') {
      const start = i;
      i += 1;
      while (i < source.length) {
        if (source[i] === '\\') { i += 2; continue; }
        if (source[i] === '`') { i += 1; break; }
        i += 1;
      }
      output += source.slice(start, i);
      continue;
    }

    if (quote !== '"' && quote !== "'") {
      output += source[i];
      i += 1;
      continue;
    }

    const start = i;
    i += 1;
    const bodyStart = i;
    while (i < source.length) {
      if (source[i] === '\\') { i += 2; continue; }
      if (source[i] === quote) break;
      i += 1;
    }
    if (i >= source.length) {
      output += source.slice(start);
      break;
    }

    const body = source.slice(bodyStart, i);
    const interpolated = interpolateQuotedBody(body);
    if (interpolated == null) output += source.slice(start, i + 1);
    else output += '`' + interpolated + '`';
    i += 1;
  }

  return output;
}

function isRegexLiteralStart(source, index) {
  let previous = index - 1;
  while (previous >= 0 && /\s/.test(source[previous])) previous -= 1;
  if (previous < 0) return true;
  const character = source[previous];
  if ('([{:;,=!?&|+-*%^~<>'.includes(character)) return true;
  const word = source.slice(0, previous + 1).match(/([A-Za-z_$][\w$]*)$/)?.[1];
  return ['return', 'throw', 'case', 'delete', 'void', 'typeof', 'instanceof', 'in', 'of', 'yield', 'await'].includes(word);
}

function skipRegexLiteral(source, index) {
  let i = index + 1;
  let inCharacterClass = false;
  while (i < source.length) {
    const character = source[i];
    if (character === '\\') { i += 2; continue; }
    if (character === '[') inCharacterClass = true;
    else if (character === ']') inCharacterClass = false;
    else if (character === '/' && !inCharacterClass) {
      i += 1;
      while (i < source.length && /[A-Za-z]/.test(source[i])) i += 1;
      return i;
    }
    if (character === '\n' || character === '\r') return i;
    i += 1;
  }
  return i;
}

function interpolateQuotedBody(body) {
  const variablePattern = /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*$/;
  let result = '';
  let literal = '';
  let changed = false;

  const flushLiteral = () => {
    result += escapeTemplateSegment(literal);
    literal = '';
  };

  for (let i = 0; i < body.length;) {
    if (body[i] === '\\') {
      literal += body[i];
      if (i + 1 < body.length) literal += body[i + 1];
      i += 2;
      continue;
    }

    if (body[i] === '{') {
      const end = body.indexOf('}', i + 1);
      if (end !== -1) {
        const expression = body.slice(i + 1, end).trim();
        if (variablePattern.test(expression)) {
          flushLiteral();
          result += `\${String(${expression})}`;
          changed = true;
          i = end + 1;
          continue;
        }
      }
    }

    literal += body[i];
    i += 1;
  }

  flushLiteral();
  return changed ? result : null;
}

function escapeTemplateSegment(value) {
  let result = '';
  for (let i = 0; i < value.length; i += 1) {
    const char = value[i];
    if (char === '\\' && i + 1 < value.length) {
      const next = value[i + 1];
      // A backslash-escaped `${` in the original string is literal text.
      if (next === '$' && value[i + 2] === '{') {
        result += '\\${';
        i += 2;
      } else {
        result += char + next;
        i += 1;
      }
      continue;
    }
    if (char === '`') result += '\\`';
    else if (char === '$' && value[i + 1] === '{') result += '\\${';
    else result += char;
  }
  return result;
}

function quote(value) {
  return JSON.stringify(value);
}

function splitTopLevelCommas(value) {
  const parts = [];
  let start = 0;
  let depth = 0;
  let quoteChar = null;
  for (let i = 0; i < value.length; i++) {
    const c = value[i];
    if (quoteChar) {
      if (c === '\\') i += 1;
      else if (c === quoteChar) quoteChar = null;
      continue;
    }
    if (c === '"' || c === "'" || c === '`') { quoteChar = c; continue; }
    if ('([{'.includes(c)) depth += 1;
    else if (')]}'.includes(c)) depth -= 1;
    else if (c === ',' && depth === 0) {
      parts.push(value.slice(start, i).trim());
      start = i + 1;
    }
  }
  const last = value.slice(start).trim();
  if (last) parts.push(last);
  return parts;
}

function parseCallArguments(text) {
  return splitTopLevelCommas(text);
}


// ---- src/parser.js ----

const EVENT_MAP = {
  'clicked': 'click',
  'double clicked': 'dblclick',
  'changes': 'change',
  'receives input': 'input',
  'focused': 'focus',
  'is focused': 'focus',
  'loses focus': 'blur',
  'mouse enters': 'mouseenter',
  'mouse leaves': 'mouseleave',
  'page loads': 'load',
  'document ready': 'DOMContentLoaded',
  'window resized': 'resize',
  'key pressed': 'keydown'
};

function parse(source) {
  const rawLines = source.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  let lines = rawLines.map((text, i) => ({
    text,
    line: i + 1,
    indent: indentOf(text),
    blank: isBlank(text)
  }));

  while (lines.length && lines[0].blank) lines.shift();
  stripTrailingWhitespace(lines);

  const { statements } = parseBlock(lines, 0, lines.length ? lines[0].indent : 0);
  return { type: 'Program', body: statements };
}

function parseBlock(lines, start, baseIndent) {
  const statements = [];
  let i = start;

  while (i < lines.length) {
    const item = lines[i];
    if (item.blank) { i += 1; continue; }
    if (item.indent < baseIndent) break;
    if (item.indent > baseIndent) {
      throw syntaxError('Unexpected indentation.', item);
    }

    const content = item.text.slice(item.indent).trim();
    const lineInfo = item;

    if (content === 'otherwise:' || content.startsWith('otherwise if ')) break;

    if (content === 'javascript:') {
      const { node, next } = parseJavascriptBlock(lines, i + 1, baseIndent, lineInfo);
      statements.push(node);
      i = next;
      continue;
    }

    // Allow multiline JavaScript-style array/object literals after `set`.
    const collection = parseMultilineCollectionSet(lines, i, baseIndent);
    if (collection) {
      statements.push(collection.node);
      i = collection.next;
      continue;
    }

    // Try ordinary SimpliJS commands before structured parsing.
    // This lets commands such as `create element "div" called note` work
    // without being mistaken for an object-definition block.
    const easy = parseSimpleStatement(content, lineInfo);
    if (easy) {
      statements.push(easy);
      i += 1;
      continue;
    }

    if (/^(if|repeat|while|for every|function|add function|when|create|after|every)\b/.test(content)) {
      const result = parseStructured(lines, i, baseIndent);
      statements.push(result.node);
      i = result.next;
      continue;
    }

    if (/^get data from\s+/i.test(content)) {
      statements.push(parseFetch(content, lineInfo));
      i += 1;
      continue;
    }

    if (/^post to\s+/i.test(content)) {
      const result = parsePost(lines, i, baseIndent);
      statements.push(result.node);
      i = result.next;
      continue;
    }

    if (/^add html to\s+/i.test(content)) {
      const result = parseHtmlTemplate(lines, i, baseIndent, lineInfo);
      statements.push(result.node);
      i = result.next;
      continue;
    }

    // Preserve JavaScript, but catch likely SimpliJS command typos with a friendly suggestion.
    const firstWord = content.match(/^([A-Za-z_$][\w$]*)/)?.[1];
    const suggestion = commandSuggestion(content);
    const looksLikeSimpliJS = /^(set|show|alert|save|delete|remove|clear|change|increase|decrease|multiply|divide|if|otherwise|repeat|while|for|function|run|return|create|add|push|pop|shift|unshift|reverse|sort|use|when|find|get|post|hide|toggle|focus|blur|click|validate|prevent|reload|replace|open|wait|after|every|stop|insert|replace)\b/i.test(content);
    const commandShaped = /\s(to|from|by|of|with|on|as)\s/i.test(content) || /^[^\s]+\s+["']/.test(content);
    if (firstWord && suggestion && (looksLikeSimpliJS || commandShaped || !/[.;=(){}[\]]/.test(content))) {
      throw syntaxError(`I couldn't understand "${firstWord}" here.`, lineInfo, suggestion);
    }
    statements.push({ type: 'RawJS', code: item.text.slice(item.indent), line: lineInfo.line });
    i += 1;
  }

  return { statements, next: i };
}

function consumeIndentedBlock(lines, start, parentIndent, allowEmpty = false) {
  let first = start;
  while (first < lines.length && lines[first].blank) first += 1;
  if (first >= lines.length || lines[first].indent <= parentIndent) {
    if (allowEmpty) return { body: [], next: start };
    throw syntaxError('Expected an indented block.', lines[Math.min(first, lines.length - 1)] || lines[start - 1]);
  }
  const childIndent = lines[first].indent;
  const result = parseBlock(lines, first, childIndent);
  return { body: result.statements, next: result.next };
}

function parseStructured(lines, index, parentIndent) {
  const line = lines[index];
  const content = line.text.slice(line.indent).trim();

  if (/^if\s+/i.test(content)) {
    const condition = content.replace(/^if\s+/i, '').replace(/:\s*$/, '').trim();
    const first = consumeIndentedBlock(lines, index + 1, parentIndent);
    const branches = [{ condition, body: first.body }];
    let next = first.next;
    while (next < lines.length) {
      const candidate = lines[next];
      if (candidate.blank) { next += 1; continue; }
      if (candidate.indent !== parentIndent) break;
      const c = candidate.text.slice(candidate.indent).trim();
      if (/^otherwise if\s+/i.test(c)) {
        const cond = c.replace(/^otherwise if\s+/i, '').replace(/:\s*$/, '').trim();
        const b = consumeIndentedBlock(lines, next + 1, parentIndent);
        branches.push({ condition: cond, body: b.body });
        next = b.next;
        continue;
      }
      if (c === 'otherwise:') {
        const b = consumeIndentedBlock(lines, next + 1, parentIndent, true);
        branches.push({ condition: null, body: b.body });
        next = b.next;
      }
      break;
    }
    return { node: { type: 'If', branches }, next };
  }

  if (/^repeat\s+/i.test(content)) {
    const match = /^repeat\s+(.+?)\s+times\s*:\s*$/i.exec(content);
    if (!match) throw syntaxError('Use: repeat 10 times:', line);
    const result = consumeIndentedBlock(lines, index + 1, parentIndent);
    return { node: { type: 'Repeat', count: match[1].trim(), body: result.body }, next: result.next };
  }

  if (/^while\s+/i.test(content)) {
    const match = /^while\s+(.+)\s*:\s*$/i.exec(content);
    if (!match) throw syntaxError('Use: while condition:', line);
    const result = consumeIndentedBlock(lines, index + 1, parentIndent);
    return { node: { type: 'While', condition: match[1].trim(), body: result.body }, next: result.next };
  }

  if (/^for every\s+/i.test(content)) {
    const match = /^for every\s+([A-Za-z_$][\w$]*)\s+in\s+(.+)\s*:\s*$/i.exec(content);
    if (!match) throw syntaxError('Use: for every item in items:', line);
    const result = consumeIndentedBlock(lines, index + 1, parentIndent);
    return { node: { type: 'ForOf', item: match[1], iterable: match[2].trim(), body: result.body }, next: result.next };
  }

  if (/^(after|every)\s+/i.test(content)) {
    const match = /^(after|every)\s+(.+?)\s+(second|seconds|s|millisecond|milliseconds|ms|minute|minutes|m|hour|hours|h)(?:\s+as\s+([A-Za-z_$][\w$]*))?\s*:\s*$/i.exec(content);
    if (!match) throw syntaxError('Use: after 2 seconds: or every 1 second as timer:', line);
    const result = consumeIndentedBlock(lines, index + 1, parentIndent);
    return { node: { type: match[1].toLowerCase() === 'after' ? 'Timeout' : 'Interval', delay: match[2].trim(), unit: match[3].toLowerCase(), name: match[4] || null, body: result.body }, next: result.next };
  }

  if (/^function\s+/i.test(content)) {
    const match = /^function\s+([A-Za-z_$][\w$]*)(?:\s+with(?:\s+(.+?))?)?\s*:\s*$/i.exec(content);
    if (!match) throw syntaxError('Use: function name: or function name with arg1, arg2:', line);
    const args = match[2] ? splitTopLevelCommas(match[2]) : [];
    const result = consumeIndentedBlock(lines, index + 1, parentIndent);
    return { node: { type: 'Function', name: match[1], args, body: result.body }, next: result.next };
  }

  if (/^add\s+function\s+/i.test(content)) {
    const match = /^add\s+function\s+([A-Za-z_$][\w$]*)\s+to\s+([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)(?:\s+with\s+(.+?))?\s*:\s*$/i.exec(content);
    if (!match) throw syntaxError('Use: add function greet to user with name:', line);
    const args = match[3] ? splitTopLevelCommas(match[3]) : [];
    const result = consumeIndentedBlock(lines, index + 1, parentIndent);
    return { node: { type: 'ObjectMethod', object: match[2], name: match[1], args, body: result.body }, next: result.next };
  }

  if (/^when\s+/i.test(content)) {
    const match = /^when\s+(.+?)\s+(?:is\s+)?(.+?)\s*:\s*$/i.exec(content);
    if (!match) throw syntaxError('Use: when "#button" is clicked:', line);
    const selector = parseTarget(match[1].trim());
    const phrase = match[2].trim().toLowerCase();
    const event = EVENT_MAP[phrase] ?? phrase;
    const result = consumeIndentedBlock(lines, index + 1, parentIndent);
    return { node: { type: 'Event', target: selector, event, body: result.body }, next: result.next };
  }

  if (/^create\s+[A-Za-z_$][\w$]*\s*:\s*$/i.test(content)) {
    return parseObjectDefinition(lines, index, parentIndent);
  }

  throw syntaxError('Unknown structured statement.', line);
}

function parseObjectDefinition(lines, index, parentIndent) {
  const line = lines[index];
  const match = /^create\s+([A-Za-z_$][\w$]*)\s*:\s*$/i.exec(line.text.slice(line.indent).trim());
  if (!match) throw syntaxError('Use: create user:', line);
  const name = match[1];
  let i = index + 1;
  while (i < lines.length && lines[i].blank) i += 1;
  if (i >= lines.length || lines[i].indent <= parentIndent) throw syntaxError(`Expected properties or methods inside create ${name}:`, line);
  const childIndent = lines[i].indent;
  const properties = [];
  const methods = [];

  while (i < lines.length) {
    const item = lines[i];
    if (item.blank) { i += 1; continue; }
    if (item.indent === parentIndent && item.text.slice(item.indent).trim().toLowerCase() === `end ${name.toLowerCase()}`) {
      i += 1;
      return { node: { type: 'CreateObject', name, properties, methods }, next: i };
    }
    if (item.indent <= parentIndent) {
      throw syntaxError(`Expected "end ${name}".`, item);
    }
    if (item.indent !== childIndent) {
      throw syntaxError('Object properties should use one indentation level.', item);
    }
    const text = item.text.slice(item.indent).trim();
    if (/^function\s+/i.test(text)) {
      const m = /^function\s+([A-Za-z_$][\w$]*)\s*:\s*$/i.exec(text);
      const m2 = /^function\s+([A-Za-z_$][\w$]*)\s+with\s+(.+)\s*:\s*$/i.exec(text);
      if (!m && !m2) throw syntaxError('Use: function greet: or function greet with name:', item);
      const result = consumeIndentedBlock(lines, i + 1, childIndent);
      methods.push({ name: (m || m2)[1], args: m2 ? splitTopLevelCommas(m2[2]) : [], body: result.body });
      i = result.next;
      continue;
    }
    const prop = /^([A-Za-z_$][\w$-]*)\s*:\s*(.+)$/.exec(text);
    if (!prop) throw syntaxError('Object fields use: name: value', item);
    properties.push({ key: prop[1], value: prop[2].trim() });
    i += 1;
  }
  throw syntaxError(`Expected "end ${name}".`, line);
}


function advanceBlock(lines, start, parentIndent) {
  let i = start;
  while (i < lines.length) {
    if (!lines[i].blank && lines[i].indent <= parentIndent) break;
    i += 1;
  }
  return i;
}

function parseJavascriptBlock(lines, start, parentIndent, lineInfo) {
  const collected = [];
  let i = start;
  let childIndent = null;
  while (i < lines.length) {
    const item = lines[i];
    if (!item.blank && item.indent <= parentIndent) break;
    if (childIndent == null && !item.blank) childIndent = item.indent;
    if (childIndent != null) {
      collected.push(item.text.slice(Math.min(item.indent, childIndent)));
    } else {
      collected.push('');
    }
    i += 1;
  }
  if (!collected.some(v => v.trim())) throw syntaxError('javascript: needs an indented JavaScript block.', lineInfo);
  return { node: { type: 'RawJS', code: collected.join('\n'), line: lineInfo.line }, next: i };
}

function parseHtmlTemplate(lines, index, parentIndent, lineInfo) {
  const header = lines[index].text.slice(lines[index].indent).trim();
  const match = /^add html to\s+(.+?)\s*:\s*$/i.exec(header);
  if (!match) throw syntaxError('Use: add HTML to "#container":', lineInfo);
  const target = parseTarget(match[1].trim());
  let i = index + 1;
  while (i < lines.length && lines[i].blank) i += 1;
  if (i >= lines.length || lines[i].indent <= parentIndent) throw syntaxError('Expected an indented HTML template block.', lineInfo);
  const childIndent = lines[i].indent;
  const parts = [];
  while (i < lines.length) {
    const item = lines[i];
    if (!item.blank && item.indent <= parentIndent) break;
    parts.push(item.text.slice(Math.min(item.indent, childIndent)));
    i += 1;
  }
  return { node: { type: 'AddHTML', target, template: parts.join('\n') }, next: i };
}

function parseFetch(content, lineInfo) {
  const match = /^get data from\s+(.+?)(?:\s+as\s+([A-Za-z_$][\w$]*))?$/i.exec(content);
  if (!match) throw syntaxError('Use: get data from "/api/users" as users', lineInfo);
  return { type: 'FetchJSON', url: match[1].trim(), name: match[2] || '__easyjsResponse' };
}

function parsePost(lines, index, parentIndent) {
  const line = lines[index];
  const content = line.text.slice(line.indent).trim();
  const match = /^post to\s+(.+?)\s+with\s*:$/i.exec(content);
  if (!match) throw syntaxError('Use: post to "/api/login" with:', line);
  let i = index + 1;
  while (i < lines.length && lines[i].blank) i += 1;
  if (i >= lines.length || lines[i].indent <= parentIndent) throw syntaxError('Expected POST body fields.', line);
  const body = [];
  const childIndent = lines[i].indent;
  while (i < lines.length) {
    const item = lines[i];
    if (!item.blank && item.indent <= parentIndent) break;
    if (!item.blank) {
      const text = item.text.slice(Math.min(item.indent, childIndent)).trim();
      const m = /^([A-Za-z_$][\w$-]*)\s*:\s*(.+)$/.exec(text);
      if (!m) throw syntaxError('POST fields use: name: value', item);
      body.push({ key: m[1], value: m[2] });
    }
    i += 1;
  }
  while (i < lines.length && lines[i].blank) i += 1;
  let saveAs = '__easyjsResponse';
  if (i < lines.length && lines[i].indent === parentIndent) {
    const following = lines[i].text.slice(lines[i].indent).trim();
    const saveMatch = /^save response as\s+([A-Za-z_$][\w$]*)$/i.exec(following);
    if (saveMatch) { saveAs = saveMatch[1]; i += 1; }
  }
  return { node: { type: 'PostJSON', url: match[1].trim(), body, name: saveAs }, next: i };
}

function parseSimpleStatement(content, lineInfo) {
  let m;

  // Direct CRUD inside values stored in browser storage. These must come before the generic object-property rules.
  if ((m = /^set\s+property\s+(["'])(.+?)\1\s+of\s+item\s+(.+?)\s+in\s+saved\s+(["'])(.+?)\4\s+to\s+(.+)$/i.exec(content))) return { type: 'StorageArraySetProperty', property: m[2], index: m[3].trim(), key: m[5], expression: m[6].trim(), storage: 'localStorage' };
  if ((m = /^set\s+property\s+(["'])(.+?)\1\s+of\s+saved\s+(["'])(.+?)\3\s+to\s+(.+)$/i.exec(content))) return { type: 'StorageObjectSetProperty', property: m[2], key: m[4], expression: m[5].trim(), storage: 'localStorage' };
  if ((m = /^remove\s+property\s+(["'])(.+?)\1\s+from\s+saved\s+(["'])(.+?)\3$/i.exec(content))) return { type: 'StorageObjectDeleteProperty', property: m[2], key: m[4], storage: 'localStorage' };
  if ((m = /^set\s+([A-Za-z_$][\w$]*)\s+to\s+property\s+(["'])(.+?)\2\s+of\s+saved\s+(["'])(.+?)\4$/i.exec(content))) return { type: 'StorageObjectGetProperty', name: m[1], property: m[3], key: m[5], storage: 'localStorage' };
  if ((m = /^add\s+(.+?)\s+to\s+saved\s+(["'])(.+?)\2$/i.exec(content))) return { type: 'StorageArrayAdd', expression: m[1].trim(), key: m[3], storage: /for\s+this\s+session$/i.test(content) ? 'sessionStorage' : 'localStorage' };
  if ((m = /^remove\s+item\s+(.+?)\s+from\s+saved\s+(["'])(.+?)\2$/i.exec(content))) return { type: 'StorageArrayRemoveAt', index: m[1].trim(), key: m[3], storage: /for\s+this\s+session$/i.test(content) ? 'sessionStorage' : 'localStorage' };
  if ((m = /^set\s+item\s+(.+?)\s+in\s+saved\s+(["'])(.+?)\2\s+to\s+(.+)$/i.exec(content))) return { type: 'StorageArraySetItem', index: m[1].trim(), key: m[3], expression: m[4].trim(), storage: /for\s+this\s+session$/i.test(content) ? 'sessionStorage' : 'localStorage' };

  // Object / value helpers.
  if ((m = /^set\s+([A-Za-z_$][\w$]*)\s+to\s+run\s+([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)\s+with(?:\s+(.+))?$/i.exec(content))) {
    return { type: 'RunExpression', name: m[1], callee: m[2], args: m[3] ? splitTopLevelCommas(m[3]) : [] };
  }
  if ((m = /^run\s+([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)\s+with(?:\s+(.+))?$/i.exec(content))) return { type: 'Run', name: m[1], args: m[2] ? splitTopLevelCommas(m[2]) : [] };
  if ((m = /^return\s+(.+)$/i.exec(content))) return { type: 'Return', expression: m[1].trim() };
  if ((m = /^return$/i.exec(content))) return { type: 'Return', expression: '' };
  if ((m = /^set\s+([A-Za-z_$][\w$]*)\s+to\s+(?:the\s+)?keys\s+of\s+(.+)$/i.exec(content))) return { type: 'ObjectKeys', name: m[1], object: m[2].trim() };
  if ((m = /^set\s+([A-Za-z_$][\w$]*)\s+to\s+(?:the\s+)?values\s+of\s+(.+)$/i.exec(content))) return { type: 'ObjectValues', name: m[1], object: m[2].trim() };
  if ((m = /^set\s+([A-Za-z_$][\w$]*)\s+to\s+(?:the\s+)?entries\s+of\s+(.+)$/i.exec(content))) return { type: 'ObjectEntries', name: m[1], object: m[2].trim() };
  if ((m = /^set\s+([A-Za-z_$][\w$]*)\s+to\s+(?:the\s+)?(?:property|field)\s+(["'].*?["'])\s+of\s+(.+)$/i.exec(content))) return { type: 'ObjectGetProp', name: m[1], object: m[3].trim(), property: unquote(m[2]) };
  if ((m = /^set\s+item\s+(.+?)\s+in\s+([A-Za-z_$][\w$]*)\s+property\s+(["'].*?["'])\s+to\s+(.+)$/i.exec(content))) return { type: 'ObjectSetProp', object: `${m[2]}[Number(${m[1].trim()}) - 1]`, property: unquote(m[3]), expression: m[4].trim() };
  if ((m = /^set\s+(.+?)\s+property\s+(["'].*?["'])\s+to\s+(.+)$/i.exec(content))) return { type: 'ObjectSetProp', object: m[1].trim(), property: unquote(m[2]), expression: m[3].trim() };
  if ((m = /^set\s+property\s+(["'].*?["'])\s+of\s+item\s+(.+?)\s+in\s+([A-Za-z_$][\w$]*)\s+to\s+(.+)$/i.exec(content))) return { type: 'ObjectSetProp', object: `${m[3]}[Number(${m[2].trim()}) - 1]`, property: unquote(m[1]), expression: m[4].trim() };
  if ((m = /^remove\s+property\s+(["'].*?["'])\s+from\s+(.+)$/i.exec(content))) return { type: 'ObjectDeleteProp', object: m[2].trim(), property: unquote(m[1]) };
  if ((m = /^set\s+([A-Za-z_$][\w$]*)\s+to\s+(.+?)\s+has\s+property\s+(["'].*?["'])$/i.exec(content))) return { type: 'ObjectHasProp', name: m[1], object: m[2].trim(), property: unquote(m[3]) };

  // Array access and built-in method aliases.
  if ((m = /^set\s+(.+?)\s+to\s+(.+?)\s+in\s+([A-Za-z_$][\w$]*)$/i.exec(content)) && /^item\s+/i.test(m[1])) {
    return { type: 'ArraySetItem', array: m[3], index: m[1].replace(/^item\s+/i, '').trim(), expression: m[2].trim() };
  }
  if ((m = /^set\s+item\s+(.+?)\s+in\s+([A-Za-z_$][\w$]*)\s+to\s+(.+)$/i.exec(content))) return { type: 'ArraySetItem', array: m[2], index: m[1].trim(), expression: m[3].trim() };
  if ((m = /^replace\s+item\s+(.+?)\s+in\s+([A-Za-z_$][\w$]*)\s+with\s+(.+)$/i.exec(content))) return { type: 'ArraySetItem', array: m[2], index: m[1].trim(), expression: m[3].trim() };
  if ((m = /^insert\s+(.+?)\s+at\s+(.+?)\s+in\s+([A-Za-z_$][\w$]*)$/i.exec(content))) return { type: 'ArrayInsert', array: m[3], index: m[2].trim(), expression: m[1].trim() };
  if ((m = /^remove\s+item\s+(.+?)\s+from\s+([A-Za-z_$][\w$]*)$/i.exec(content))) return { type: 'ArrayRemoveAt', array: m[2], index: m[1].trim() };
  if ((m = /^clear\s+array\s+([A-Za-z_$][\w$]*)$/i.exec(content))) return { type: 'ArrayClear', array: m[1] };
  if ((m = /^set\s+([A-Za-z_$][\w$]*)\s+to\s+item\s+(.+?)\s+from\s+(.+)$/i.exec(content))) return { type: 'ArrayGet', name: m[1], index: m[2].trim(), array: m[3].trim() };
  if ((m = /^set\s+([A-Za-z_$][\w$]*)\s+to\s+length\s+of\s+(.+)$/i.exec(content))) return { type: 'Length', name: m[1], array: m[2].trim() };
  if ((m = /^set\s+([A-Za-z_$][\w$]*)\s+to\s+(splice|slice|join|includes|index\s+of|at)\s+(.+?)\s+with\s+(.+)$/i.exec(content))) return { type: 'ArrayMethod', name: m[1], method: m[2].toLowerCase(), target: m[3].trim(), args: splitTopLevelCommas(m[4]) };
  if ((m = /^set\s+([A-Za-z_$][\w$]*)\s+to\s+(reverse|sort|pop|shift)\s+(?:of\s+|from\s+)?(.+)$/i.exec(content))) return { type: 'ArrayMethod', name: m[1], method: m[2].toLowerCase(), target: m[3].trim(), args: [] };
  if ((m = /^set\s+([A-Za-z_$][\w$]*)\s+to\s+(?:join)\s+(.+?)\s+with\s+(.+)$/i.exec(content))) return { type: 'ArrayMethod', name: m[1], method: 'join', target: m[2].trim(), args: [m[3].trim()] };
  if ((m = /^set\s+([A-Za-z_$][\w$]*)\s+to\s+(?:a\s+)?slice\s+of\s+(.+?)\s+from\s+(.+?)\s+to\s+(.+)$/i.exec(content))) return { type: 'ArrayMethod', name: m[1], method: 'slice', target: m[2].trim(), args: [m[3].trim(), m[4].trim()] };
  if ((m = /^set\s+([A-Za-z_$][\w$]*)\s+to\s+slice\s+(.+?)\s+from\s+(.+?)\s+to\s+(.+)$/i.exec(content))) return { type: 'ArrayMethod', name: m[1], method: 'slice', target: m[2].trim(), args: [m[3].trim(), m[4].trim()] };
  if ((m = /^set\s+([A-Za-z_$][\w$]*)\s+to\s+splice\s+(.+?)\s+starting\s+at\s+(.+?)\s+removing\s+(.+)$/i.exec(content))) return { type: 'ArrayMethod', name: m[1], method: 'splice', target: m[2].trim(), args: [m[3].trim(), m[4].trim()] };
  if ((m = /^set\s+([A-Za-z_$][\w$]*)\s+to\s+(?:item\s+)?at\s+(.+?)\s+in\s+(.+)$/i.exec(content))) return { type: 'ArrayMethod', name: m[1], method: 'at', target: m[3].trim(), args: [m[2].trim()] };
  if ((m = /^set\s+([A-Za-z_$][\w$]*)\s+to\s+(.+?)\s+(?:includes|contains)\s+(.+)$/i.exec(content))) return { type: 'ArrayMethod', name: m[1], method: 'includes', target: m[2].trim(), args: [m[3].trim()] };
  if ((m = /^set\s+([A-Za-z_$][\w$]*)\s+to\s+(?:index|position)\s+of\s+(.+?)\s+in\s+(.+)$/i.exec(content))) return { type: 'ArrayMethod', name: m[1], method: 'indexOf', target: m[3].trim(), args: [m[2].trim()] };
  if ((m = /^(?:add|push)\s+(.+)\s+to\s+([A-Za-z_$][\w$]*)$/i.exec(content))) return { type: 'ArrayAdd', expression: m[1].trim(), name: m[2].trim() };
  if ((m = /^unshift\s+(.+)\s+to\s+(.+)$/i.exec(content))) return { type: 'ArrayDiscardMethod', method: 'unshift', target: m[2].trim(), args: [m[1].trim()] };
  if ((m = /^pop\s+from\s+(.+)$/i.exec(content))) return { type: 'ArrayDiscardMethod', method: 'pop', target: m[1].trim(), args: [] };
  if ((m = /^shift\s+from\s+(.+)$/i.exec(content))) return { type: 'ArrayDiscardMethod', method: 'shift', target: m[1].trim(), args: [] };
  if ((m = /^reverse\s+(.+)$/i.exec(content))) return { type: 'ArrayDiscardMethod', method: 'reverse', target: m[1].trim(), args: [] };
  if ((m = /^sort\s+(.+)$/i.exec(content))) return { type: 'ArrayDiscardMethod', method: 'sort', target: m[1].trim(), args: [] };
  // Generic English method bridge: every JavaScript instance method remains reachable.
  if ((m = /^set\s+([A-Za-z_$][\w$]*)\s+to\s+use\s+([\"'])(.+?)\2\s+on\s+(.+?)(?:\s+with\s+(.+))?$/i.exec(content))) return { type: 'MethodCall', name: m[1], method: m[3], target: m[4].trim(), args: m[5] ? splitTopLevelCommas(m[5]) : [] };
  if ((m = /^use\s+([\"'])(.+?)\1\s+on\s+(.+?)(?:\s+with\s+(.+))?$/i.exec(content))) return { type: 'MethodDiscard', method: m[2], target: m[3].trim(), args: m[4] ? splitTopLevelCommas(m[4]) : [] };

  // Simplified higher-order array methods. The callback keeps JavaScript's expression power.
  if ((m = /^set\s+([A-Za-z_$][\w$]*)\s+to\s+concat\s+(.+?)\s+with\s+(.+)$/i.exec(content))) return { type: 'ArrayMethod', name: m[1], method: 'concat', target: m[2].trim(), args: [m[3].trim()] };
  if ((m = /^set\s+([A-Za-z_$][\w$]*)\s+to\s+(?:a\s+)?copy\s+of\s+(.+)$/i.exec(content))) return { type: 'ArrayMethod', name: m[1], method: 'slice', target: m[2].trim(), args: [] };
  if ((m = /^set\s+([A-Za-z_$][\w$]*)\s+to\s+(map|filter|find|find\s+index|every|some)\s+(.+?)\s+using\s+([A-Za-z_$][\w$]*)\s*=>\s*(.+)$/i.exec(content))) return { type: 'ArrayCallback', name: m[1], method: m[2].toLowerCase(), target: m[3].trim(), parameter: m[4], expression: m[5].trim() };
  if ((m = /^set\s+([A-Za-z_$][\w$]*)\s+to\s+reduce\s+(.+?)\s+using\s+([A-Za-z_$][\w$]*)\s*,\s*([A-Za-z_$][\w$]*)\s*=>\s*(.+?)\s+starting\s+at\s+(.+)$/i.exec(content))) return { type: 'ArrayReduce', name: m[1], target: m[2].trim(), accumulator: m[3], parameter: m[4], expression: m[5].trim(), initial: m[6].trim() };

  // Generic static helpers for the complete native Object/Array APIs.
  if ((m = /^set\s+([A-Za-z_$][\w$]*)\s+to\s+use\s+object\s+(["'])(.+?)\2(?:\s+with\s+(.+))?$/i.exec(content))) return { type: 'StaticMethodCall', name: m[1], object: 'Object', method: m[3], args: m[4] ? splitTopLevelCommas(m[4]) : [] };
  if ((m = /^use\s+object\s+(["'])(.+?)\1(?:\s+with\s+(.+))?$/i.exec(content))) return { type: 'StaticMethodDiscard', object: 'Object', method: m[2], args: m[3] ? splitTopLevelCommas(m[3]) : [] };
  if ((m = /^set\s+([A-Za-z_$][\w$]*)\s+to\s+use\s+array\s+(["'])(.+?)\2(?:\s+with\s+(.+))?$/i.exec(content))) return { type: 'StaticMethodCall', name: m[1], object: 'Array', method: m[3], args: m[4] ? splitTopLevelCommas(m[4]) : [] };
  if ((m = /^use\s+array\s+(["'])(.+?)\1(?:\s+with\s+(.+))?$/i.exec(content))) return { type: 'StaticMethodDiscard', object: 'Array', method: m[2], args: m[3] ? splitTopLevelCommas(m[3]) : [] };

  // Object static helpers.
  if ((m = /^set\s+([A-Za-z_$][\w$]*)\s+to\s+object\s+(keys|values|entries)\s+of\s+(.+)$/i.exec(content))) return { type: 'ObjectStatic', name: m[1], method: m[2].toLowerCase(), object: m[3].trim() };
  if ((m = /^set\s+([A-Za-z_$][\w$]*)\s+to\s+object\s+(assign|is)\s+(.+)$/i.exec(content))) return { type: 'ObjectStaticArgs', name: m[1], method: m[2].toLowerCase(), args: splitTopLevelCommas(m[3]) };
  if ((m = /^set\s+([A-Za-z_$][\w$]*)\s+to\s+object\s+from\s+entries\s+(.+)$/i.exec(content))) return { type: 'ObjectStaticArgs', name: m[1], method: 'fromEntries', args: [m[2].trim()] };

  // DOM getters.
  if ((m = /^set\s+([A-Za-z_$][\w$]*)\s+to\s+(?:the\s+)?text(?:\s+content)?\s+of\s+(.+)$/i.exec(content))) return { type: 'DOMGetProp', name: m[1], target: parseTarget(m[2]), property: 'textContent' };
  if ((m = /^set\s+([A-Za-z_$][\w$]*)\s+to\s+(?:the\s+)?inner\s+text\s+of\s+(.+)$/i.exec(content))) return { type: 'DOMGetProp', name: m[1], target: parseTarget(m[2]), property: 'innerText' };
  if ((m = /^set\s+([A-Za-z_$][\w$]*)\s+to\s+(?:the\s+)?(?:html|inner\s+html)\s+of\s+(.+)$/i.exec(content))) return { type: 'DOMGetProp', name: m[1], target: parseTarget(m[2]), property: 'innerHTML' };
  if ((m = /^set\s+([A-Za-z_$][\w$]*)\s+to\s+(?:the\s+)?value\s+of\s+(.+)$/i.exec(content))) return { type: 'DOMGetProp', name: m[1], target: parseTarget(m[2]), property: 'value' };
  if ((m = /^set\s+([A-Za-z_$][\w$]*)\s+to\s+(?:the\s+)?attribute\s+(["'].*?["'])\s+of\s+(.+)$/i.exec(content))) return { type: 'GetAttribute', name: m[1], target: parseTarget(m[3]), attribute: unquote(m[2]) };
  if ((m = /^set\s+([A-Za-z_$][\w$]*)\s+to\s+children\s+of\s+(.+)$/i.exec(content))) return { type: 'DOMGetChildren', name: m[1], target: parseTarget(m[2]) };
  if ((m = /^set\s+([A-Za-z_$][\w$]*)\s+to\s+(first|last)\s+child\s+of\s+(.+)$/i.exec(content))) return { type: 'DOMGetChild', name: m[1], which: m[2].toLowerCase(), target: parseTarget(m[3]) };
  if ((m = /^set\s+([A-Za-z_$][\w$]*)\s+to\s+(parent|next sibling|previous sibling)\s+of\s+(.+)$/i.exec(content))) return { type: 'DOMGetRelation', name: m[1], relation: m[2].toLowerCase(), target: parseTarget(m[3]) };

  // DOM setters and properties.
  if ((m = /^set\s+(.+?)\s+(inner\s+text|innerText|text|textContent)\s+to\s+(.+)$/i.exec(content))) return { type: 'DOMSetText', target: parseTarget(m[1]), expression: m[3].trim(), property: /inner\s*text|innerText/i.test(m[2]) ? 'innerText' : 'textContent' };
  if ((m = /^set\s+(.+?)\s+(inner\s+html|innerHTML|html)\s+to\s+(.+)$/i.exec(content))) return { type: 'DOMSetHTML', target: parseTarget(m[1]), expression: m[3].trim() };
  if ((m = /^set\s+(.+?)\s+(value|checked|disabled|id|class|className|href|src|title|name|type|placeholder|outerHTML)\s+to\s+(.+)$/i.exec(content))) return { type: 'DOMSetProp', target: parseTarget(m[1]), property: m[2] === 'class' ? 'className' : m[2], expression: m[3].trim() };
  if ((m = /^set\s+(.+?)\s+property\s+(["'].*?["'])\s+to\s+(.+)$/i.exec(content))) return { type: 'DOMSetProp', target: parseTarget(m[1]), property: unquote(m[2]), expression: m[3].trim() };
  if ((m = /^set\s+(.+?)\s+style\.([\w-]+)\s+to\s+(.+)$/i.exec(content))) return { type: 'DOMStyle', target: parseTarget(m[1]), property: m[2], expression: m[3].trim() };
  if ((m = /^set\s+(.+?)\s+css\s+(["']--[^"']+["'])\s+to\s+(.+)$/i.exec(content))) return { type: 'DOMCSSVar', target: parseTarget(m[1]), property: unquote(m[2]), expression: m[3].trim() };
  if ((m = /^set\s+css variable\s+(["']--[^"']+["'])\s+on\s+(.+?)\s+to\s+(.+)$/i.exec(content))) return { type: 'DOMCSSVar', target: parseTarget(m[2]), property: unquote(m[1]), expression: m[3].trim() };
  if ((m = /^set\s+(.+?)\s+attribute\s+(["'].*?["'])\s+to\s+(.+)$/i.exec(content))) return { type: 'DOMSetAttribute', target: parseTarget(m[1]), attribute: unquote(m[2]), expression: m[3].trim() };
  if ((m = /^remove\s+attribute\s+(["'].*?["'])\s+from\s+(.+)$/i.exec(content))) return { type: 'DOMRemoveAttribute', target: parseTarget(m[2]), attribute: unquote(m[1]) };
  if ((m = /^set\s+(.+?)\s+(.+?)\s+to\s+(.+)$/i.exec(content))) {
    const css = naturalCssProperty(m[2]);
    if (css) return { type: 'DOMStyle', target: parseTarget(m[1]), property: css, expression: m[3].trim() };
  }

  // Element lookup / creation.
  if ((m = /^create\s+element\s+(["'].*?["'])\s+called\s+([A-Za-z_$][\w$]*)$/i.exec(content))) return { type: 'CreateElement', tag: unquote(m[1]), name: m[2] };
  if ((m = /^set\s+([A-Za-z_$][\w$]*)\s+to\s+element\s+(.+)$/i.exec(content))) return { type: 'GetElement', name: m[1], target: parseTarget(m[2]) };
  if ((m = /^set\s+([A-Za-z_$][\w$]*)\s+to\s+elements\s+(.+)$/i.exec(content))) return { type: 'GetElements', name: m[1], target: parseTarget(m[2]) };
  if ((m = /^find\s+all\s+elements\s+(.+?)(?:\s+inside\s+(.+))?$/i.exec(content))) return { type: 'FindElements', selector: parseTarget(m[1]), inside: m[2] ? parseTarget(m[2]) : null };
  if ((m = /^find\s+element\s+(.+?)(?:\s+inside\s+(.+))?$/i.exec(content))) return { type: 'FindElement', selector: parseTarget(m[1]), inside: m[2] ? parseTarget(m[2]) : null };

  if ((m = /^show\s+(.+)$/i.exec(content))) {
    const value = m[1].trim();
    const selectorLiteral = ((value.startsWith('\"') && value.endsWith('\"')) || (value.startsWith("'") && value.endsWith("'"))) && /^(?:\"|')[.#][^\"']*(?:\"|')$/.test(value);
    if (selectorLiteral) return { type: 'DOMVisibility', action: 'show', target: parseTarget(value) };
    return { type: 'Show', expression: value };
  }
  if ((m = /^alert\s+(.+)$/i.exec(content))) return { type: 'Alert', expression: m[1].trim() };

  // localStorage/sessionStorage CRUD. Explicit backend names are preferred;
  // older implicit forms remain supported for existing projects.
  const storageFor = (explicit, legacySession = false) =>
    (explicit && /^sessionstorage$/i.test(explicit)) || legacySession ? 'sessionStorage' : 'localStorage';

  if ((m = /^save\s+(.+?)\s+as\s+("|')(.+?)\2(?:\s+to\s+(localstorage|localstroage|sessionstorage)|\s+for\s+this\s+session)?$/i.exec(content))) {
    return { type: 'Save', expression: m[1].trim(), key: m[3], storage: storageFor(m[4], /for\s+this\s+session$/i.test(content)) };
  }
  if ((m = /^set\s+([A-Za-z_$][\w$]*)\s+to\s+saved\s+("|')(.+?)\2\s+raw(?:\s+from\s+(localstorage|localstroage|sessionstorage)|\s+from\s+this\s+session)?$/i.exec(content))) {
    return { type: 'LoadRaw', name: m[1], key: m[3], storage: storageFor(m[4], /from\s+this\s+session$/i.test(content)) };
  }
  if ((m = /^set\s+([A-Za-z_$][\w$]*)\s+to\s+saved\s+("|')(.+?)\2(?:\s+from\s+(localstorage|localstroage|sessionstorage)|\s+from\s+this\s+session)?$/i.exec(content))) {
    return { type: 'Load', name: m[1], key: m[3], storage: storageFor(m[4], /from\s+this\s+session$/i.test(content)) };
  }
  if ((m = /^set\s+([A-Za-z_$][\w$]*)\s+to\s+saved\s+keys(?:\s+from\s+(localstorage|localstroage|sessionstorage)|\s+from\s+this\s+session)?$/i.exec(content))) {
    return { type: 'StorageKeys', name: m[1], storage: storageFor(m[2], /from\s+this\s+session$/i.test(content)) };
  }
  if ((m = /^set\s+([A-Za-z_$][\w$]*)\s+to\s+saved\s+data\s+count(?:\s+from\s+(localstorage|localstroage|sessionstorage)|\s+from\s+this\s+session)?$/i.exec(content))) {
    return { type: 'StorageLength', name: m[1], storage: storageFor(m[2], /from\s+this\s+session$/i.test(content)) };
  }
  if ((m = /^(?:delete|remove)\s+saved\s+("|')(.+?)\1(?:\s+from\s+(localstorage|localstroage|sessionstorage)|\s+from\s+this\s+session)?$/i.exec(content))) {
    return { type: 'DeleteSaved', key: m[2], storage: storageFor(m[3], /from\s+this\s+session$/i.test(content)) };
  }
  if ((m = /^clear\s+all\s+data\s+from\s+(localstorage|localstroage|sessionstorage)$/i.exec(content))) {
    return { type: 'ClearSaved', storage: storageFor(m[1]) };
  }
  if (/^clear\s+(?:saved|local)\s+data$/i.test(content)) return { type: 'ClearSaved', storage: 'localStorage' };
  if (/^clear\s+session\s+data$/i.test(content)) return { type: 'ClearSaved', storage: 'sessionStorage' };
  if ((m = /^set\s+saved\s+("|')(.+?)\1\s+to\s+(.+?)(?:\s+for\s+this\s+session)?$/i.exec(content))) return { type: 'Save', expression: m[3].trim(), key: m[2], storage: /for\s+this\s+session$/i.test(content) ? 'sessionStorage' : 'localStorage' };
  // Friendly browser input helpers.
  if ((m = /^set\s+([A-Za-z_$][\w$]*)\s+to\s+(?:the\s+)?(?:input\s+)?value\s+of\s+(.+)$/i.exec(content))) return { type: 'DOMGetProp', name: m[1], target: parseTarget(m[2]), property: 'value' };
  if ((m = /^set\s+([A-Za-z_$][\w$]*)\s+to\s+checked\s+of\s+(.+)$/i.exec(content))) return { type: 'DOMGetProp', name: m[1], target: parseTarget(m[2]), property: 'checked' };
  if ((m = /^set\s+([A-Za-z_$][\w$]*)\s+to\s+(?:the\s+)?type\s+of\s+(.+)$/i.exec(content))) return { type: 'DOMGetProp', name: m[1], target: parseTarget(m[2]), property: 'type' };
  if ((m = /^set\s+([A-Za-z_$][\w$]*)\s+to\s+(?:the\s+)?name\s+of\s+(.+)$/i.exec(content))) return { type: 'DOMGetProp', name: m[1], target: parseTarget(m[2]), property: 'name' };
  if ((m = /^set\s+([A-Za-z_$][\w$]*)\s+to\s+(?:the\s+)?id\s+of\s+(.+)$/i.exec(content))) return { type: 'DOMGetProp', name: m[1], target: parseTarget(m[2]), property: 'id' };
  if ((m = /^set\s+([A-Za-z_$][\w$]*)\s+to\s+(?:the\s+)?class\s+of\s+(.+)$/i.exec(content))) return { type: 'DOMGetProp', name: m[1], target: parseTarget(m[2]), property: 'className' };
  if ((m = /^set\s+([A-Za-z_$][\w$]*)\s+to\s+(?:the\s+)?(?:valid|validity)\s+of\s+(.+)$/i.exec(content))) return { type: 'DOMValidity', name: m[1], target: parseTarget(m[2]) };
  if ((m = /^set\s+([A-Za-z_$][\w$]*)\s+to\s+(?:validation\s+message|error\s+message)\s+of\s+(.+)$/i.exec(content))) return { type: 'DOMGetProp', name: m[1], target: parseTarget(m[2]), property: 'validationMessage' };
  if ((m = /^set\s+([A-Za-z_$][\w$]*)\s+to\s+form\s+(?:data|fields)\s+of\s+(.+)$/i.exec(content))) return { type: 'DOMFormData', name: m[1], target: parseTarget(m[2]) };

  // Prompt helpers.
  if ((m = /^set\s+([A-Za-z_$][\w$]*)\s+to\s+ask\((.*)\)$/i.exec(content))) return { type: 'Set', name: m[1], expression: `ask(${m[2]})` };
  if ((m = /^set\s+([A-Za-z_$][\w$]*)\s+to\s+askYesNo\((.*)\)$/i.exec(content))) return { type: 'Set', name: m[1], expression: `askYesNo(${m[2]})` };

  // Math and date/time helpers are functions so they remain valid inside any expression.
  const helperNoArgs = ['random', 'pi', 'now', 'today', 'timeNow', 'currentYear'];
  for (const helper of helperNoArgs) {
    const re = new RegExp(`^set\\s+([A-Za-z_$][\\w$]*)\\s+to\\s+${helper}\\(\\s*\\)$`, 'i');
    const mm = re.exec(content);
    if (mm) return { type: 'Set', name: mm[1], expression: `${helper}()` };
  }
  for (const helper of ['round', 'roundUp', 'roundDown', 'absolute', 'squareRoot', 'randomBetween', 'power', 'min', 'max']) {
    const re = new RegExp(`^set\\s+([A-Za-z_$][\\w$]*)\\s+to\\s+${helper}\\((.+)\\)$`, 'i');
    const mm = re.exec(content);
    if (mm) return { type: 'Set', name: mm[1], expression: `${helper}(${mm[2]})` };
  }
  for (const helper of ['dateIn', 'timeIn', 'dateTimeIn']) {
    const re = new RegExp(`^set\\s+([A-Za-z_$][\\w$]*)\\s+to\\s+${helper}\\((.+)\\)$`, 'i');
    const mm = re.exec(content);
    if (mm) return { type: 'Set', name: mm[1], expression: `${helper}(${mm[2]})` };
  }

  if ((m = /^set\s+(.+?)\s+to\s+(.+)$/i.exec(content))) {
    // Plain variable assignment first; DOM/object property assignment is handled by parseSetTarget.
    if (/^[A-Za-z_$][\w$]*$/.test(m[1].trim())) return { type: 'Set', name: m[1], expression: normalizeExpression(m[2]) };
    return parseSetTarget(m[1], m[2], lineInfo);
  }

  // Timer cancellation must be checked before the generic `clear` DOM command.
  if ((m = /^stop\s+(?:timer|timers)\s+([A-Za-z_$][\w$]*)$/i.exec(content))) return { type: 'StopTimer', name: m[1] };
  if ((m = /^clear\s+(?:timer|interval|timeout)\s+([A-Za-z_$][\w$]*)$/i.exec(content))) return { type: 'StopTimer', name: m[1] };

  // DOM visibility, classes, children.
  if ((m = /^show\s+(.+)$/i.exec(content))) return { type: 'Show', expression: m[1].trim() };
  if ((m = /^alert\s+(.+)$/i.exec(content))) return { type: 'Alert', expression: m[1].trim() };
  if ((m = /^(add|remove|toggle)\s+class\s+(.+?)\s+(?:to|from|on)\s+(.+)$/i.exec(content))) return { type: 'DOMClass', action: m[1].toLowerCase(), className: m[2].trim(), target: parseTarget(m[3]) };
  if ((m = /^remove\s+child\s+(.+?)\s+from\s+(.+)$/i.exec(content))) return { type: 'DOMRemoveChild', child: parseTarget(m[1]), parent: parseTarget(m[2]) };
  if ((m = /^(hide|toggle)\s+(.+)$/i.exec(content))) return { type: 'DOMVisibility', action: m[1].toLowerCase(), target: parseTarget(m[2]) };
  if ((m = /^remove\s+(.+?)\s+from\s+([A-Za-z_$][\w$]*)$/i.exec(content))) return { type: 'ArrayRemove', expression: m[1].trim(), name: m[2] };
  if ((m = /^remove\s+(.+)$/i.exec(content))) return { type: 'DOMRemove', target: parseTarget(m[1]) };
  if ((m = /^clear(?:\s+children)?\s+of\s+(.+)$/i.exec(content))) return { type: 'DOMClear', target: parseTarget(m[1]) };
  if ((m = /^clear\s+(.+)$/i.exec(content))) return { type: 'DOMClear', target: parseTarget(m[1]) };
  if ((m = /^add\s+child\s+(.+?)\s+to\s+(.+)$/i.exec(content))) return { type: 'DOMAppend', child: parseTarget(m[1]), parent: parseTarget(m[2]) };
  if ((m = /^set\s+(.+?)\s+on\s+(.+)$/i.exec(content))) return null;

  // DOM append shortcut: `add note to "#notes"`.
  if ((m = /^add\s+(.+?)\s+to\s+(["'].*?["'])$/i.exec(content))) return { type: 'DOMAppend', child: parseTarget(m[1]), parent: parseTarget(m[2]) };

  // Arrays: mutate / simple CRUD.
  if ((m = /^(increase|decrease|multiply|divide)\s+(.+?)\s+by\s+(.+)$/i.exec(content))) return { type: 'Change', operation: m[1].toLowerCase(), target: parseTarget(m[2]), value: normalizeExpression(m[3]) };
  if ((m = /^change\s+(.+?)\s+by\s+(.+)$/i.exec(content))) return { type: 'Change', operation: 'increase', target: parseTarget(m[1]), value: normalizeExpression(m[2]) };
  // Browser navigation.
  if (/^reload page$/i.test(content)) return { type: 'RawJS', code: 'location.reload();' };
  if (/^go back$/i.test(content)) return { type: 'RawJS', code: 'history.back();' };
  if (/^go forward$/i.test(content)) return { type: 'RawJS', code: 'history.forward();' };
  if ((m = /^go to\s+(.+)$/i.exec(content))) return { type: 'RawJS', code: `location.href = ${m[1].trim()};` };
  if ((m = /^replace page with\s+(.+)$/i.exec(content))) return { type: 'RawJS', code: `location.replace(${m[1].trim()});` };
  if ((m = /^open\s+(.+?)(?:\s+in new tab)?$/i.exec(content))) {
    const newTab = /\s+in new tab$/i.test(content);
    return { type: 'RawJS', code: `window.open(${m[1].trim()}, ${newTab ? '"_blank"' : '"_self"'});` };
  }
  if ((m = /^validate\s+(.+)$/i.exec(content))) return { type: 'DOMValidate', target: parseTarget(m[1]) };
  if ((m = /^focus\s+(.+)$/i.exec(content))) return { type: 'DOMAction', action: 'focus', target: parseTarget(m[1]) };
  if ((m = /^blur\s+(.+)$/i.exec(content))) return { type: 'DOMAction', action: 'blur', target: parseTarget(m[1]) };
  if ((m = /^click\s+(.+)$/i.exec(content))) return { type: 'DOMAction', action: 'click', target: parseTarget(m[1]) };
  if ((m = /^select\s+(.+)$/i.exec(content))) return { type: 'DOMAction', action: 'select', target: parseTarget(m[1]) };
  if (/^prevent default$/i.test(content)) return { type: 'PreventDefault' };
  if ((m = /^submit\s+(.+)$/i.exec(content))) return { type: 'DOMAction', action: 'requestSubmit', target: parseTarget(m[1]) };
  if ((m = /^reset\s+(.+)$/i.exec(content))) return { type: 'DOMAction', action: 'reset', target: parseTarget(m[1]) };

  // Timers and async waiting.
  if ((m = /^wait\s*\((.+?)\s+(second|seconds|s|millisecond|milliseconds|ms|minute|minutes|m|hour|hours|h)\)\s*$/i.exec(content))) {
    const seconds = { ms: 0.001, milliseconds: 0.001, s: 1, second: 1, seconds: 1, m: 60, minute: 60, minutes: 60, h: 3600, hour: 3600, hours: 3600 }[m[2].toLowerCase()] || 1;
    return { type: 'Wait', expression: `(${m[1].trim()} * ${seconds})` };
  }
  if ((m = /^wait\s*\((.*)\)\s*$/i.exec(content))) return { type: 'Wait', expression: m[1].trim() };
  if ((m = /^wait\s+(.+?)\s+(second|seconds|s|millisecond|milliseconds|ms|minute|minutes|m|hour|hours|h)$/i.exec(content))) {
    const seconds = { ms: 0.001, milliseconds: 0.001, s: 1, second: 1, seconds: 1, m: 60, minute: 60, minutes: 60, h: 3600, hour: 3600, hours: 3600 }[m[2].toLowerCase()] || 1;
    return { type: 'Wait', expression: `(${m[1].trim()} * ${seconds})` };
  }

  return null;
}

function parseMultilineCollectionSet(lines, index, baseIndent) {
  const first = lines[index];
  const content = first.text.slice(first.indent).trim();
  const match = /^set\s+([A-Za-z_$][\w$]*)\s+to\s+(.+)$/i.exec(content);
  if (!match) return null;
  const initial = match[2].trim();
  if (!initial.startsWith('[') && !initial.startsWith('{')) return null;
  let combined = initial;
  let i = index + 1;
  let depth = bracketBalance(combined);
  if (depth <= 0) return null;
  while (i < lines.length) {
    const item = lines[i];
    combined += `\n${item.text.trim()}`;
    depth += bracketBalance(item.text.trim());
    i += 1;
    if (depth <= 0) break;
  }
  if (depth > 0) throw syntaxError('This array or object is missing a closing bracket.', first);
  return { node: { type: 'Set', name: match[1], expression: normalizeExpression(combined) }, next: i };
}

function bracketBalance(text) {
  let depth = 0;
  let quote = null;
  let escaped = false;
  for (const c of text) {
    if (quote) {
      if (escaped) { escaped = false; continue; }
      if (c === '\\') { escaped = true; continue; }
      if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'" || c === '`') { quote = c; continue; }
    if (c === '[' || c === '{' || c === '(') depth += 1;
    else if (c === ']' || c === '}' || c === ')') depth -= 1;
  }
  return depth;
}

function parseSetTarget(targetText, expression, lineInfo) {
  const target = targetText.trim();
  if (/^(.+?)\s+attribute\s+(["'].*?["'])$/i.test(target)) {
    const m = /^(.+?)\s+attribute\s+(["'].*?["'])$/i.exec(target);
    return { type: 'DOMSetAttribute', target: parseTarget(m[1]), attribute: unquote(m[2]), expression: expression.trim() };
  }
  if (/^id\s+to\s+attribute\s+(["'].*?["'])\s+of\s+(.+)$/i.test(target)) {
    const m = /^id\s+to\s+attribute\s+(["'].*?["'])\s+of\s+(.+)$/i.exec(target);
    return { type: 'GetAttribute', name: '___anonymous', target: parseTarget(m[2]), attribute: unquote(m[1]) };
  }
  return { type: 'RawSetTarget', target: parseTarget(target), expression: expression.trim() };
}

function parseTarget(text) {
  const value = text.trim();
  if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
    return { type: 'selector', value: unquote(value) };
  }
  return { type: 'expression', value };
}

function unquote(value) {
  try { return JSON.parse(value.startsWith("'") ? '"' + value.slice(1, -1).replace(/"/g, '\\"') + '"' : value); }
  catch { return value.slice(1, -1); }
}

function naturalCssProperty(text) {
  const normalized = text.trim().toLowerCase().replace(/\s+/g, ' ');
  const map = {
    'background color': 'backgroundColor', 'background image': 'backgroundImage',
    'font size': 'fontSize', 'font weight': 'fontWeight', 'font family': 'fontFamily',
    'margin top': 'marginTop', 'margin right': 'marginRight', 'margin bottom': 'marginBottom', 'margin left': 'marginLeft',
    'padding top': 'paddingTop', 'padding right': 'paddingRight', 'padding bottom': 'paddingBottom', 'padding left': 'paddingLeft',
    'border radius': 'borderRadius', 'border width': 'borderWidth', 'border color': 'borderColor',
    'line height': 'lineHeight', 'text align': 'textAlign', 'z index': 'zIndex',
    'justify content': 'justifyContent', 'align items': 'alignItems', 'flex direction': 'flexDirection',
    'box shadow': 'boxShadow', 'letter spacing': 'letterSpacing', 'opacity': 'opacity', 'width': 'width', 'height': 'height',
    'color': 'color', 'display': 'display', 'position': 'position', 'top': 'top', 'right': 'right', 'bottom': 'bottom', 'left': 'left',
    'transform': 'transform', 'overflow': 'overflow', 'cursor': 'cursor'
  };
  return map[normalized] || null;
}


// ---- src/generator.js ----

class CodeGenerator {
  constructor() {
    this.scopes = [new Set()];
    this.timerCounter = 0;
  }

  generate(ast) {
    const body = ast.body.map(node => this.emitStatement(node)).filter(Boolean).join('\n');
    const generated = `(async function(){\n${indent(body)}\n})().catch(function(error){ console.error('[SimpliJS runtime]', error); });\n`;
    return transformQuotedStringInterpolations(generated);
  }

  declaration(name) {
    for (let i = this.scopes.length - 1; i >= 0; i -= 1) {
      if (this.scopes[i].has(name)) return '';
    }
    this.scopes[this.scopes.length - 1].add(name);
    return 'let ';
  }

  withScope(seed, callback) {
    const scope = new Set(seed || []);
    this.scopes.push(scope);
    try { return callback(); } finally { this.scopes.pop(); }
  }

  emitBody(nodes) {
    return nodes.map(n => this.emitStatement(n)).filter(Boolean).join('\n');
  }

  emitStatement(node) {
    switch (node.type) {
      case 'Set': return `${this.declaration(node.name)}${node.name} = ${node.expression};`;
      case 'Run': return `${node.name}(${node.args.join(', ')});`;
      case 'RunExpression': return `${this.declaration(node.name)}${node.name} = ${node.callee}(${node.args.join(', ')});`;
      case 'Return': return node.expression ? `return ${node.expression};` : 'return;';

      case 'ArrayAdd': return `${node.name}.push(${node.expression});`;
      case 'ArrayRemove': return `${node.name} = ${node.name}.filter(function(__item){ return __item !== ${node.expression}; });`;
      case 'ArrayGet': return `${this.declaration(node.name)}${node.name} = ${node.array}[Number(${node.index}) - 1];`;
      case 'ArraySetItem': return `${node.array}[Number(${node.index}) - 1] = ${node.expression};`;
      case 'ArrayInsert': return `${node.array}.splice(Number(${node.index}) - 1, 0, ${node.expression});`;
      case 'ArrayRemoveAt': return `${node.array}.splice(Number(${node.index}) - 1, 1);`;
      case 'ArrayClear': return `${node.array}.splice(0, ${node.array}.length);`;
      case 'Length': return `${this.declaration(node.name)}${node.name} = ${node.array}.length;`;
      case 'ArrayMethod': return `${this.declaration(node.name)}${node.name} = ${node.target}.${methodName(node.method)}(${node.args.join(', ')});`;
      case 'ArrayDiscardMethod': return `${node.target}.${methodName(node.method)}(${(node.args || []).join(', ')});`;
      case 'ArrayCallback': {
        const method = methodName(node.method);
        return `${this.declaration(node.name)}${node.name} = ${node.target}.${method}(function(${node.parameter}){ return ${node.expression}; });`;
      }
      case 'ArrayReduce': return `${this.declaration(node.name)}${node.name} = ${node.target}.reduce(function(${node.accumulator}, ${node.parameter}){ return ${node.expression}; }, ${node.initial});`;
      case 'MethodCall': return `${this.declaration(node.name)}${node.name} = ${node.target}[${JSON.stringify(node.method)}](${node.args.join(', ')});`;
      case 'MethodDiscard': return `${node.target}[${JSON.stringify(node.method)}](${node.args.join(', ')});`;
      case 'StaticMethodCall': return `${this.declaration(node.name)}${node.name} = ${node.object}[${JSON.stringify(node.method)}](${node.args.join(', ')});`;
      case 'StaticMethodDiscard': return `${node.object}[${JSON.stringify(node.method)}](${node.args.join(', ')});`;

      case 'ObjectKeys': return `${this.declaration(node.name)}${node.name} = Object.keys(${node.object});`;
      case 'ObjectValues': return `${this.declaration(node.name)}${node.name} = Object.values(${node.object});`;
      case 'ObjectEntries': return `${this.declaration(node.name)}${node.name} = Object.entries(${node.object});`;
      case 'ObjectGetProp': return `${this.declaration(node.name)}${node.name} = ${node.object}[${JSON.stringify(node.property)}];`;
      case 'ObjectSetProp': return `${node.object}[${JSON.stringify(node.property)}] = ${node.expression};`;
      case 'ObjectDeleteProp': return `delete ${node.object}[${JSON.stringify(node.property)}];`;
      case 'ObjectHasProp': return `${this.declaration(node.name)}${node.name} = Object.prototype.hasOwnProperty.call(${node.object}, ${JSON.stringify(node.property)});`;
      case 'ObjectStatic': return `${this.declaration(node.name)}${node.name} = Object.${node.method}(${node.object});`;
      case 'ObjectStaticArgs': return `${this.declaration(node.name)}${node.name} = Object.${node.method}(${node.args.join(', ')});`;
      case 'CreateObject': {
        const objectLiteral = `{${node.properties.map(p => `${JSON.stringify(p.key)}: ${p.value}`).join(', ')}}`;
        const lines = [`${this.declaration(node.name)}${node.name} = ${objectLiteral};`];
        for (const method of node.methods) {
          const body = this.withScope(method.args, () => this.emitBody(method.body));
          lines.push(`${node.name}[${JSON.stringify(method.name)}] = function(${method.args.join(', ')}) {\n${indent(body)}\n};`);
        }
        return lines.join('\n');
      }
      case 'ObjectMethod': {
        const body = this.withScope(node.args, () => this.emitBody(node.body));
        return `${node.object}[${JSON.stringify(node.name)}] = function(${node.args.join(', ')}) {\n${indent(body)}\n};`;
      }

      case 'Change': return `${targetCode(node.target)} ${op(node.operation)}= ${node.value};`;
      case 'Show': return `console.log(${node.expression});`;
      case 'Alert': return `alert(${node.expression});`;
      case 'If': return node.branches.map((branch, i) => {
        const head = branch.condition == null ? 'else' : (i === 0 ? `if (${compareCondition(branch.condition)})` : `else if (${compareCondition(branch.condition)})`);
        return `${head} {\n${indent(this.emitBody(branch.body))}\n}`;
      }).join(' ');
      case 'Repeat': return `for (let __simplijs_i = 0; __simplijs_i < (${node.count}); __simplijs_i += 1) {\n${indent(this.emitBody(node.body))}\n}`;
      case 'While': return `while (${compareCondition(node.condition)}) {\n${indent(this.emitBody(node.body))}\n}`;
      case 'ForOf': return `for (const ${node.item} of ${node.iterable}) {\n${indent(this.emitBody(node.body))}\n}`;
      case 'Wait': return `await wait(${node.expression});`;
      case 'Timeout': {
        const body = this.withScope(['__timeout'], () => this.emitBody(node.body));
        const delay = delayExpression(node.delay, node.unit);
        const handle = node.name ? `${this.declaration(node.name)}${node.name}` : `${this.declaration(`__simplijs_timeout_${++this.timerCounter}`)}__simplijs_timeout_${this.timerCounter}`;
        return `${handle} = setTimeout(function(){\n${indent(body)}\n}, ${delay});`;
      }
      case 'Interval': {
        const body = this.withScope(['__interval'], () => this.emitBody(node.body));
        const delay = delayExpression(node.delay, node.unit);
        const handle = node.name ? `${this.declaration(node.name)}${node.name}` : `${this.declaration(`__simplijs_interval_${++this.timerCounter}`)}__simplijs_interval_${this.timerCounter}`;
        return `${handle} = setInterval(function(){\n${indent(body)}\n}, ${delay});`;
      }
      case 'StopTimer': return `clearTimeout(${node.name}); clearInterval(${node.name});`;
      case 'Function': {
        const body = this.withScope(node.args, () => this.emitBody(node.body));
        return `function ${node.name}(${node.args.join(', ')}) {\n${indent(body)}\n}`;
      }
      case 'Event': {
        const target = targetCode(node.target);
        const body = this.withScope(['event'], () => this.emitBody(node.body));
        if (node.event === 'DOMContentLoaded') return `document.addEventListener('DOMContentLoaded', function(event) {\n${indent(body)}\n});`;
        return `${eventTargets(target)}.forEach(function(__el){ __el.addEventListener(${JSON.stringify(node.event)}, function(event){\n${indent(body)}\n}); });`;
      }
      case 'PreventDefault': return `if (typeof event !== 'undefined' && event && event.preventDefault) event.preventDefault();`;
      case 'RawJS': return node.code;

      case 'DOMSetText': return `${allTargets(node.target)}.forEach(function(__el){ __el[${JSON.stringify(node.property || 'textContent')}] = ${node.expression}; });`;
      case 'DOMSetHTML': return `${allTargets(node.target)}.forEach(function(__el){ __el.innerHTML = ${node.expression}; });`;
      case 'DOMSetProp': return `${allTargets(node.target)}.forEach(function(__el){ __el[${JSON.stringify(node.property)}] = ${node.expression}; });`;
      case 'DOMStyle': return `${allTargets(node.target)}.forEach(function(__el){ __el.style[${JSON.stringify(node.property)}] = ${node.expression}; });`;
      case 'DOMCSSVar': return `${allTargets(node.target)}.forEach(function(__el){ __el.style.setProperty(${JSON.stringify(node.property)}, ${node.expression}); });`;
      case 'DOMVisibility': return `${allTargets(node.target)}.forEach(function(__el){ ${visibilityCode(node.action)} });`;
      case 'DOMClass': return `${allTargets(node.target)}.forEach(function(__el){ __el.classList.${node.action === 'add' ? 'add' : node.action === 'remove' ? 'remove' : 'toggle'}(${node.className}); });`;
      case 'DOMRemove': return `${allTargets(node.target)}.forEach(function(__el){ __el.remove(); });`;
      case 'DOMClear': return `${allTargets(node.target)}.forEach(function(__el){ __el.replaceChildren(); });`;
      case 'DOMAppend': return `appendEasyJS(${targetCode(node.parent)}, ${targetCode(node.child)});`;
      case 'DOMPrepend': return `appendEasyJS(${targetCode(node.parent)}, ${targetCode(node.child)}, true);`;
      case 'DOMRemoveChild': return `removeEasyJSChild(${targetCode(node.parent)}, ${targetCode(node.child)});`;
      case 'DOMSetAttribute': return `${allTargets(node.target)}.forEach(function(__el){ __el.setAttribute(${JSON.stringify(node.attribute)}, ${node.expression}); });`;
      case 'DOMRemoveAttribute': return `${allTargets(node.target)}.forEach(function(__el){ __el.removeAttribute(${JSON.stringify(node.attribute)}); });`;
      case 'DOMSetData': return `${allTargets(node.target)}.forEach(function(__el){ __el.dataset[${JSON.stringify(node.name)}] = ${node.expression}; });`;
      case 'DOMGetData': return `${this.declaration(node.name)}${node.name} = ${targetCode(node.target)}?.dataset?.[${JSON.stringify(node.key)}];`;
      case 'RawSetTarget': return `${targetCode(node.target)} = ${node.expression};`;
      case 'GetAttribute': return `${this.declaration(node.name)}${node.name} = ${targetCode(node.target)}?.getAttribute(${JSON.stringify(node.attribute)});`;
      case 'DOMGetProp': return `${this.declaration(node.name)}${node.name} = ${targetCode(node.target)}?.[${JSON.stringify(node.property)}];`;
      case 'DOMGetChildren': return `${this.declaration(node.name)}${node.name} = [...(${targetCode(node.target)}?.children || [])];`;
      case 'DOMGetChild': return `${this.declaration(node.name)}${node.name} = ${targetCode(node.target)}?.${node.which === 'first' ? 'firstElementChild' : 'lastElementChild'};`;
      case 'DOMGetRelation': {
        const prop = node.relation === 'parent' ? 'parentElement' : node.relation === 'next sibling' ? 'nextElementSibling' : 'previousElementSibling';
        return `${this.declaration(node.name)}${node.name} = ${targetCode(node.target)}?.${prop};`;
      }
      case 'DOMValidity': return `${this.declaration(node.name)}${node.name} = easyJSIsValid(${targetCode(node.target)});`;
      case 'DOMFormData': return `${this.declaration(node.name)}${node.name} = easyJSFormData(${targetCode(node.target)});`;
      case 'DOMValidate': return `${targetCode(node.target)}?.reportValidity?.();`;
      case 'DOMAction': return `${allTargets(node.target)}.forEach(function(__el){ if (__el && typeof __el[${JSON.stringify(node.action)}] === 'function') __el[${JSON.stringify(node.action)}](); });`;
      case 'GetElement': return `${this.declaration(node.name)}${node.name} = getEasyJSElement(${targetCode(node.target)});`;
      case 'GetElements': return `${this.declaration(node.name)}${node.name} = getEasyJSElements(${targetCode(node.target)});`;
      case 'FindElement': return `${this.declaration(node.name || '__simplijsFound')}${node.name || '__simplijsFound'} = getEasyJSElement(${targetCode(node.selector)}, ${node.inside ? targetCode(node.inside) : 'undefined'});`;
      case 'FindElements': return `${this.declaration(node.name || '__simplijsFoundAll')}${node.name || '__simplijsFoundAll'} = getEasyJSElements(${targetCode(node.selector)}, ${node.inside ? targetCode(node.inside) : 'undefined'});`;
      case 'CreateElement': return `${this.declaration(node.name)}${node.name} = document.createElement(${JSON.stringify(node.tag)});`;
      case 'AddHTML': return `${allTargets(node.target)}.forEach(function(__el){ __el.insertAdjacentHTML('beforeend', \`${transformInterpolations(node.template)}\`); });`;

      case 'FetchJSON': return `${this.declaration(node.name)}${node.name} = await fetch(${node.url}).then(function(__r){ if(!__r.ok) throw new Error('Request failed: ' + __r.status); return __r.json(); });`;
      case 'PostJSON': {
        const object = `{${node.body.map(item => `${JSON.stringify(item.key)}: ${item.value}`).join(', ')}}`;
        return `${this.declaration(node.name)}${node.name} = await fetch(${node.url}, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(${object}) }).then(function(__r){ if(!__r.ok) throw new Error('Request failed: ' + __r.status); return __r.json(); });`;
      }

      case 'Save': return `easyJSSave(${node.storage}, ${JSON.stringify(node.key)}, ${node.expression});`;
      case 'Load': return `${this.declaration(node.name)}${node.name} = easyJSReadStorage(${node.storage}, ${JSON.stringify(node.key)});`;
      case 'LoadRaw': return `${this.declaration(node.name)}${node.name} = ${node.storage}.getItem(${JSON.stringify(node.key)});`;
      case 'StorageKeys': return `${this.declaration(node.name)}${node.name} = easyJSStorageKeys(${node.storage});`;
      case 'StorageLength': return `${this.declaration(node.name)}${node.name} = ${node.storage}.length;`;
      case 'DeleteSaved': return `${node.storage}.removeItem(${JSON.stringify(node.key)});`;
      case 'StorageArrayAdd': return `easyJSUpdateStoredValue(${node.storage}, ${JSON.stringify(node.key)}, function(__value){
  if (!Array.isArray(__value)) throw new Error('The saved value "' + ${JSON.stringify(node.key)} + '" is not an array.');
  __value.push(${node.expression});
  return __value;
});`;
      case 'StorageArrayRemoveAt': return `easyJSUpdateStoredValue(${node.storage}, ${JSON.stringify(node.key)}, function(__value){
  if (!Array.isArray(__value)) throw new Error('The saved value "' + ${JSON.stringify(node.key)} + '" is not an array.');
  __value.splice(Number(${node.index}) - 1, 1);
  return __value;
});`;
      case 'StorageArraySetItem': return `easyJSUpdateStoredValue(${node.storage}, ${JSON.stringify(node.key)}, function(__value){
  if (!Array.isArray(__value)) throw new Error('The saved value "' + ${JSON.stringify(node.key)} + '" is not an array.');
  __value[Number(${node.index}) - 1] = ${node.expression};
  return __value;
});`;
      case 'StorageArraySetProperty': return `easyJSUpdateStoredValue(${node.storage}, ${JSON.stringify(node.key)}, function(__value){
  if (!Array.isArray(__value)) throw new Error('The saved value "' + ${JSON.stringify(node.key)} + '" is not an array.');
  const __item = __value[Number(${node.index}) - 1];
  if (!__item || typeof __item !== 'object') throw new Error('That saved array item is not an object.');
  __item[${JSON.stringify(node.property)}] = ${node.expression};
  return __value;
});`;
      case 'StorageObjectSetProperty': return `easyJSUpdateStoredValue(${node.storage}, ${JSON.stringify(node.key)}, function(__value){
  if (!__value || typeof __value !== 'object' || Array.isArray(__value)) throw new Error('The saved value "' + ${JSON.stringify(node.key)} + '" is not an object.');
  __value[${JSON.stringify(node.property)}] = ${node.expression};
  return __value;
});`;
      case 'StorageObjectDeleteProperty': return `easyJSUpdateStoredValue(${node.storage}, ${JSON.stringify(node.key)}, function(__value){
  if (!__value || typeof __value !== 'object' || Array.isArray(__value)) throw new Error('The saved value "' + ${JSON.stringify(node.key)} + '" is not an object.');
  delete __value[${JSON.stringify(node.property)}];
  return __value;
});`;
      case 'StorageObjectGetProperty': return `${this.declaration(node.name)}${node.name} = easyJSReadStorage(${node.storage}, ${JSON.stringify(node.key)})?.[${JSON.stringify(node.property)}];`;
      case 'ClearSaved': return `${node.storage}.clear();`;
      


      default: throw new Error(`Unknown SimpliJS node: ${node.type}`);
    }
  }
}

function delayExpression(value, unit) {
  const multiplier = {
    ms: 1, milliseconds: 1,
    s: 1000, second: 1000, seconds: 1000,
    m: 60000, minute: 60000, minutes: 60000,
    h: 3600000, hour: 3600000, hours: 3600000
  }[String(unit).toLowerCase()] || 1000;
  return `(Number(${value}) * ${multiplier})`;
}

function indent(value) {
  if (!value) return '  ';
  return value.split('\n').map(line => line ? `  ${line}` : line).join('\n');
}
function op(operation) { return ({ increase: '+', decrease: '-', multiply: '*', divide: '/' })[operation] || '+'; }
function methodName(method) {
  const map = {
    'index of': 'indexOf', indexof: 'indexOf', includes: 'includes', splice: 'splice', slice: 'slice', join: 'join',
    reverse: 'reverse', sort: 'sort', pop: 'pop', shift: 'shift', unshift: 'unshift', at: 'at',
    'find index': 'findIndex', findindex: 'findIndex'
  };
  return map[method] || method;
}
function compareCondition(condition) {
  let c = condition.trim();
  const replacements = [
    [/^saved\s+(["'].*?["'])\s+from\s+localstroage\s+exists$/i, 'easyJSHasStorage(localStorage, $1)'],
    [/^saved\s+(["'].*?["'])\s+from\s+localstorage\s+exists$/i, 'easyJSHasStorage(localStorage, $1)'],
    [/^saved\s+(["'].*?["'])\s+from\s+sessionstorage\s+exists$/i, 'easyJSHasStorage(sessionStorage, $1)'],
    [/^saved\s+(["'].*?["'])\s+exists$/i, 'easyJSHasStorage(localStorage, $1)'],
    [/^saved\s+(["'].*?["'])\s+exists\s+in\s+this\s+session$/i, 'easyJSHasStorage(sessionStorage, $1)'],
    [/\bis\s+greater\s+than\s+or\s+equal\s+to\b/gi, '>='],
    [/\bis\s+less\s+than\s+or\s+equal\s+to\b/gi, '<='],
    [/\bis\s+greater\s+than\b/gi, '>'],
    [/\bis\s+less\s+than\b/gi, '<'],
    [/\bis\s+not\s+equal\s+to\b/gi, '!=='],
    [/\bis\s+equal\s+to\b/gi, '===']
  ];
  for (const [pattern, replacement] of replacements) c = c.replace(pattern, replacement);
  return c;
}
function targetCode(target) { return target.type === 'selector' ? `getEasyJSElement(${JSON.stringify(target.value)})` : target.value; }
function allTargets(target) { return target.type === 'selector' ? `getEasyJSElements(${JSON.stringify(target.value)})` : `easyJSNormalizeTargets(${target.value})`; }
function eventTargets(target) { return `easyJSEventTargets(${target})`; }
function visibilityCode(action) {
  if (action === 'show') return `__el.hidden = false; __el.style.removeProperty('display');`;
  if (action === 'hide') return `__el.hidden = true;`;
  return `__el.hidden = !__el.hidden;`;
}


// ---- src/compiler.js ----

function compile(source) {
  const ast = parse(source);
  const generator = new CodeGenerator();
  return generator.generate(ast);
}

function inspect(source) {
  return parse(source);
}


// ---- src/browser.js ----

const VERSION = '0.5.0';

const COUNTRY_TIMEZONES = {
  pakistan: 'Asia/Karachi', pk: 'Asia/Karachi', karachi: 'Asia/Karachi',
  japan: 'Asia/Tokyo', jp: 'Asia/Tokyo', tokyo: 'Asia/Tokyo',
  'south korea': 'Asia/Seoul', korea: 'Asia/Seoul', kr: 'Asia/Seoul', seoul: 'Asia/Seoul',
  china: 'Asia/Shanghai', cn: 'Asia/Shanghai', shanghai: 'Asia/Shanghai',
  india: 'Asia/Kolkata', in: 'Asia/Kolkata', mumbai: 'Asia/Kolkata', delhi: 'Asia/Kolkata',
  bangladesh: 'Asia/Dhaka', bd: 'Asia/Dhaka', dhaka: 'Asia/Dhaka',
  nepal: 'Asia/Kathmandu', np: 'Asia/Kathmandu', kathmandu: 'Asia/Kathmandu',
  'united arab emirates': 'Asia/Dubai', uae: 'Asia/Dubai', ae: 'Asia/Dubai', dubai: 'Asia/Dubai',
  'saudi arabia': 'Asia/Riyadh', saudi: 'Asia/Riyadh', sa: 'Asia/Riyadh', riyadh: 'Asia/Riyadh',
  qatar: 'Asia/Qatar', qa: 'Asia/Qatar', doha: 'Asia/Qatar',
  oman: 'Asia/Muscat', om: 'Asia/Muscat', muscat: 'Asia/Muscat',
  turkey: 'Europe/Istanbul', tr: 'Europe/Istanbul', istanbul: 'Europe/Istanbul',
  'united kingdom': 'Europe/London', uk: 'Europe/London', britain: 'Europe/London', london: 'Europe/London',
  ireland: 'Europe/Dublin', ie: 'Europe/Dublin', dublin: 'Europe/Dublin',
  france: 'Europe/Paris', fr: 'Europe/Paris', paris: 'Europe/Paris',
  germany: 'Europe/Berlin', de: 'Europe/Berlin', berlin: 'Europe/Berlin',
  italy: 'Europe/Rome', it: 'Europe/Rome', rome: 'Europe/Rome',
  spain: 'Europe/Madrid', es: 'Europe/Madrid', madrid: 'Europe/Madrid',
  portugal: 'Europe/Lisbon', pt: 'Europe/Lisbon', lisbon: 'Europe/Lisbon',
  netherlands: 'Europe/Amsterdam', holland: 'Europe/Amsterdam', nl: 'Europe/Amsterdam', amsterdam: 'Europe/Amsterdam',
  switzerland: 'Europe/Zurich', ch: 'Europe/Zurich', zurich: 'Europe/Zurich',
  austria: 'Europe/Vienna', at: 'Europe/Vienna', vienna: 'Europe/Vienna',
  sweden: 'Europe/Stockholm', se: 'Europe/Stockholm', stockholm: 'Europe/Stockholm',
  norway: 'Europe/Oslo', no: 'Europe/Oslo', oslo: 'Europe/Oslo',
  denmark: 'Europe/Copenhagen', dk: 'Europe/Copenhagen', copenhagen: 'Europe/Copenhagen',
  finland: 'Europe/Helsinki', fi: 'Europe/Helsinki', helsinki: 'Europe/Helsinki',
  poland: 'Europe/Warsaw', pl: 'Europe/Warsaw', warsaw: 'Europe/Warsaw',
  ukraine: 'Europe/Kyiv', ua: 'Europe/Kyiv', kyiv: 'Europe/Kyiv', kiev: 'Europe/Kyiv',
  russia: 'Europe/Moscow', ru: 'Europe/Moscow', moscow: 'Europe/Moscow',
  egypt: 'Africa/Cairo', eg: 'Africa/Cairo', cairo: 'Africa/Cairo',
  nigeria: 'Africa/Lagos', ng: 'Africa/Lagos', lagos: 'Africa/Lagos',
  kenya: 'Africa/Nairobi', ke: 'Africa/Nairobi', nairobi: 'Africa/Nairobi',
  'south africa': 'Africa/Johannesburg', za: 'Africa/Johannesburg', johannesburg: 'Africa/Johannesburg',
  morocco: 'Africa/Casablanca', ma: 'Africa/Casablanca', casablanca: 'Africa/Casablanca',
  ghana: 'Africa/Accra', gh: 'Africa/Accra', accra: 'Africa/Accra',
  'united states': 'America/New_York', usa: 'America/New_York', us: 'America/New_York', 'new york': 'America/New_York',
  'los angeles': 'America/Los_Angeles', california: 'America/Los_Angeles',
  'chicago': 'America/Chicago',
  'denver': 'America/Denver',
  canada: 'America/Toronto', ca: 'America/Toronto', toronto: 'America/Toronto',
  mexico: 'America/Mexico_City', mx: 'America/Mexico_City', 'mexico city': 'America/Mexico_City',
  brazil: 'America/Sao_Paulo', br: 'America/Sao_Paulo', 'sao paulo': 'America/Sao_Paulo',
  argentina: 'America/Argentina/Buenos_Aires', ar: 'America/Argentina/Buenos_Aires', 'buenos aires': 'America/Argentina/Buenos_Aires',
  chile: 'America/Santiago', cl: 'America/Santiago', santiago: 'America/Santiago',
  colombia: 'America/Bogota', co: 'America/Bogota', bogota: 'America/Bogota',
  australia: 'Australia/Sydney', au: 'Australia/Sydney', sydney: 'Australia/Sydney',
  'new zealand': 'Pacific/Auckland', nz: 'Pacific/Auckland', auckland: 'Pacific/Auckland',
  singapore: 'Asia/Singapore', sg: 'Asia/Singapore',
  malaysia: 'Asia/Kuala_Lumpur', my: 'Asia/Kuala_Lumpur', 'kuala lumpur': 'Asia/Kuala_Lumpur',
  indonesia: 'Asia/Jakarta', id: 'Asia/Jakarta', jakarta: 'Asia/Jakarta',
  thailand: 'Asia/Bangkok', th: 'Asia/Bangkok', bangkok: 'Asia/Bangkok',
  vietnam: 'Asia/Ho_Chi_Minh', vn: 'Asia/Ho_Chi_Minh', 'ho chi minh': 'Asia/Ho_Chi_Minh',
  philippines: 'Asia/Manila', ph: 'Asia/Manila', manila: 'Asia/Manila',
  israel: 'Asia/Jerusalem', il: 'Asia/Jerusalem', jerusalem: 'Asia/Jerusalem',
  greece: 'Europe/Athens', gr: 'Europe/Athens', athens: 'Europe/Athens',
  iceland: 'Atlantic/Reykjavik', is: 'Atlantic/Reykjavik', reykjavik: 'Atlantic/Reykjavik'
};

function warn(message) {
  console.warn(`[SimpliJS warning] ${message}`);
}

function resolveElement(value, quiet = false) {
  if (value == null) return null;
  if (typeof Element !== 'undefined' && value instanceof Element) return value;
  if (typeof Document !== 'undefined' && value instanceof Document) return value;
  if (typeof Window !== 'undefined' && value instanceof Window) return value;
  if (typeof value === 'string') {
    try { return document.querySelector(value); }
    catch { if (!quiet) warn(`The selector "${value}" is not valid.`); return null; }
  }
  return value;
}

function resolveElements(value, quiet = false) {
  if (value == null) return [];
  if (typeof value === 'string') {
    try { return [...document.querySelectorAll(value)]; }
    catch { if (!quiet) warn(`The selector "${value}" is not valid.`); return []; }
  }
  if (typeof Element !== 'undefined' && value instanceof Element) return [value];
  if (typeof NodeList !== 'undefined' && value instanceof NodeList) return [...value];
  if (Array.isArray(value)) return value;
  return value ? [value] : [];
}

function resolveTarget(value) {
  if (typeof value === 'string') return resolveElement(value);
  return value;
}

function getEasyJSElement(value, inside) {
  const root = resolveTarget(inside) || document;
  if (typeof value === 'string') {
    try {
      const result = root.querySelector(value);
      if (!result) {
        const friendly = value.startsWith('#') && /^[A-Za-z_][\w-]*$/.test(value.slice(1))
          ? `I couldn't find the element with id ${value.slice(1)}. Check that your HTML contains id=\"${value.slice(1)}\".`
          : `I couldn't find an element matching \"${value}\". Check that the selector matches an element in your page.`;
        warn(friendly);
      }
      return result;
    } catch {
      warn(`The selector "${value}" is not valid.`);
      return null;
    }
  }
  return resolveElement(value);
}

function getEasyJSElements(value, inside) {
  const root = resolveTarget(inside) || document;
  if (typeof value === 'string') {
    try { return [...root.querySelectorAll(value)]; }
    catch { warn(`The selector "${value}" is not valid.`); return []; }
  }
  return resolveElements(value, true);
}

function getEasyJSEventTargets(value) {
  const resolved = resolveElements(value, true);
  if (resolved.length) return resolved;
  if (value !== document && value !== window) warn(`I couldn't attach the event because no element matched the target.`);
  return [];
}
function easyJSEventTargets(value) { return getEasyJSEventTargets(value); }
function normalizeTargets(value) { return resolveElements(value, true); }

function appendEasyJS(parent, child, before = false) {
  const p = resolveElement(parent);
  if (!p) return;
  if (typeof Node !== 'undefined' && child instanceof Node) {
    if (before) p.insertBefore(child, p.firstChild); else p.appendChild(child);
  } else if (Array.isArray(child)) {
    for (const c of child) if (typeof Node !== 'undefined' && c instanceof Node) {
      if (before) p.insertBefore(c, p.firstChild); else p.appendChild(c);
    }
  }
}

function removeEasyJSChild(parent, child) {
  const p = resolveElement(parent);
  const c = resolveElement(child);
  if (p && c && c.parentNode === p) p.removeChild(c);
}

function easyJSReadStorage(storage, key) {
  const raw = storage.getItem(key);
  if (raw == null) return null;
  try { return JSON.parse(raw); } catch { return raw; }
}
function easyJSHasStorage(storage, key) { return storage.getItem(key) !== null; }
function easyJSStorageKeys(storage) {
  const keys = [];
  for (let i = 0; i < storage.length; i += 1) {
    const key = storage.key(i);
    if (key !== null) keys.push(key);
  }
  return keys;
}

function easyJSSave(storage, key, value) {
  try { storage.setItem(key, JSON.stringify(value)); }
  catch (error) { warn(`I couldn't save "${key}". ${error?.message || 'The browser storage may be full or unavailable.'}`); }
}

function easyJSUpdateStoredValue(storage, key, updater) {
  const current = easyJSReadStorage(storage, key);
  if (current === null && !easyJSHasStorage(storage, key)) {
    warn(`I couldn't update "${key}" because nothing is saved there yet.`);
    return null;
  }
  try {
    const next = updater(current);
    easyJSSave(storage, key, next);
    return next;
  } catch (error) {
    warn(`I couldn't update "${key}". ${error?.message || 'Check the saved value and try again.'}`);
    return current;
  }
}

function ask(message, defaultValue = '') { return window.prompt(String(message), String(defaultValue)); }
function askYesNo(message, defaultValue = false) {
  return window.confirm(String(message));
}

function wait(seconds) {
  const ms = Math.max(0, Number(seconds) * 1000);
  return new Promise(resolve => setTimeout(resolve, ms));
}

function random() { return Math.random(); }
function randomBetween(minimum, maximum) {
  let min = Number(minimum);
  let max = Number(maximum);
  if (!Number.isFinite(min) || !Number.isFinite(max)) return NaN;
  if (min > max) [min, max] = [max, min];
  min = Math.ceil(min);
  max = Math.floor(max);
  if (max < min) return min;
  return Math.floor(Math.random() * (max - min + 1)) + min;
}
function round(value) { return Math.round(Number(value)); }
function roundUp(value) { return Math.ceil(Number(value)); }
function roundDown(value) { return Math.floor(Number(value)); }
function absolute(value) { return Math.abs(Number(value)); }
function power(value, exponent) { return Math.pow(Number(value), Number(exponent)); }
function squareRoot(value) { return Math.sqrt(Number(value)); }
function min(...values) { return Math.min(...values.map(Number)); }
function max(...values) { return Math.max(...values.map(Number)); }
function pi() { return Math.PI; }

function now() { return new Date(); }
function today() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function timeNow() {
  return new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).format(new Date());
}
function currentYear() { return new Date().getFullYear(); }

function resolveTimeZone(countryOrZone) {
  const raw = String(countryOrZone ?? '').trim();
  const key = raw.toLowerCase();
  const mapped = COUNTRY_TIMEZONES[key] || raw;
  if (!mapped) return Intl.DateTimeFormat().resolvedOptions().timeZone;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: mapped }).format();
    return mapped;
  } catch {
    warn(`I don't know the time zone "${raw}". Try a country name like "Japan" or an IANA zone like "Asia/Tokyo". Using your local time zone instead.`);
    return Intl.DateTimeFormat().resolvedOptions().timeZone;
  }
}
function dateIn(countryOrZone) {
  return new Intl.DateTimeFormat(undefined, { timeZone: resolveTimeZone(countryOrZone), year: 'numeric', month: 'long', day: 'numeric' }).format(new Date());
}
function timeIn(countryOrZone) {
  return new Intl.DateTimeFormat(undefined, { timeZone: resolveTimeZone(countryOrZone), hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).format(new Date());
}
function dateTimeIn(countryOrZone) {
  return new Intl.DateTimeFormat(undefined, { timeZone: resolveTimeZone(countryOrZone), dateStyle: 'medium', timeStyle: 'medium' }).format(new Date());
}

function easyJSIsValid(value) {
  const element = resolveElement(value, true);
  return !!(element && typeof element.checkValidity === 'function' && element.checkValidity());
}

function easyJSFormData(value) {
  const form = resolveElement(value, true);
  if (!form) return {};
  const data = {};
  try {
    const entries = new FormData(form).entries();
    for (const [key, entryValue] of entries) {
      if (Object.prototype.hasOwnProperty.call(data, key)) data[key] = Array.isArray(data[key]) ? [...data[key], entryValue] : [data[key], entryValue];
      else data[key] = entryValue;
    }
  } catch (error) { warn(`I couldn't read that form. ${error?.message || ''}`.trim()); }
  return data;
}

function execute(code, nonce) {
  const script = document.createElement('script');
  script.type = 'text/javascript';
  if (nonce) script.nonce = nonce;
  script.textContent = `const {getEasyJSElement,getEasyJSElements,easyJSEventTargets,easyJSNormalizeTargets,appendEasyJS,removeEasyJSChild,easyJSReadStorage,easyJSHasStorage,easyJSStorageKeys,easyJSSave,easyJSUpdateStoredValue,ask,askYesNo,wait,random,randomBetween,round,roundUp,roundDown,absolute,power,squareRoot,min,max,pi,now,today,timeNow,currentYear,dateIn,timeIn,dateTimeIn,easyJSIsValid,easyJSFormData}=globalThis.__simplijsRuntime;\n${code}`;
  (document.head || document.documentElement).appendChild(script);
  script.remove();
}

function findNonce() {
  const scripts = document.querySelectorAll('script[src]');
  for (const script of scripts) {
    if ((script.src || '').includes('simplijs') || (script.src || '').includes('easyjs')) return script.nonce || script.getAttribute('nonce') || '';
  }
  return '';
}

function runDocument(options = {}) {
  const blocks = [...document.querySelectorAll('simplijs, easyjs')];
  if (!blocks.length) return { blocks: 0, code: '' };

  const source = blocks.map(block => {
    if (block.matches('easyjs') && !block.matches('simplijs')) warn('<easyjs> is the old tag name. Use <simplijs> in new code.');
    block.setAttribute('data-simplijs-compiled', 'true');
    block.style.display = 'none';
    return block.innerHTML;
  }).join('\n\n');

  const code = compile(source);
  execute(code, options.nonce ?? findNonce());
  return { blocks: blocks.length, code };
}

function showError(error) {
  console.error('[SimpliJS]', error);
  const root = document.body || document.documentElement;
  if (!root) return;
  const old = document.querySelector('[data-simplijs-error]');
  old?.remove();
  const box = document.createElement('pre');
  box.setAttribute('data-simplijs-error', 'true');
  box.style.cssText = 'position:fixed;left:12px;right:12px;bottom:12px;z-index:2147483647;max-height:45vh;overflow:auto;padding:16px 18px;border-radius:12px;background:#18120f;color:#ffe1d3;border:1px solid #5b2b22;box-shadow:0 16px 50px rgba(0,0,0,.35);font:14px/1.55 ui-monospace,SFMono-Regular,Consolas,monospace;white-space:pre-wrap;';
  box.textContent = `SimpliJS found a problem:\n\n${error?.message || error}`;
  root.appendChild(box);
}

function boot() {
  try { runDocument(); }
  catch (error) { showError(error); }
}

globalThis.SimpliJS = {
  version: VERSION,
  compile,
  inspect,
  run(source) {
    const code = compile(source);
    execute(code, findNonce());
    return code;
  },
  compileDocument: runDocument,
  helpers: { ask, askYesNo, wait, random, randomBetween, round, roundUp, roundDown, absolute, power, squareRoot, min, max, pi, now, today, timeNow, currentYear, dateIn, timeIn, dateTimeIn }
};
// Backwards-compatible alias for projects started under the old name.
globalThis.EasyJS = globalThis.SimpliJS;

globalThis.__simplijsRuntime = {
  getEasyJSElement,
  getEasyJSElements,
  easyJSEventTargets,
  easyJSNormalizeTargets: normalizeTargets,
  appendEasyJS,
  removeEasyJSChild,
  easyJSReadStorage,
  easyJSHasStorage,
  easyJSStorageKeys,
  easyJSSave,
  easyJSUpdateStoredValue,
  ask,
  askYesNo,
  wait,
  random,
  randomBetween,
  round,
  roundUp,
  roundDown,
  absolute,
  power,
  squareRoot,
  min,
  max,
  pi,
  now,
  today,
  timeNow,
  currentYear,
  dateIn,
  timeIn,
  dateTimeIn,
  easyJSIsValid,
  easyJSFormData
};
// Old internal name kept so generated bundles from earlier releases remain easier to inspect.
globalThis.__easyjsRuntime = globalThis.__simplijsRuntime;

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true });
else boot();

})();
