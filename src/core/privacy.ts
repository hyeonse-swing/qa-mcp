// Serialize only the diagnostics a client needs. Never modify the local source artifact.
const privateField = /^(?:payload|cookies?|headers?|requestBody|responseBody|body|authorization|password|passwd|token|secret|accessToken|sessionId|apiKey|phone|email|address|memberId|customerId|userId|orderId|htmlSnippet|failureSummary|stack|screenshot|video|clips|inlineText|expected|actual|detail|details|message|title|questions?|memo|sampleEventIds|target)$/i;
const structuralSelector = /^:root(?: > :nth-child\(\d+\))*$/;
const privateRouteParent = /^(?:orders?|members?|users?|customers?|accounts?|sessions?|profiles?|tokens?|reset-password)$/i;
const jsonParserMessage = /^(?:Unexpected (?:token|identifier|number|string|end of JSON input|non-whitespace character)|Expected (?:property name|double-quoted property name|.*? in JSON)|No number after minus sign|Unterminated string in JSON|Bad (?:control character|Unicode escape|escaped character) in JSON)/i;

export function malformedJsonMessage(error: unknown, label = 'Malformed JSON'): string {
  const message = error instanceof Error ? error.message : '';
  const position = /\bat position (\d{1,10})(?: \(line (\d{1,10}) column (\d{1,10})\))?\.?$/.exec(message);
  if (position) {
    const [, offset, line, column] = position;
    return `${label} at position ${offset}${line ? ` (line ${line}, column ${column})` : ''}.`;
  }
  return /^(?:Unexpected end of JSON input|Unterminated string in JSON)/.test(message)
    ? `${label}: JSON input ended before the document was complete.`
    : `${label}.`;
}

function cleanDiagnostic(message: string): string {
  const prefixed = /^(Invalid (?:perf-median )?(?:report|baseline|budget) JSON|Malformed JSON|Invalid JSON in suite file):\s*([\s\S]*)$/i.exec(message);
  const detail = prefixed?.[2] ?? message;
  if (jsonParserMessage.test(detail) || /\bis not valid JSON\s*$/i.test(detail)) {
    return malformedJsonMessage(new Error(detail), prefixed?.[1]);
  }
  return cleanText(message);
}

export function safeToolError(error: unknown): string {
  return error instanceof SyntaxError
    ? malformedJsonMessage(error)
    : cleanDiagnostic(error instanceof Error ? error.message : 'The tool failed.');
}

