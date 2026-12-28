---
sidebar_position: 6
title: Action templates and settings
---

# Action templates and settings

An **action template** is an action a GM makes their own copy of: they pick it in the template browser
(*Addons → Actions*, the wand button), fill in its settings, choose how it starts, and get an action that
works. Nobody has to open the steps.

Templates come from three places: built into NordvikManager, brought by an addon, or imported by the GM
from a file.

## An action or a template?

| | Action (`Actions/`) | Template (`ActionTemplates/`) |
|---|---|---|
| In the game | as soon as the addon is installed | when a GM creates one from it |
| How many | one | as many as the GM wants, each with its own values |
| An addon update | replaces it | the GM's copies stay as they are |
| For | what your cards and menus run | what GMs will want to adapt: a spell, a trap, a table |

A template can call your addon's actions by name (`myaddon/roll_check`), so the rules can stay in an action
you update while each copy keeps the GM's values.

## A template file

Put one JSON file per template in the addon's `ActionTemplates/` folder:

```json
{
  "$schema": "https://raw.githubusercontent.com/haffff/NordvikManager-Addons/refs/heads/main/schemas/action-template.json",
  "key": "smite",
  "name": "Smite",
  "category": "combat",
  "description": "Rolls damage and takes it from the token you right-click.",
  "start": ["tokenMenu"],
  "settings": [
    { "key": "damage", "label": "Damage", "type": "dice", "default": "2d8" },
    { "key": "hpName", "label": "Hit points property", "type": "text", "default": "hp", "help": "As it's called on the token's card." }
  ],
  "content": [
    { "Type": "RollDice", "Data": { "DiceString": "%damage%", "Output": "roll", "PrintToChat": true, "ChatTitle": "Smite" } },
    { "Type": "Property", "Data": { "Operation": "Change", "Of": "tokenCard", "ParentId": "%elementId%", "PropertyName": "%hpName%", "Amount": "-%roll.result%", "Min": "0" } }
  ]
}
```

| Field | |
|---|---|
| `key` | Unique in the addon: lower case letters, digits, `_`, `-`. Never change it after a release. |
| `name` | What the browser and the new action are called. No `/`. |
| `category` | `combat`, `dice`, `maps`, `characters`, `sound`, `session` or `other` (the default). |
| `description` | What it does, for a GM choosing one. |
| `settings` | What the GM fills in, see [below](#settings). |
| `start` | The ways to start it the GM can choose from, the first preselected (see the next table). |
| `command` | The suggested chat command. Needed for `chatCommand`. |
| `hook` | The [hook](./hooks.md)'s number. Needed for `event`; not Install, Uninstall or Chat Command. |
| `forPlayers` | `true` suggests that players may use it too. The GM decides. |
| `content` | The steps, as in an action. |

| `start` | The action starts from | It gets |
|---|---|---|
| `mapMenu` | a right-click on the map | `position`, `battleMapId`, `mapId` |
| `tokenMenu` | a right-click on a token | `elementId`, `elementIds`, `battleMapId`, `mapId` |
| `cardMenu` | a right-click on a card in the Cards panel | `cardId` |
| `toolbar` | the toolbar: *Addons → Actions*, *Game → Actions* or a button of its own, as the GM picks | `battleMapId`, `mapId` |
| `chatCommand` | `/command` in the chat | `ChatCommand`, `ChatArgs`, `battleMapId`, `mapId` |
| `event` | the hook in `hook` | the hook's variables |
| `manual` | its name, from another action or a card | what the caller passes |

You don't add the menu item or button yourself: the browser makes a second action that does, named like the
first with *(menu)* or *(button)*. For a chat command only GMs may use, it puts a *Require Permission* step
first.

A template with a menu or button start should also offer `chatCommand` and `manual`, so a GM can type it or
call it from another action. Started that way, nothing was clicked: when `elementId` or `position` is empty,
ask for it with *Request Targets* or *Request Point*. The built-in templates all do this.

A file with a mistake stops the install, with a message naming the file and what's wrong. The `$schema` line
finds most mistakes while you write.

### Trying one out

You don't have to install the addon each time: **Import file** in the template browser takes the same file
(or a list of templates in one file) into **My templates**. Importing it again replaces it.

### Web requests

An action made from your template keeps to your addon's [`network`](../cards/packaging.md#infojson)
declaration, also after the addon is removed. The GM can lift that limit in the action's **Settings** tab.
The release workflow checks the addresses in templates as it does those in actions.

### In the registry

Add the category `action-templates` to your addon's registry entry: **Get more templates** in the browser
opens the addon list on it.

## Settings

Settings are values of an action that can be changed without touching its steps. They're a list next to
`content`, in a template or in an action. Each is a variable when the action runs: `"key": "damage"` is
`%damage%` in the steps and `vars.damage` in a script.

| Field | |
|---|---|
| `key` | The variable's name: letters, digits and `_`. Not one every action already gets, such as `playerId`, `position`, `elementId` or `cardId`. |
| `label` | What the form calls it. |
| `type` | The form field, see the next table. `text` when left out. |
| `default` | The value until the GM sets one. |
| `help` | A line under the field. |
| `required` | `true`: the browser won't create the action without it. |
| `options` | `choice`: the list to choose from. |
| `min`, `max` | `number`: its limits. |

| `type` | The GM sees | The variable holds |
|---|---|---|
| `text`, `longText` | a line, or a box for several | the text |
| `number` | a number field | the number as text |
| `dice` | a dice formula, e.g. `2d6+3` | the formula |
| `yesNo` | a switch | `true` or `false`: test it with `'%askGm%' = 'true'` |
| `choice` | a list | the option picked |
| `color` | a colour picker | e.g. `#e94560` |
| `sound`, `material`, `playlist`, `map`, `layout` | a list of the game's, by name | its id |

- **Settings win over what a caller passes.** A player who starts the action can't send another damage.
- An action can have at most 30.
- An addon's own actions can have settings too, but an update of the addon puts them back to the file's
  values. For values GMs should keep, bring a template.
