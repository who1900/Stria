import { test } from 'node:test';
import assert from 'node:assert/strict';
import { noteColor, noteSize, placeNote, stripe } from '../apps/web/src/canvas-notes.js';
import { noteColors } from '../packages/core/types.js';

test('legacy notes have distinct stripes and an explicit color survives a type change', () => {
  const legacy = (['Observation', 'Model estimate', 'Hypothesis'] as const).map(
    (kind) => stripe[noteColor({ kind })],
  );
  assert.equal(new Set(legacy).size, 3);
  for (const color of noteColors) {
    assert.equal(noteColor({ kind: 'Hypothesis', color }), color);
    assert.match(stripe[color], /^#[0-9a-f]{6}$/i);
  }
});

test('placement respects a nearby anchor and avoids covering an existing note', () => {
  const view = { x: -600, y: -400, width: 1200, height: 800 };
  const target = { x: -100, y: 30 };
  const first = placeNote(view, [], target);
  assert.equal(first.x, target.x);
  assert.equal(first.y, target.y);
  const second = placeNote(view, [first], target);
  assert.ok(
    Math.abs(second.x - first.x) >= first.width || Math.abs(second.y - first.y) >= first.height,
  );
  assert.ok(second.x >= view.x && second.x + second.width <= view.x + view.width);
  assert.ok(second.y >= view.y && second.y + second.height <= view.y + view.height);
});

test('a full viewport gets a new position outside the occupied area and resizing stays within storage limits', () => {
  const view = { x: 0, y: 0, width: 230, height: 110 };
  assert.ok(placeNote(view, [view]).x >= view.width);
  assert.deepEqual(noteSize(-100, 5000), { width: 140, height: 1400 });
  assert.deepEqual(noteSize(2000, -5), { width: 1200, height: 70 });
});