function reportPath(path: string): string {
  if (!path.startsWith('/')) return '[redacted-path]';
  const segments = path.split(/[?#]/, 1)[0]!.split('/');
  let previous = '';
  return segments.map(segment => {
    let decoded: string;
    try { decoded = decodeURIComponent(segment); } catch { decoded = '%'; }
    const sensitive = privateRouteParent.test(previous)
      || /[@%?#;=\\/\s<>"'`]|\d{5,}|^\d+$|^[\da-f-]{16,}$|^[\w-]{32,}$/i.test(decoded);
    previous = decoded;
    return segment && sensitive ? '[redacted]' : segment;
  }).join('/') || '/';
}

function reportUrl(value: string): string {
  try {
    const url = new URL(value);
    if (url.protocol === 'http:' || url.protocol === 'https:') return url.origin + reportPath(url.pathname);
  } catch { /* Keep malformed URLs out of output. */ }
  return '[redacted-url]';
}

function cleanText(text: string): string {
  return text
    .replace(/\bhttps?:\/\/[^\s"'<>]+/gi, value => {
      try { return new URL(value).origin; } catch { return '[url]'; }
    })
    .replace(/(?<![\w.])(?:(?:[A-Za-z]:[\\/]+|\/)(?:users|home)[\\/]+|\/(?:private\/)?var\/folders\/)[^\s"'<>]+/gi, '[local-path]')
    .replace(/(\/[^\s?#"'<>]*)[?#][^\s"'<>]+/g, '$1')
    .replace(/(\/(?:orders?|members?|users?|customers?|accounts?)\/)[^\s/?#]+/gi, '$1[id]')
    .replace(/\b(?:Bearer|Basic)\s+[\w+/=.~-]+/gi, '[credential]')
    .replace(/\b(?:set-cookie|cookie|authorization)["']?\s*[:=][^\r\n]*/gi, '[credential]')
    .replace(/\b(?:access[_-]?token|refresh[_-]?token|session[_-]?id|token|secret|password|passwd|api[_-]?key)["']?\s*[:=]\s*(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s,;]+)/gi, '[credential]')
    .replace(/\b(?:gh[pousr]_[\w]{32,}|github_pat_[\w]{35,}|npm_[A-Za-z0-9]{32,}|AKIA[A-Z0-9]{16}|xox[baprs]-[\w-]{24,}|sk-(?:proj-)?[\w-]{36,})\b/g, '[credential]')
    .replace(/[^\s@]{1,128}(?:@|%40)[a-z0-9.-]+\.[a-z]{2,}/gi, '[email]')
    .replace(/(?:\+82[-. ]?0?1[016789]|01[016789])[-. ]?\d{3,4}[-. ]?\d{4}|\+\d{1,3}(?:[-. ()]?\d){8,14}/g, '[phone]');
}

function safeEnvironmentWarning(warning: unknown): string {
  if (typeof warning !== 'string') return 'Measurement environment mismatch.';
  const [kind] = warning.split(':', 1);
  if (kind === 'Path mismatch') {
    const paths = /^Path mismatch: baseline="([^"]*)" vs current="([^"]*)"\.$/.exec(warning);
    return paths ? `Path mismatch: baseline="${reportPath(paths[1]!)}" vs current="${reportPath(paths[2]!)}".` : 'Path mismatch.';
  }
  if (/^Preset mismatch: baseline="(?:desktop|mobile)" vs current="(?:desktop|mobile)"\.$/.test(warning)
    || /^CPU core count mismatch: baseline=\d{1,5} vs current=\d{1,5}\.$/.test(warning)
    || /^OS\/Arch mismatch: baseline="(?:linux|darwin|win32|freebsd|openbsd|aix|sunos|android)\/(?:arm64|arm|x64|ia32|loong64|mipsel|ppc64|riscv64|s390x)" vs current="(?:linux|darwin|win32|freebsd|openbsd|aix|sunos|android)\/(?:arm64|arm|x64|ia32|loong64|mipsel|ppc64|riscv64|s390x)"\.$/.test(warning)
    || /^(?:Browser|Lighthouse) version mismatch: baseline="(?:Chrome\/|Chromium\/|HeadlessChrome\/)?\d{1,4}(?:\.\d{1,6}){1,3}" vs current="(?:Chrome\/|Chromium\/|HeadlessChrome\/)?\d{1,4}(?:\.\d{1,6}){1,3}"\.$/.test(warning)) {
    return warning;
  }
  return ['Preset mismatch', 'CPU core count mismatch', 'OS/Arch mismatch', 'Browser version mismatch', 'Lighthouse version mismatch'].includes(kind!)
    ? `${kind}.` : 'Measurement environment mismatch.';
}

export function sanitizeReport<T>(payload: T): T {
  // Copy only at the output boundary. Comparison must still use the original locators and measurements.
  return JSON.parse(JSON.stringify(payload, (key, field: unknown) => {
    if (key === 'target' && Array.isArray(field)) {
      return field.map(item => typeof item === 'string' && structuralSelector.test(item) ? item : '[element]');
    }
    if (key === 'routes' && Array.isArray(field)) return field.map(route => reportPath(String(route)));
    if (key === 'environmentWarnings' && Array.isArray(field)) return field.map(safeEnvironmentWarning);
    if (key === 'htmlSnippet' || key === 'failureSummary') return '';
    if (key === 'reason') return '[omitted]';
    if (privateField.test(key) && key !== 'message' && key !== 'actual' && key !== 'expected') {
      return Array.isArray(field) ? [] : '[omitted]';
    }
    if (typeof field !== 'string') return field;
    if (key === 'path' || key === 'route') return reportPath(field);
    if (key === 'url' || key === 'helpUrl') return reportUrl(field);
    if (key === 'origin') {
      const url = reportUrl(field);
      return url === '[redacted-url]' ? url : new URL(url).origin;
    }
    if (key === 'selector') return structuralSelector.test(field) ? field : '[element]';
    return cleanDiagnostic(field);
  })) as T;
}

export function formatPrivateResult(payload: unknown): string {
  // Normalize plain JSON first so a peer's toJSON cannot skip filtering.
  const parsed: unknown = JSON.parse(JSON.stringify(payload) ?? 'null');
  function visit(value: unknown, depth: number): unknown {
    if (depth > 32) return '[omitted]';
    if (typeof value === 'string') return cleanDiagnostic(value);
    if (!value || typeof value !== 'object') return value;
    if (Array.isArray(value)) return value.map(item => visit(item, depth + 1));
    const result: Record<string, unknown> = Object.create(null);
    for (const [key, field] of Object.entries(value)) {
      const name = cleanText(key);
      if ((key === 'actual' || key === 'expected') && (field === null || typeof field === 'number')) {
        result[name] = field;
      } else if (key === 'target' && Array.isArray(field)) {
        result[name] = field.filter(item => typeof item === 'string' && structuralSelector.test(item));
      } else if (key === 'selector' && typeof field === 'string') {
        result[name] = structuralSelector.test(field) ? field : '[element]';
      } else if (key === 'route' && typeof field === 'string') {
        result[name] = reportPath(field);
      } else if (key === 'routes' && Array.isArray(field)) {
        result[name] = field.map(route => reportPath(String(route)));
      } else if (key === 'environmentWarnings' && Array.isArray(field)) {
        result[name] = field.map(safeEnvironmentWarning);
      } else if (privateField.test(key) || key === 'reason' || (key === 'error' && depth > 0)) {
        result[name] = Array.isArray(field) ? [] : '[omitted]';
      } else {
        result[name] = visit(field, depth + 1);
      }
    }
    return result;
  }
  return JSON.stringify(visit(parsed, 0), null, 2);
}
