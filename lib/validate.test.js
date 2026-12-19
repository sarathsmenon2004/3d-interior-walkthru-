import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isSlug, isModelPath, isProjectModelUrl, toSlug, safeFileName } from './validate.js';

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

test('model urls belong to the project', () => {
  const ok = 'https://abc.public.blob.vercel-storage.com/projects/villa/models/a-xyz.glb';
  assert.ok(isProjectModelUrl(ok, 'villa'));
  assert.ok(!isProjectModelUrl(ok, 'other'));
  assert.ok(!isProjectModelUrl('https://evil.com/projects/villa/models/a.glb', 'villa'));
  assert.ok(!isProjectModelUrl('not a url', 'villa'));
});
