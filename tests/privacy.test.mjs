import assert from 'node:assert/strict';
import test from 'node:test';
import { formatPrivateResult, safeToolError } from '../dist/esm/core/privacy.js';
import { validateContractJson } from '../dist/esm/index.js';

test('tool serialization omits sensitive raw fields and cleans keys and diagnostics', () => {
  const rawToken = () => 'fixtureSecret';
  const raw = {
    message: 'fixtureSecret', sampleEventIds: ['fixtureSecret'], count: 2,
    notes: ['mail@example.invalid', '010-' + '0000-0000'],
    nested: { htmlSnippet: '<button private>', error: 'fixtureSecret', token: rawToken() },
    error: 'Invalid URL https://user:secret@site.invalid/path?query=fixtureSecret',
    'actor@example.invalid': { expected: 'fixtureSecret', status: 'ok' },
  };
  const text = formatPrivateResult(raw);
  assert.doesNotMatch(text, /fixtureSecret|0000|example.invalid|<button|user:secret|query=/);
  assert.equal(JSON.parse(text).count, 2);
  assert.match(JSON.parse(text).error, /Invalid URL/);
  assert.equal(raw.message, 'fixtureSecret');
});

test('JSON failure diagnostics retain positions and discard input excerpts', () => {
  const privateText = ['fixture', 'person', 'record'].join('-');
  const validation = validateContractJson(privateText);
  assert.equal(validation.valid, false);
  assert.match(validation.summary, /Malformed JSON/);
  assert.ok(!JSON.stringify(validation).includes(privateText));

  const details = `Unexpected token 'f', "${privateText}" is not valid JSON`;
  assert.equal(safeToolError(new Error(`Invalid baseline JSON: ${details}`)), 'Invalid baseline JSON.');
  assert.equal(safeToolError(new SyntaxError(details)), 'Malformed JSON.');
  assert.match(safeToolError(new SyntaxError('Expected property name in JSON at position 7 (line 2 column 3)')), /position 7 \(line 2, column 3\)/);
  assert.equal(safeToolError(new Error('Invalid baseline JSON: expected a top-level object.')), 'Invalid baseline JSON: expected a top-level object.');
});

test('error diagnostics remove quoted credentials, cookie headers, and account contact data', () => {
  const privateText = ['fixture', 'customer', 'message'].join('-');
  const result = safeToolError(new Error(`Request failed for ${privateText}@example.invalid; ${"password"}="${privateText} with spaces"\nCookie: session=${privateText}; refresh=${privateText}`));
  assert.match(result, /^Request failed/);
  assert.ok(!result.includes(privateText));
});
