---
sidebar_position: 3
title: Step reference
---

# Step reference

Each step is `{ "Type": "<step>", "Data": { ...arguments } }`. All arguments are text and accept
[tokens](./overview.md#tokens) unless noted. The action editor shows the same list, with a description for
every argument and what each step stores.

Steps that work on one kind of thing (a map, a battle map view) have an `Operation`: `Create`, `Update`,
`Delete`, ... Its default is the first one, and each operation takes only its own arguments (the editor
shows just those). Older steps that did one of these jobs still work: see [Replaced steps](#replaced-steps).

## Conditions

*If* uses .NET `DataTable` expression syntax:

- Compare with `=`, `<>`, `<`, `>`, `<=`, `>=`.
- Combine with `AND`, `OR`, `NOT`.
- Put text in single quotes: `'%ChatCommand%' = 'cast'`.
- Use `+ - * / %` for arithmetic.
- The only functions are `IIF`, `LEN`, `ISNULL`, `SUBSTRING`, `TRIM` and `CONVERT`.

For anything else (`floor`, `min`, `max`, sums, lists, text handling) use [RunScript](./run-script.md).

## Control flow

| Step | What it does | Arguments |
|---|---|---|
| **If** | Evaluates `Condition`, then runs the steps in `Then` or in `Else` (either may be empty) | `Condition`, `Then`, `Else`, `OutputName` |
| **ForEach** | Runs the steps in `Do` once per item of a list variable, with the item in `ItemName` | `Collection`, `ItemName`, `Do` |
| **ExecuteAction** | Runs another action by name (`prefix/name`), on a copy of the variables | `Value` |
| **SetVariable** | Sets a variable, optionally converted to `int`, `long`, `float`, `double` or `bool` | `Name`, `Value`, `DefaultValue`, `Type` |
| **Delay** | Waits before the next step | `Milliseconds` (max 60000) |
| **Exit** | Stops the action | `Message` (optional, goes to the event log) |
| **Log** | Writes a message to the game event log | `Message`, `Level` (`Info`, `Warning`, `Error`) |

`Then`, `Else` and `Do` are lists of steps, written like `content`. They share the action's variables:
see [Blocks](./overview.md#blocks).

```json
{ "Type": "If", "Data": { "Condition": "%playerIsGm% = true",
  "Then": [ { "Type": "SendChat", "Data": { "Template": "Text", "Message": "Hello, GM" } } ],
  "Else": [ { "Type": "Exit", "Data": { "Message": "GMs only" } } ] } }
```

**If → `OutputName`** stores the condition's result (`True`/`False`). Leave both blocks empty to just
compute the value.

## Asking players

| Step | What it does | Arguments |
|---|---|---|
| **RequestTargets** | Lets a player pick tokens (or any elements) on the battle map, and waits (default 2 minutes) | `Player`, `Message`, `Target`, `Min`, `Max`, `Candidates`, `Timeout`, `StopIfCancelled`, `Output` |
| **RequestPoint** | Lets a player point at a place on the battle map, with a marker following the cursor, and waits (default 2 minutes) | `Player`, `Message`, `Shape`, `Radius`, `Width`, `Height`, `Color`, `Text`, `SnapToGrid`, `From`, `MaxDistance`, `HighlightTokens`, `ShowToOthers`, `MapId`, `Timeout`, `StopIfCancelled`, `Output` |
| **RequestUserInput** | Asks a player for text, or to pick one of a few answers, and waits (default 1 minute) | `UserID` or `UserName`, `Message`, `ShowDialog`, `DefaultInput`, `Options`, `Timeout`, `StopIfCancelled`, `Output` |

**RequestTargets**: the player sees a bar on the battle map with the message and *picked/needed*. They
click tokens to pick them (again to unpick), then **Done**. `Player` empty means the player who ran the
action.

- `Target`: `token` (default) or `element`: any element on the map (a shape, a picture, a wall, a token),
  never a token's bars or icons. Picked elements come in the same shape as tokens.
- `Min` / `Max` (both default 1): how many may be picked. **Done** works once `Min` are picked.
- `Candidates`: only these tokens can be picked; the rest are dimmed. A list of tokens or of ids, e.g.
  `%inRange%` from a *Find*. The server checks the answer too: a token that isn't a candidate is refused.
- `Output` holds the picked tokens, in the order they were picked, with these fields of *Find* tokens:
  `[{ id, name, x, y, w, h, cardId, mapId }]`.

**RequestPoint**: the player gets a crosshair and a bar with the message and **Cancel** (or Esc). The
area follows the cursor, and a click chooses the place. Use it to aim an area (a Fireball, Burning
Hands, a Lightning Bolt), to pick where something appears, or wherever a map tool would otherwise be
needed.

- `Shape`, `Radius`, `Width`, `Height`, `Angle` (an [area](#areas)), `Color`, `Text`: what follows the
  cursor. `none` asks for a bare point.
- A `line` or `cone` starts at `From` (the caster's token, e.g. `%caster%`) and is `Radius` long: the
  player only aims it. `Output`'s `x`, `y` is then the end of its axis and `from` its start, so the
  next steps are *Find* with **Near** `%caster%`, **Toward** `%point%`, and *ShowMarker* with **At**
  `%point.from%`, **Toward** `%point%`.
- `SnapToGrid`: `none` (default), `center` (the middle of a square) or `corner` (where grid lines cross,
  as for a D&D spell's point of origin).
- Circle and rect: `From` and `MaxDistance` (in squares) limit how far the point may be. `From` is a
  token or a point; from a token the range counts from its edge, like *Find*'s **Near**. The range shows
  as a dashed ring; outside it the area is faded and dashed with a red outline, and a click does nothing.
  The server checks the answer too.
- `HighlightTokens` (on by default): tokens the area covers glow while the player aims. They are the ones
  *Find* gives for the same area.
- `ShowToOthers` (on by default): everyone looking at the map sees the area and the range move.
- `Output` holds `{ x, y, mapId, from }` (map pixels; `from` only for a line or cone). The area goes away
  once the player clicks; to keep showing it while the GM decides, add *ShowMarker* with **Until Action
  Ends** at `%point%`.

**RequestUserInput → `Options`**: one answer per line (`yes`, `half`, `no`). The player gets a button for
each instead of a text box, and `Output` holds the one they clicked.

**`StopIfCancelled`** (all three steps, on by default): when the player cancels, doesn't answer in time or
isn't connected, the action stops quietly. Turn it off to carry on with an empty answer (an empty list
for *RequestTargets*, nothing for *RequestPoint*) and handle that yourself.

## Script

| Step | What it does | Arguments |
|---|---|---|
| **RunScript** | Runs a short sandboxed JavaScript snippet: calculations, lists, text, JSON | `Script`, `Output` |

See [RunScript](./run-script.md).

## Properties

| Step | What it does | Arguments |
|---|---|---|
| **Property** | `Set`s a property (made if missing; with `Protected`, a secret nothing can read back), `SetMany` at once, `Change`s a number, `Get`s one into a variable or `Delete`s one | `Operation`, `Of`, `ParentId`, `PropertyName`; Set: `PropertyValue`, `Protected`; SetMany: `Properties`; Change: `Amount`, `Min`, `Max`; Get, Change: `Output`, `DefaultValue` |
| **PropertyList** | `Add`s a row to a list property, `Update`s fields of one or `Remove`s one | `Operation`, `Of`, `ParentId`, `PropertyName`; Add, Update: `Fields`; Update, Remove: `ItemId`; Add: `Output` |

**`Of`** says whose property it is:

| `Of` | The property of |
|---|---|
| empty | the entity whose id is in `ParentId`: a card, a map element, a map or the game |
| `tokenCard` | the card of the token in `ParentId`. A token's hit points and stats usually live on its card, so this is the one to use with a token from *Find* or *RequestTargets*. |
| `map` | the map in `ParentId`, or, when that's empty, the map the player is looking at |
| `game` | the game (`ParentId` is not needed) |

```json
{ "Type": "Property", "Data": { "Operation": "Set", "Of": "tokenCard", "ParentId": "%target.id%", "PropertyName": "blessed", "PropertyValue": "true" } }
```

**Property → `Change`** adds `Amount` to a number (a negative one takes away): damage, healing, counters.

```json
[
  { "Type": "Property", "Data": { "Operation": "Change", "Of": "tokenCard", "ParentId": "%target.id%",
      "PropertyName": "hp", "Amount": "-%damage%", "Min": "0" } },
  { "Type": "Property", "Data": { "Operation": "Change", "Of": "tokenCard", "ParentId": "%target.id%",
      "PropertyName": "hp", "Amount": "%healing%", "Max": "hp_max" } }
]
```

- `Min` stops taking away and `Max` stops adding. Each is a number, or the name of another property of the
  same owner (`hp_max`). A value already past the limit isn't pulled back: 15 of 10 HP minus 2 is 13.
- `Output` gets the new value.
- Changes of one property run one after another, so two actions that hit the same token at once both count.
- A missing property is an error, unless `DefaultValue` gives the number to start from (`0` for a counter).
  So is one that isn't a number, or is protected.

**Property → `SetMany`** takes one `propertyName=value` per line, split at the first `=`:

```json
{ "Type": "Property", "Data": {
    "Operation": "SetMany",
    "ParentId": "%newCardId%",
    "Properties": "item_name=%name%\nitem_rarity=%rarity%\nitem_description=%description%" } }
```

Lines are split **before** tokens are filled in, so a value may contain line breaks or `=` characters.

### Protected properties

**Property** `Set` with `Protected` = `true` stores a secret, such as an API token a settings view saves. After
that, nothing reads it back: not players, cards, `%q:` tokens, *Property* `Get` or *RunScript*, and its
value is never sent to anyone's browser. Only *SendRequest* and *DownloadResource* use it, as the bearer token
(`BearerTokenPropertyName`) or in the request body (`IncludeProtectedPropertyNames`).

A protected property stays protected: a later `Set` on it (with or without `Protected`) changes the
value and keeps it secret.

```json
[
  { "Type": "RequirePermission", "Data": { "EntityId": "%gameId%", "Permission": "Edit", "StopIfDenied": true } },
  { "Type": "Property", "Data": { "Operation": "Set", "ParentId": "%gameId%", "PropertyName": "myaddon_token", "PropertyValue": "%token%", "Protected": true } }
]
```

Start such an action with *RequirePermission*: any player can fire an action by name.

Steps that delete (Map, Battle Map View, Element, Card, Material, Folder, Template and Layout `Delete`) ask
whoever started the action to confirm first: see [Stopping and errors](overview#stopping-and-errors). The
answer is a person's, so it doesn't replace *RequirePermission*: a player can still say yes to an action that
deletes what isn't theirs.

## Finding things

**Find** looks things up in the game and stores what it found: a list, or with `First` a single one (or
nothing). It replaces looking things up by hand: it is the step for "the tokens on this map", "the tokens
within 4 squares", "the cards marked *monster*".

| Argument | Used for | Meaning |
|---|---|---|
| `What` | all | `tokens`, `elements`, `cards`, `maps`, `battleMaps`, `players`, `actions`, `layouts`, `playlists` or `materials` |
| `Id`, `Name` | all | Only the one with this id / these with this name |
| `NameContains` | all | Only those whose name has this in it (case ignored) |
| `Property` | cards, maps, tokens, elements | Only those that have a property with this name, e.g. `monster` |
| `MapId` | tokens, elements | The map to look on. Empty: the map the player is looking at |
| `AllMaps` | tokens, elements | Look on every map of the game instead |
| `WithCard` | tokens | Only tokens linked to a card |
| `Near` + `Radius` | tokens, elements | Only those within `Radius` squares of a point (`{x, y}`, e.g. `%point%`) or of a token (its id, or `%target%`). Counted to the token's edge; the token itself isn't included. |
| `Shape`, `Width`, `Height`, `Angle`, `Toward` | tokens, elements | Only those in another [area](#areas): a rect, a line or a cone at `Near` |
| `IncludeTemplates` | cards | Card templates too |
| `Kind` | playlists | `music` (default), `soundboard` or `any` |
| `State` | playlists | Music that is `active` now (playing or paused), `playing`, `paused` or `stopped`; `any` (default) |
| `Key` | materials | Only the one with this key |
| `Type` | materials | `image`, `audio`, `video`, `json`, `text`, `other` or `any` (default) |
| `First` | all | Store the first one found (or nothing) instead of a list |
| `Output` | all | The variable |

What each item holds:

| `What` | Fields |
|---|---|
| `tokens` | `id`, `name`, `x`, `y` (the centre, in map pixels), `w`, `h`, `cardId`, `mapId`, `hidden` |
| `elements` | `id`, `name`, `type`, `isToken`, `x`, `y`, `w`, `h`, `cardId`, `mapId`, `hidden`, `object` (the element as drawn) |
| `cards` | `id`, `name`, `key`, `isTemplate`, `isHidden` |
| `maps` | `id`, `name`, `gridSize`, `width`, `height` |
| `battleMaps` | `id`, `name`, `mapId` |
| `players` | `id`, `name`, `color`, `isOwner` |
| `actions` | `id`, `name`, `prefix`, `hook` |
| `layouts` | `id`, `name` |
| `playlists` | `id`, `name`, `kind`, `mode` (`sequential` or `concurrent`), `shuffle`, `repeat`, `volume` (0 to 1), `trackCount`, `state` (`playing`, `paused` or `stopped`; empty for soundboards), `currentTrackId`, `currentTrackName` (empty when stopped, or when it plays all tracks at once) |
| `materials` | `id`, `name`, `key`, `type`, `mimeType`. Read a text one with *Material* `Read` |

`hidden` is true when no player sees the token or element, only GMs: by its permissions, or because its
layer is hidden or *GM only*. Pass it on when an action would give a token away, e.g. *TurnOrder* `Add`
with `Hidden` `%target.hidden%`.

*Find* runs as the system, so it also finds what the triggering player can't see (hidden elements, other
players' cards). Check permissions with *RequirePermission* when that matters.

```json
{ "Type": "Find", "Data": { "What": "tokens", "Near": "%point%", "Radius": "4", "WithCard": true, "Output": "inBlast" } }
{ "Type": "Find", "Data": { "What": "tokens", "Near": "%caster%", "Shape": "cone", "Radius": "3", "Toward": "%point%", "Output": "burnt" } }
```

Several playlists can play at once. This stops all the music:

```json
{ "Type": "Find", "Data": { "What": "playlists", "State": "active", "Output": "active" } }
{ "Type": "ForEach", "Data": { "Collection": "active", "ItemName": "music", "Do": [
  { "Type": "Playlist", "Data": { "Operation": "Stop", "PlaylistId": "%music.id%" } }
] } }
```

### Areas

*Find*, *ShowMarker*, *Element* `Add` and *RequestPoint* describe an area the same way, so an area shown on
the map and the tokens found in it always match:

| Argument | circle | rect | line | cone |
|---|---|---|---|---|
| `Shape` | `circle` (default) | `rect` | `line` | `cone` |
| the place: `Near` (*Find*), `At` (markers), `From` (*RequestPoint*) | centre | centre | start | tip |
| `Radius` (squares) | radius | — | length | length |
| `Width` / `Height` (squares) | — | width / height | width (default 1) | — |
| `Angle` (degrees) | — | — | — | how wide it spreads (default 53, as the ruler) |
| `Toward` | — | — | the point or token it points at | the point or token it points at |

- A place is a point (`{x, y}`, `"x,y"`, `%point%`, `%position%`) or a token: its id, a token from *Find*
  (`%target%`), or the list of one that *RequestTargets* with **Max** 1 gives (`%caster%`).
- **What an area covers**: a token counts when it touches the area, counted to its edge (for a circle:
  within the radius plus half the token). It's the same rule on the server (*Find*) and on the map (the
  tokens that glow while aiming or measuring).
- **Colours**: a marker's `Color` is its fill. Without one it takes the colour of the player whose action
  it is, see-through inside, as their measuring does. Areas being aimed or measured, and the tokens they
  light up, are in the player's colour too; a theme can set the default with the CSS variable
  `--nm-area-color`, else it is orange.

*Element* `Add` has two more shapes, which aren't areas:

- `image`: a picture from an image material (`ImageId`: its id or key), not a token. It's placed around `At` with its top-left corner on the nearest grid line, as
  dragging snaps it: a 1×1 picture fills the square `At` is in.
  `Width` / `Height` are in squares: give one and the other keeps the picture's proportions, give neither
  and it keeps its own size in pixels. A picture whose size can't be read needs both.
- `custom`: any [fabric.js](https://fabricjs.com/) object, as JSON in `Object`, e.g.
  `{ "type": "ellipse", "rx": 80, "ry": 40, "fill": "#3366ff88" }`. It needs a `"type"`; `At`, if given,
  sets its `left` / `top`. Its id, map and layer are the step's own. It's saved as given, as a player's
  client could send it.

## Cards and resources

| Step | What it does | Arguments |
|---|---|---|
| **Card** | `Create`s a card from a template and stores its id, or `Delete`s a card and its properties. `Folder` (e.g. `Lore/Trilium`) puts a new card in that folder of the Cards panel (Templates, for a template), made if missing. `Key` gives it a key (for a template made at runtime: cards made from it remember the key and find the template again in another game); if it's taken in the game, `_2`, `_3`, ... is added | `Operation`, `Name`, `TemplateId`, `Owner`, `IsTemplate`, `Key`, `Folder`, `Output`; `CardId` (Delete) |
| **GetConnectedPlayers** | Stores the list of connected players | `Value` (variable name) |
| **Material** | Text materials by key: `Save` creates or overwrites one, `Update` overwrites one's text (creating it if missing), `Read` reads one into a variable, `Delete` deletes one | `Operation`, `Key` (or `ResourceId` for Update, Read, Delete), `Name`, `Content`, `MimeType`, `FolderId`, `OutputVariable` (Save: the id; Read: the text) |
| **Folder** | Folders of a panel (`Panel`: Cards, Templates, Views, Materials, Maps, Playlists, Soundboards), by path (`NPCs/Villagers`, case ignored): `Create` makes one and any missing parents, `File` puts things in one (`Ids`: ids separated by commas, or a list such as `%found%`; `Folder` empty or `/` is the top level), `Rename`, `Move` (into `MoveTo`, empty is the top level), `Delete` (only an empty one) | `Operation`, `Panel`, `Path`; `Ids`, `Folder` (File); `Name` (Rename); `MoveTo` (Move); `Output` (Create: the folder's id) |
| **Template** | `Create`s a card template, `Update`s one (only the fields given), `Delete`s one (cards made from it stay) or `Apply`s one to a card, as the card's Template tab does: the card takes its page and token and keeps its own values. Apply without a `TemplateId` updates the card from its own template | `Operation`, `TemplateId`, `CardId` (Apply), `Name`, `Description`, `Page` (an HTML material's id or key), `Folder` (Create, made if missing), `Output` (Create: the id) |
| **Duplicate** | Copies a map (with everything on it), card, template, custom view, playlist or soundboard and stores the copy's id. The copy goes right after the original, or into `Folder` | `Kind`, `Id`, `Name`, `Folder`, `Output` |
| **ImportJson** | Imports a map, card, playlist or soundboard from a file made with **Export JSON** that's in the game, e.g. one your addon ships (by its key). Only files uploaded by the GM or an addon are imported. `MissingOutput` gets the names of files the game doesn't have | `Resource`, `Kind`, `Name`, `Folder`, `Output`, `MissingOutput` |

## Map

These run on the server, so they work from hooks even when no one has the map open (the GM included).
Players see the change right away. A `MapId` left empty means the map the player is looking at (see
[the map the player is looking at](./overview.md#variables)).

| Step | What it does | Arguments |
|---|---|---|
| **SpawnToken** | Places a token of a card, or a plain token, on a map | `CardId` or `Token` + `Image`, `X`, `Y`, `MapId`, `Output` (the token's id) |
| **Element** | `Add`s a shape, a picture or a fabric.js object to a map, saved like one drawn by hand; `Update`s an element (only the fields given); `Move`s one, which players see glide like a drag; or `Delete`s one | `Operation`; Add: `Shape`, `At`, `Toward`, `Radius`, `Width`, `Height`, `Angle`, `Color`, `Text`, `ImageId` (image), `Object` (custom), `Layer`, `MapId`, `Output` (the element's id); Update: `ElementId`, `X`, `Y`, `Rotation`, `Scale`, `Color`, `Text`, `Visible`, `IsPublic`, `Layer`; Move: `ElementId`, `X`, `Y`; Delete: `ElementId` |
| **ShowMarker** | Shows a shape on a map for a while, to everyone; never saved | `Shape`, `At`, `Toward`, `Radius`, `Width`, `Height`, `Angle`, `Color`, `Text`, `Duration`, `UntilActionEnds`, `MapId`, `Output` |
| **Map** | `Create`s a map (from an image as its background, if you like), `Update`s its name, size or grid (only the fields given), `Delete`s it, or `Show`s it in a battle map view, for everyone | `Operation`, `MapId`, `Name`, `ImageId`, `Width`, `Height`, `GridSize`, `GridVisible`, `GridColor`, `Folder`, `BattleMapId`, `Output` |
| **BattleMapView** | `Create`s, `Rename`s or `Delete`s a battle map view: a Battlemap panel in layouts, showing one map at a time | `Operation`, `BattleMapId`, `Name`, `MapId`, `Output` |

- *Element* `Add` and *ShowMarker* take an [area](#areas) (or `text`): `At` is a point or a token, e.g.
  `%point%`, the centre of a circle, rect or text, where a line or cone starts. *SpawnToken* and
  *Element* `Move` / `Update` take `X` / `Y`, map pixels of the **top-left corner**, written with a dot for decimals:
  `12.5`.
- Sizes (`Radius`, `Width`, `Height`) are in **squares** of the map's grid: a 20 ft Fireball on a 5 ft
  grid is `Radius` = `4`.
- `Color` is any CSS colour, e.g. `rgba(255,80,0,0.35)`; empty, the player's colour (see [areas](#areas)).
- **SpawnToken** with a `CardId` uses the card's `token` property (its token file) and picture, sized
  from the card, like dragging the card onto the map. Without a card, give a token file in `Token` (e.g.
  `basics_token_generic.json`) and a picture in `Image`.
- **ShowMarker** stays for `Duration` seconds (default 10), or with `UntilActionEnds` until the action
  ends, e.g. while the GM decides on a *RequestUserInput*.
- *Element* `Move` fires the **Element Moved** and **Element Updated** hooks. See the
  [loop warning](./hooks.md#element-moved).
- **Element** `Update` changes only the fields you give; the rest stay as they are. `Rotation` is in degrees,
  `Scale` a size factor (`1` as built, `2` twice as big; above 0, at most 50), `Color` the fill
  (a text's colour), `Text` a text element's text. `Visible` (`true`: shown) and `IsPublic`
  (`true`: everyone may see it) take `true` or `false`. `Layer` is `map`, `grid`, `token` or a layer
  number. It fires **Element Updated**; for a move players see glide, use `Move`. (`Angle` is a cone's
  spread, for `Add`.)
- **Map** `Create` with an `ImageId` (an image material, e.g. `%resourceId%` from the Materials panel's
  [right-click menu](#menu-locations)) makes the image the map's background, and the map takes the image's
  size. Give `Width` or `Height` to scale it: the other follows the image's proportions. Sizes are map
  pixels, 100 to 20000; `GridSize` is one square, 5 to 1000. `Folder` (e.g. `Chapter 1/Towns`) puts it in
  that folder of the Maps panel, made if missing. `Output` gets the new map's id.
- *Map* `Update` and `Show` with `MapId` empty use the map the player is looking at. `Show` with
  `BattleMapId` empty switches the view the player is looking at (or the game's only one); otherwise pass
  the view's id, e.g. `%Data.id%` from a **Map Changed** hook.
- **BattleMapView** `Create` shows `MapId` first (empty: the map the player is looking at) and stores the
  new view's id in `Output`. Most games need just one view.
- Steps run as the game itself, not as the player who started the action. Before a `Delete` that players
  can start (from a menu, a button, a hook), check with *RequirePermission*, e.g. `Remove` on the map.

## Dice

| Step | What it does | Arguments |
|---|---|---|
| **RollDice** | Rolls dice, stores the result and optionally posts it to chat | `DiceString`, `OutputVariable`, `SimpleOutput`, `PrintToChat`, `ChatTitle`, `ChatMessage`, `ChatColor`, `ChatBorderColor`, `FollowUpActionName`, `FollowUpActionLabel`, `FollowUpActionArgs` |

Supported notation:

| Notation | Example |
|---|---|
| Dice and arithmetic | `2d6+3`, `(1d8+2)*2` |
| Keep / drop highest or lowest | `2d20kh1` (advantage), `2d20kl1` (disadvantage), `4d6dl1` |
| Exploding | `3d6!` |
| Success / failure counting | `6d10cs>7`, `6d10cf<2` |
| Fudge / Fate dice | `4dF` |

`FollowUpActionName` adds a button under the chat roll card. Clicking it runs that action with
`FollowUpActionArgs` (one `name=value` per line). Use it for things like "Roll damage" after an attack.

## Chat and client

| Step | What it does | Arguments |
|---|---|---|
| **SendChat** | Posts a card to chat: `Text`, `BigNumber`, or `Roll` (after a RollDice) | `Template`, `Title`, `Message`, `Number`, `RollVariable`, `Color`, `BorderColor`, `Player`, `FollowUpActionName`, `FollowUpActionLabel`, `FollowUpActionArgs` |
| **ShowView** | Shows a view (hidden panel) to one player or everyone | `ViewKey`, `Player`, `Data` |
| **AddMenuItem** | Adds a menu entry that runs an action, in the menu named by `Location` (see [Menu locations](#menu-locations)) | `Name`, `UiName`, `Action`, `Location`, `OnlyTriggeringPlayer`, `GmOnly`, `SubMenuId`, `SubMenuName`, `ActionArgs` |
| **AddToolbarButton** | Adds a button at the end of the main toolbar that runs an action, or with `MenuId` a dropdown menu | `Name`, `UiName`, `Action`, `OnlyTriggeringPlayer`, `GmOnly`, `MenuId`, `MenuName`, `ActionArgs` |
| **AddMapTool** | Adds a tool to the Tools panel; clicking the map with it runs an action (see [Map tools](#map-tools)) | `Name`, `UiName`, `Action`, `Hint`, `Target`, `StayActive`, `OnlyTriggeringPlayer`, `GmOnly`, `ActionArgs` |
| **Layout** | `Create`s a layout from a `Preset` (combat, exploration, roleplay) or, with `custom`, a `Spec`; `Apply` switches everyone to one now; `Default` makes one what players get on joining, or with a `PlayerId` that player's own (an empty `LayoutId` puts them back on the game's); `Delete` | `Operation`, `LayoutId`, `PlayerId` (Default); Create: `Name`, `Preset`, `Spec`, `BattleMapId`, `MakeDefault`, `Share`, `Output` |
| **ClientCommand** | For cards: `Run`s a panel command in one player's browser, `Reply`s to the card that started the action, or sends an `Event` to the players' browsers | `Operation`, `Data`; Run: `Panel`, `Command`, `Player`; Event: `EventName`, `Player` |

**Layout `Spec`** (with `Preset` `custom`): the arrangement as JSON. Each part is a panel name, a group of
tabs `{ "panels": ["map", "dice"], "size": 65 }`, or a split `{ "split": "columns" | "rows", "items": [ ... ], "size": 30 }`;
`size` is a percentage of its parent. Panels go by their names or simple words: `map`, `chat`, `dice`,
`turn order`, `players`, `cards`, `tools`, `templates`, `views`, `materials`, `playlists`, `soundboard`,
`maps`, `layouts`, `properties`, `log`, ... E.g. the map with chat and dice beside it:

```json
{ "split": "columns", "items": [ { "panels": ["map"], "size": 70 }, { "split": "rows", "items": ["chat", "dice"] } ] }
```

**ClientCommand → `Reply`** answers the card that ran the action. The card registers a panel with a `Reply`
command and passes the panel's name to the action as `replyTo`; the step sends `Data` (JSON) there, to that
player only. When no card asked (there is no `%replyTo%`), it does nothing.

```json
{ "Type": "ClientCommand", "Data": { "Operation": "Reply", "Data": "%result%" } }
```

**ClientCommand → what `Run` can run**:

| Panel | Command | What it does | `Data` |
|---|---|---|---|
| `BattleMap_token` | `CreateToken` | Places a card's token on a map | `contextId`, `cardId`, `position` |
| `BattleMap` | `FocusElement` | Centres the view on an element and selects it if the player may | `contextId`, `elementId` |
| `Game` | `CreateNewPanel` | Opens a panel | `type`, `props`, `battleMapId`, `inWindow` |
| `addon_…` | anything | A panel a card registered (see the [Card API](../cards/card-api.md)) | yours |

Anything else is refused in the player's browser and logged to its console.

**SendChat → `Player`** (whisper): set a player's name, id or `%playerId%` to send the message to that
player only. Whispers aren't saved in the chat history. Leave it empty to post to everyone.

**SendChat → `FollowUpActionName`** (from 0.0.5): puts a button under the message, like RollDice's, e.g. *Roll
damage* under "DC 15 Dexterity save". `FollowUpActionArgs` has one `name=value` per line, sent to the action
when someone clicks. Whispers can carry one too. A player's click runs only an action they may run.

**Who gets it** (AddMenuItem, AddToolbarButton, AddMapTool): every connected player, unless
`OnlyTriggeringPlayer` (just the player who triggered the action, e.g. the one whose game just loaded) or
`GmOnly` (just the GMs: the game's owner and players with Edit on the game) is on.

`Icon` (both steps) and AddToolbarButton's `Location` are accepted but not used yet: menu items and
toolbar buttons are text only, and buttons always go at the end of the main toolbar.

### Menu locations

AddMenuItem's `Location` is the id of the menu the item goes into. The action editor offers these in
a list; you can also type one.

| Location | Menu | Who sees it |
|---|---|---|
| `game` (or empty) | **Game** menu | everyone |
| `views` | **View** | everyone |
| `views_battlemaps` | View → **Battle Maps** | GM |
| `layouts` | **Layouts** | everyone |
| `settings` | **Settings** | everyone |
| `addons` | **Addons** | GM |
| `addons_addons` / `addons_views` / `addons_code` | Addons → **Addons** / **Views** / **Code** | GM |
| `battlemap_add` | Map right-click → **Add** | anyone who can place tokens on the map |
| `battlemap` | Map right-click on empty space | everyone |
| `battlemap_element` | Map right-click on a token or element | anyone who can right-click it |
| `cards_item` | Cards panel: right-click on a card | anyone who can see the card |
| `materials_item` | Materials: right-click on a material | anyone who can open the panel |
| `maps_item` | Map selector: right-click on a map | anyone who can open the panel |
| `playlists_item` | Playlists: right-click on a playlist | anyone who can open the panel |
| `playlists_playing` | Playlists → **Now playing**: right-click on a playing playlist | anyone who can open the panel |
| `soundboards_item` | Soundboards: right-click on a soundboard | GM |
| `soundboard_sound` | Soundboard: right-click on a sound | GM |
| `templates_item` | Templates: right-click on a template | GM |
| `views_item` | Custom views: right-click on a view | GM |
| `cards_folder`, `materials_folder`, `maps_folder`, `playlists_folder`, `soundboards_folder`, `templates_folder`, `views_folder` | Right-click on a folder in that panel | as the panel's items |
| `battlemaps_item` | View → **Battle Maps** → a battle map | GM |
| `turnorder_entry` | Turn order: right-click on an entry | everyone (players don't see hidden entries) |
| `players_item` | Players: right-click on a player | everyone |
| `chat_message` | Chat: right-click on a message | anyone who sees the message |
| `properties_item` | Properties tab of a card, element, map or the game: right-click on a saved property | anyone who can open those settings |

A right-click location with no items keeps the browser's own menu there.

Right-click menus pass what was clicked to the action as variables:

| Location | Variables |
|---|---|
| `battlemap_add`, `battlemap` | `battleMapId`, `mapId`, `position` (`{ x, y }` on the map) |
| `battlemap_element` | `battleMapId`, `mapId`, `position`, `elementId`, `elementIds` (every selected element's id) |
| `cards_item` | `cardId`, `cardName` |
| `materials_item` | `resourceId`, `resourceName`, `mimeType` (e.g. `image/png`: offer image-only items with an *If*) |
| `maps_item` | `mapId`, `mapName`, `battleMapId` (the battle map view the selector belongs to) |
| `playlists_item` | `playlistId`, `playlistName` |
| `playlists_playing` | `playlistId`, `playlistName`, `resourceId` and `trackIndex` (the track playing; empty when it plays all tracks at once), `status` (`playing` or `paused`) |
| `soundboards_item` | `soundboardId`, `soundboardName` |
| `soundboard_sound` | `soundboardId`, `resourceId`, `resourceName` |
| `templates_item` | `templateId`, `templateName` |
| `views_item` | `viewId`, `viewKey` (what *ShowView* takes), `viewName` |
| `*_folder` | `folderId`, `folderName`, `itemIds` (the ids of every item in the folder and its subfolders that the player sees) |
| `battlemaps_item` | `battleMapId`, `battleMapName`, `mapId` (the map it shows) |
| `turnorder_entry` | `mapId`, `entryId`, `elementId` (empty for an entry without a token), `entryName`, `initiative` |
| `players_item` | `targetPlayerId`, `targetPlayerName` (`playerId` stays whoever clicked) |
| `chat_message` | `messageId`, `authorId`, `authorName`, `isRoll` |
| `properties_item` | `parentId` (works as `ParentId` with an empty `Of`), `parentType` (`card`, `element`, `map` or `game`), `propertyId`, `propertyName`, `propertyValue` (empty for a protected one) |

Players can open these menus too, and a player's click runs the action as that player. If the action
should only work for some players, check it with a **RequirePermission** step first (e.g. `Control`
on `%elementId%`).

**Your own menu:** make a toolbar dropdown with AddToolbarButton and a `MenuId` (e.g. `myaddon_menu`),
then add items to it with AddMenuItem and that id as `Location`. To group items inside an existing
menu instead, give them a `SubMenuId` (and `SubMenuName`): the submenu is created the first time.
`Name` identifies an item within its menu; sending the same `Name` again doesn't add a duplicate.

### Map tools

**AddMapTool** adds a tool to the Tools panel, under **Addon tools**. While a player has it active,
a left click on the map runs the tool's `Action` with these variables (plus `ActionArgs`):

| Variable | Value |
|---|---|
| `battleMapId`, `mapId` | the battle map view and the map that was clicked |
| `position` | `{ x, y }` of the click on the map |
| `elementId` | the clicked token or element, if any |

- `Target` decides which clicks count: `point` (anywhere, the default), `token` or `element`.
  Other clicks are ignored.
- `Hint` is shown on the map while the tool is active, with a **Stop** button.
- With `StayActive` off, the tool turns itself off after one use; with it on, it stays until Stop.
- Tools, like menu items, last until the player leaves the game, so add them from a hook that runs
  when the game starts.

Example: a *Teleport* tool. Add it from a game-start hook:

```json
{ "Type": "AddMapTool", "Data": { "Name": "teleport", "UiName": "Teleport", "Action": "myaddon/teleport",
  "Target": "token", "StayActive": true, "Hint": "Click a token to move it to the map's top-left corner." } }
```

and in `myaddon/teleport`, move the clicked token:

```json
{ "Type": "Element", "Data": { "Operation": "Move", "ElementId": "%elementId%", "X": "0", "Y": "0" } }
```

Or, from a token's right-click menu, turn the token a quarter and hide it from the map:

```json
{ "Type": "Element", "Data": { "Operation": "Update", "ElementId": "%elementId%", "Rotation": "90", "Visible": "false" } }
```

## Audio

| Step | What it does | Arguments |
|---|---|---|
| **Sound** | `Play`s a soundboard sound, `Stop`s it, or `StopAll` stops every one, for one player or everyone | `Operation`, `ResourceId` (Play, Stop), `Player` |
| **Playlist** | `Play`s (or resumes), `Pause`s or `Stop`s a music playlist for everyone, or moves a playing one to its `Next` or `Previous` track | `Operation`, `PlaylistId` |

## Turn order

Each map has its own turn order. Leave `MapId` empty for the map the player is looking at (or the game's only battle map view's). The steps act as the system, then tell everyone and fire **Turn Changed** like a player's change would.

One step, **TurnOrder**, with an `Operation`:

| `Operation` | What it does | Arguments |
|---|---|---|
| `Add` | Adds a token (by `ElementId`) or a free entry (by `Name`). The first entry starts round 1. | `MapId`, `ElementId`, `Name`, `Initiative`, `Hidden`, `Output` (the new entry's id) |
| `Remove` | Removes an entry, or a token's entry. If it was its turn, the turn passes on. | `MapId`, `EntryId` or `ElementId` |
| `Initiative` | Sets (or, when empty, clears) an initiative, and can sort right after | `MapId`, `EntryId` or `ElementId`, `Initiative`, `Sort` |
| `Next` / `Previous` | Passes the turn on or back. After the last entry the next round starts; back from the first goes to the previous round, never below 1. | `MapId` |
| `Sort` | Highest initiative first; ties keep their place, entries without one go last | `MapId` |
| `Reset` | Round 1 with the first entry, or (`Clear`) removes every entry | `MapId`, `Clear` |
| `Get` | Reads the whole turn order, hidden entries too | `MapId`, `Result` |

`Get` stores `{ MapId, Round, CurrentEntryId, Entries: [{ Id, Name, Initiative, ElementId, Hidden }] }` in `Result`.
For example, roll initiative for a token with **RollDice**, then **TurnOrder** `Initiative` with `Sort` = `true`.

## Network and security

| Step | What it does | Arguments |
|---|---|---|
| **SendRequest** | Calls a web API. Protected properties can go in the body or as a Bearer token, and are never returned. | `TargetUrl`, `HttpMethod`, `ParentId`, `IncludeProtectedPropertyNames`, `BearerTokenPropertyName`, `ExtraBodyVariable`, `Output` |
| **DownloadResource** | Downloads a URL (e.g. an image) and saves it as a game resource. A protected property can be the Bearer token. | `TargetUrl`, `Key`, `Name`, `MimeType`, `FolderId`, `ParentId`, `BearerTokenPropertyName`, `Output` |
| **RequirePermission** | Checks that the triggering player has a permission on an entity. Stores the result or stops the action. | `EntityId`, `Permission`, `Output`, `StopIfDenied` |
| **SetPermission** | Shares a card, token or map with a player or everyone, or lets a player move a token; or takes it back | `EntityId`, `Player`, `Permission`, `Revoke` |

*SendRequest* stores `Success`, `StatusCode` and `ResponseBody`. Read into a JSON response with a path:
`%output.ResponseBody.results[0].name%`.

*DownloadResource* saves the file under `Key`, replacing a resource with that key, and stores `success`,
`statusCode`, `resourceId`, `mimeType` and `size` (bytes). Nothing is saved when the download fails. Cards
read the file with `Resources.Global.Read('<key>')`.

Both also store `Reason` when the request didn't go out, so a later step can tell why (an *If* on
`%output.Reason%`); it's empty when the request went out, whatever the other side answered:

| `Reason` | Why |
|---|---|
| `blocked-host` | Not an http(s) address, or a private or local host the server doesn't allow (below). |
| `undeclared-host` | The addon's `info.json` lists where it connects (`network`), and this host isn't there. |
| `browser-refused` | The game runs on the [browser version](../../user-guide/getting-started-gm/browser-version.md), and the site refuses requests from a browser (CORS) or didn't answer: a browser can't tell which. The local server can reach it. |
| `no-outside-connections` | The GM host makes no outside requests at all. |
| `network-error` | It went out but failed on the way (no such host, refused, timed out). |

For all but `network-error` the game's GMs also get a notice naming the addon, the action and the host.

**On the browser version** the request goes out from the GM's browser, so the site must allow requests
from a browser (CORS): many public APIs do, and GitHub's raw files do. A Bearer token works only where the
site also allows the `Authorization` header from a browser (`api.github.com` does, raw files don't). Only
`https://` addresses, never a local or private host. To work there, prefer such APIs and say in your
addon's readme what needs the local server.

### Private and local hosts

*SendRequest* and *DownloadResource* can't reach the server's own computer or its network (`localhost`,
`192.168.x.x`, `10.x.x.x` and the like) unless the server's admin allows that host in
**Application Settings → Server → Local network access**, as a host or `host:port` (for example
`localhost:8080`). Everything else private stays blocked, also after a redirect. A response may be at most
20 MB and take at most 30 seconds.

An addon that talks to something on the GM's own network should say in its description which host to
allow.

### SetPermission

*SetPermission* lets an action share something with players, for example a handout the story has reached.
It is deliberately narrow, so it can't do more than its caller could in the Permissions dialog:

- **`Permission`** is `Read` (see it) or `Control` (move a token). Nothing else: never Edit, Remove or
  Execute. Empty means Read.
- **`EntityId`** is a card, a token or other map element, or a map of this game. Templates, views, actions,
  properties, resources and the game itself are refused.
- **`Player`** is one player (name, id or `%variable%`). Empty means everyone, and everyone can only get
  Read.
- **`Revoke`** = `true` takes the right back. It never lowers a player who can edit the entity, and never
  touches the game owner's rights.
- The player who triggered the action must have **Edit** on the entity and hold the right they give. An
  action run by a hook with no player is refused.

Sharing a card puts it in the players' Cards panel at once, and taking it back removes it. Every change is
written to the game's event log.

```json
[
  { "Type": "RequirePermission", "Data": { "EntityId": "%gameId%", "Permission": "Edit", "StopIfDenied": true } },
  { "Type": "SetPermission", "Data": { "EntityId": "%cardId%", "Permission": "Read" } },
  { "Type": "ShowView", "Data": { "ViewKey": "myaddon_handout", "Data": "{ \"cardId\": \"%cardId%\" }" } }
]
```

## Replaced steps

These steps were folded into a step with an `Operation`. Actions that use them keep working: they run as
the new step. The action editor shows them in their new form, and saving the action stores it so. A server
older than a new step skips it: an addon that uses one should set `minAppVersion`.
`game.step("ChangeMap", ...)` in a *RunScript* works too. Write the new form in new actions.

| Old step | Now |
|---|---|
| **ChangeMap** | **Map** with `Operation` `Show` (same `MapId`, `BattleMapId`) |
| **AddElement** / **UpdateElement** / **MoveElement** / **DeleteElement** | **Element** with `Operation` `Add` / `Update` / `Move` / `Delete`. *UpdateElement*'s `Angle` (a rotation) is `Rotation`; the rest keep their names |
| **CreateCard** / **DeleteCard** | **Card** with `Operation` `Create` / `Delete` |
| **AddToTurnOrder** / **RemoveFromTurnOrder** / **SetInitiative** | **TurnOrder** with `Operation` `Add` / `Remove` / `Initiative` |
| **NextTurn** / **PreviousTurn** / **SortTurnOrder** / **ResetTurnOrder** | **TurnOrder** with `Operation` `Next` / `Previous` / `Sort` / `Reset` |
| **GetTurnOrder** | **TurnOrder** with `Operation` `Get`; its `Output` is `Result` |
| **PlayPlaylist** / **PausePlaylist** / **StopPlaylist** | **Playlist** with `Operation` `Play` / `Pause` / `Stop` |
| **SetResource** / **UpdateResource** / **ReadResource** / **DeleteResource** | **Material** with `Operation` `Save` / `Update` / `Read` / `Delete` |
| **SetProperty** / **SetProperties** / **GetPropertyValue** / **DeleteProperty** | **Property** with `Operation` `Set` / `SetMany` / `Get` / `Delete` |
| **AddPropertyListItem** / **UpdatePropertyListItem** / **RemovePropertyListItem** | **PropertyList** with `Operation` `Add` / `Update` / `Remove` |
| **PlaySound** / **StopSound** | **Sound** with `Operation` `Play` / `Stop` |
| **RunClientCommand** | **ClientCommand** with `Operation` `Run` |
| **FireClientMediator** | **ClientCommand** with `Operation` `Event`; its `Payload` is `Data` |

## Removed steps

These steps are gone. An action that still uses one skips that step and logs "Unknown step type" in the
event log (and as ✗ in the editor).

| Step | Use instead |
|---|---|
| **GetData** | *Find* |
| **GetDetail** / **SetDetail** | A path token (`%target.name%`) / *RunScript* |
| **Calculate** | *SetVariable* with `Type`, or *RunScript* |
| **FilterCollection** | *Find* with its filters, or *RunScript* (`vars.list.filter(...)`) |
| **Assign Variables** (`QueryData`) | One *SetVariable* per value, or *RunScript* returning an object |
| **QueryProperties** | *Property* `Get`, or `%q:` tokens |
| **SendCommand** | The step for what you want to do |

*If* and *ForEach* no longer take an action name (`ActionTrue`, `ActionFalse`, `Action`): put the steps in
`Then`, `Else` and `Do`, or an *ExecuteAction* step there.
