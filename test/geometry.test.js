'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { computePlacement } = require('../electron/geometry');

const AREA = { x: 0, y: 0, width: 1_920, height: 1_080 };

function place(overrides) {
  return computePlacement({
    anchorRight: 1_000,
    anchorTop: 100,
    width: 340,
    height: 200,
    workArea: AREA,
    margin: 16,
    minWidth: 164,
    maxWidth: 340,
    minHeight: 38,
    maxHeight: 420,
    ...overrides,
  });
}

test('normal placement pins the right edge and keeps the top fixed', () => {
  const result = place();
  assert.equal(result.width, 340);
  assert.equal(result.x, 660);
  assert.equal(result.right, 1_000);
  assert.equal(result.y, 100);
  assert.equal(result.top, 100);
  assert.equal(result.height, 200);
});

test('left clamp re-anchors the actual right edge', () => {
  const result = place({ anchorRight: 200 });
  assert.equal(result.x, 0);
  assert.equal(result.width, 340);
  assert.equal(result.right, 340);
});

test('right-edge clamp shifts left and reports the visible right', () => {
  const result = place({
    anchorRight: 600,
    workArea: { x: 100, y: 0, width: 400, height: 1_080 },
  });
  assert.equal(result.width, 340);
  assert.equal(result.x, 160);
  assert.equal(result.right, 500);
});

test('top stays fixed while the content height grows', () => {
  const small = place({ height: 38 });
  const large = place({ height: 300 });
  assert.equal(small.y, 100);
  assert.equal(large.y, 100);
  assert.equal(large.height, 300);
});

test('height is capped at maxHeight and the list would scroll', () => {
  const result = place({ height: 1_000 });
  assert.equal(result.y, 100);
  assert.equal(result.height, 420);
});

test('height uses the space below top minus margin', () => {
  const result = place({
    height: 420,
    workArea: { x: 0, y: 0, width: 1_920, height: 500 },
  });
  assert.equal(result.y, 100);
  assert.equal(result.height, 384);
});

test('min height moves the top up when there is no room below', () => {
  const result = place({ anchorTop: 1_060, height: 38 });
  assert.equal(result.height, 38);
  assert.equal(result.top, 1_026);
  assert.equal(result.y, 1_026);
});

test('display shrink keeps the top and lowers the height', () => {
  const result = place({
    anchorTop: 200,
    height: 200,
    workArea: { x: 0, y: 0, width: 1_920, height: 300 },
  });
  assert.equal(result.y, 200);
  assert.equal(result.height, 84);
});

test('width clamps between min and max', () => {
  assert.equal(place({ width: 100 }).width, 164);
  assert.equal(place({ width: 900 }).width, 340);
});

test('top is clamped when off-screen', () => {
  const result = place({ anchorTop: -50 });
  assert.equal(result.y, 0);
  assert.equal(result.height, 200);
});
