'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readPack, looksLikePack } = require('../services/content/propertyPack');

const PACK = { format: 'nordvik-property-pack', version: 1, template: 'dnd5e_character', entries: [{ name: ' Goblin ', properties: { hp: '7' } }] };
const read = (change) => readPack(Buffer.from(JSON.stringify({ ...PACK, ...change })));
const entry = (properties, more) => ({ entries: [{ name: 'Goblin', properties, ...more }] });

test('a pack is read and written anew', () => {
  const file = Buffer.from(`\uFEFF ${JSON.stringify(PACK, null, 2)}`);
  assert.equal(looksLikePack(file), true);
  const { data, template, entries } = readPack(file);
  assert.deepEqual([template, entries], ['dnd5e_character', 1]);
  assert.deepEqual(JSON.parse(data).entries, [{ name: 'Goblin', properties: { hp: '7' } }]);
  assert.equal(looksLikePack(Buffer.from([0x89, 0x50, 0x4e, 0x47])), false);
});

test('anything but names and text values is refused, saying where', () => {
  assert.throws(() => readPack(Buffer.from('{"a":')), /valid JSON/);
  assert.throws(() => readPack(Buffer.from([0x7b, 0x22, 0xff, 0x22, 0x3a, 0x31, 0x7d])), /valid JSON/, 'not UTF-8');
  assert.throws(() => read({ format: 'nordvik-entity' }), /isn't a property pack/);
  assert.throws(() => read({ version: 2 }), /newer kind/);
  assert.throws(() => read({ template: ' ' }), /which template/);
  assert.throws(() => read({ mainResource: 'x' }), /"mainResource"/);
  assert.throws(() => read({ entries: [] }), /no entries/);
  assert.throws(() => read({ entries: ['x'] }), /Entry 1 needs a name/);
  assert.throws(() => read(entry({}, { additionalResources: [] })), /Entry 1 has "additionalResources"/);
  assert.throws(() => read(entry(undefined)), /has no properties/);
  assert.throws(() => read(entry({ hp: 7 })), /"hp" must be text/);
  assert.throws(() => read(entry({ hp: { a: 1 } })), /"hp" must be text/);
  assert.throws(() => read(entry({ '': 'x' })), /without a name/);
  assert.throws(() => read(entry({ hp: '\ud800' })), /"hp" must be text/, 'half a character pair');
  assert.throws(() => read(entry({ '\ud800': '7' })), /without a name/);
  for (const name of ['template_id', 'Player_Owner ']) assert.throws(() => read(entry({ [name]: 'x' })), /belongs to a game/);
});

test('limits', () => {
  const many = (n) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`p${i}`, 'x']));
  assert.equal(read(entry(many(200))).entries, 1);
  assert.throws(() => read(entry(many(201))), /more than 200/);
  assert.equal(read({ entries: Array(500).fill(PACK.entries[0]) }).entries, 500);
  assert.throws(() => read({ entries: Array(501).fill(PACK.entries[0]) }), /at most 500/);
  assert.throws(() => read(entry({ notes: 'x'.repeat(2 * 1024 * 1024) })), /at most 2 MB/);
  const proto = readPack(Buffer.from(JSON.stringify(PACK).replace('"hp":"7"', '"__proto__":"x","hp":"7"')));
  assert.equal(proto.entries, 1);
});
