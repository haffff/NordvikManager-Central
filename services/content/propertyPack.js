'use strict';

// A property pack: one or more cards, as names and property values for one template, in a
// JSON file. Anything else in the file is refused, so a pack can't bring card code, files,
// owners or rights. The GM server checks the same again (Backend: PropertyPack.cs).
//
//   { "format": "nordvik-property-pack", "version": 1, "template": "dnd5e_character",
//     "entries": [{ "name": "Goblin", "properties": { "hp": "7" } }] }

const FORMAT = 'nordvik-property-pack';
const MAX_BYTES = 2 * 1024 * 1024;
const MAX_ENTRIES = 500;
const MAX_PROPERTIES = 200;
const MAX_NAME = 100;
// What ties a card to its template and player in one game.
const RESERVED = ['template_id', 'template_key', 'player_owner'];

class PackError extends Error {}

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
// Half of a character pair (\ud800) isn't text: a GM server couldn't read it.
const isText = (value) => typeof value === 'string' && value.isWellFormed();
const isName = (value) => isText(value) && value.trim() !== '' && value.length <= MAX_NAME;

function onlyKeys(object, allowed, where) {
  const extra = Object.keys(object).find((key) => !allowed.includes(key));
  if (extra !== undefined) throw new PackError(`${where} has "${extra.slice(0, 40)}", which a property pack can't hold.`);
}

/** Whether a file means to be a pack (JSON), and not an image. */
const looksLikePack = (data) => /^\uFEFF?\s*\{/.test(data.toString('utf8', 0, 64));

/** { data, template, entries }: the checked pack, written anew. Throws PackError saying what's wrong. */
function readPack(file) {
  if (file.length > MAX_BYTES) throw new PackError(`A property pack can be at most ${MAX_BYTES / 1024 / 1024} MB.`);
  let pack;
  try {
    pack = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(file)); // skips a BOM
  } catch {
    throw new PackError("The file isn't valid JSON.");
  }
  if (!isObject(pack) || pack.format !== FORMAT) throw new PackError("This isn't a property pack. Make one in the app, from cards.");
  if (pack.version !== 1) throw new PackError('This property pack is of a newer kind, which this server doesn\'t know yet.');
  onlyKeys(pack, ['format', 'version', 'template', 'entries'], 'The pack');
  if (!isName(pack.template)) throw new PackError('The pack doesn\'t say which template it is for ("template").');
  if (!Array.isArray(pack.entries) || !pack.entries.length) throw new PackError('The pack has no entries.');
  if (pack.entries.length > MAX_ENTRIES) throw new PackError(`A pack can have at most ${MAX_ENTRIES} entries.`);

  const entries = pack.entries.map((entry, i) => {
    const where = `Entry ${i + 1}`;
    if (!isObject(entry) || !isName(entry.name)) throw new PackError(`${where} needs a name of at most ${MAX_NAME} characters.`);
    onlyKeys(entry, ['name', 'properties'], where);
    if (!isObject(entry.properties)) throw new PackError(`${where} (${entry.name}) has no properties.`);
    const properties = Object.entries(entry.properties);
    if (properties.length > MAX_PROPERTIES) throw new PackError(`${where} (${entry.name}) has more than ${MAX_PROPERTIES} properties.`);
    for (const [name, value] of properties) {
      if (!isName(name)) throw new PackError(`${where} (${entry.name}) has a property without a name, or with a name over ${MAX_NAME} characters.`);
      if (RESERVED.includes(name.trim().toLowerCase())) throw new PackError(`${where} (${entry.name}) sets "${name}", which belongs to a game.`);
      if (!isText(value)) throw new PackError(`${where} (${entry.name}): the value of "${name}" must be text.`);
    }
    return { name: entry.name.trim(), properties: Object.fromEntries(properties) };
  });
  const template = pack.template.trim();
  return { data: Buffer.from(JSON.stringify({ format: FORMAT, version: 1, template, entries })), template, entries: entries.length };
}

module.exports = { readPack, looksLikePack, PackError, MAX_BYTES };
