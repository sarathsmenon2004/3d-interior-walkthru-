import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isSlug, isModelPath, isProjectModelPath, toSlug, safeFileName } from './validate.js';

test('slugs', () => {
  assert.ok(isSlug('sharma-villa'));
  assert.ok(!isSlug('Sharma Villa'));
  assert.ok(!isSlug('../etc'));
  assert.equal(toSlug('  Sharma Villa — 3BHK! '), 'sharma-villa-3bhk');
});

test('upload paths', () => {
  assert.ok(isModelPath('projects/sharma-villa/models/living-v2.glb'));
  assert.ok(!isModelPath('projects/sharma-villa/versions/1.json'));
  assert.ok(!isModelPath('projects/../models/x.glb'));
  assert.ok(!isModelPath('projects/a/models/x.exe'));
  assert.equal(safeFileName('Living Room (final).GLB'), 'Living-Room-final-.glb');
});

test('model paths belong to the project', () => {
  assert.ok(isProjectModelPath('projects/villa/models/a-xyz.glb', 'villa'));
  assert.ok(!isProjectModelPath('projects/villa/models/a-xyz.glb', 'other'));
  assert.ok(!isProjectModelPath('projects/villa/versions/000001.json', 'villa'));
});
