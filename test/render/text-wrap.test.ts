import test from 'node:test';
import assert from 'node:assert/strict';
import { wrapTextLines } from '../../src/render/text-wrap.ts';

const byLength = (text: string): number => text.length;

test('TEXT-10: wraps at the last word boundary that fits', () => {
  assert.deepEqual(wrapTextLines(['one two three'], 9, byLength), ['one two', 'three']);
  assert.deepEqual(wrapTextLines(['alpha beta gamma'], 8, byLength), ['alpha', 'beta', 'gamma']);
});

test('TEXT-10: a line exactly at the width is not wrapped', () => {
  assert.deepEqual(wrapTextLines(['abcd'], 4, byLength), ['abcd']);
});

test('TEXT-10: a token wider than the width breaks between code points', () => {
  assert.deepEqual(wrapTextLines(['abcdefghij'], 4, byLength), ['abcd', 'efgh', 'ij']);
});

test('TEXT-10: explicit line breaks and empty lines stay separate', () => {
  assert.deepEqual(wrapTextLines(['short', '', 'longer than width'], 8, byLength), [
    'short',
    '',
    'longer',
    'than',
    'width',
  ]);
});

test('TEXT-10: a line that already fits is returned untouched', () => {
  assert.deepEqual(wrapTextLines(['  a  b  '], 100, byLength), ['  a  b  ']);
});

test('TEXT-10: a non-positive or non-finite width disables wrapping', () => {
  const lines = ['one two three'];
  for (const width of [0, -10, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.deepEqual(wrapTextLines(lines, width, byLength), lines);
  }
});

test('TEXT-10: wrapping never splits a surrogate pair', () => {
  assert.deepEqual(wrapTextLines(['😀😀😀😀'], 4, byLength), ['😀😀', '😀😀']);
  const narrow = wrapTextLines(['😀'], 1, byLength);
  assert.deepEqual(narrow, ['😀']);
  assert.equal(narrow.join(''), '😀');
});
