---
sidebar_position: 1
title: Using the battle map
---

# Using the battle map

The **battle map** window shows a map: a background image, drawings, text and tokens on a grid. Everyone in the game sees the same map, and changes appear for everyone at once.

![A battle map with a room, a table and two tokens](/img/user-guide/battle-map.png)

## Maps and battle maps

- A **map** is the content: its size, grid, background and everything drawn on it.
- A **battle map** is a window that shows one map at a time. A game can have several battle maps, e.g. one for the world map and one for fights, and the GM can switch which map each one shows.

New games start with one battle map and one map, both called *Default*.

## Moving around

- **Pan:** drag with the middle mouse button, or pick **Drag** in the Tools window and drag with the left button.
- **Zoom:** the mouse wheel zooms in and out around the pointer.

## The Tools window

**View → Tools** (in the default layout it's the narrow strip left of the map). What you see depends on your rights on the map: players who can only see it get the select, drag and measure tools.

| Group | Tools |
|---|---|
| **Select** | **Select** picks things up: click, or drag a box around several. **Drag** pans the map. |
| **Layer** | Which [layer](./layers.md) you're working on. Only things on that layer can be selected. *Needs Edit on the map.* |
| **Draw** | **Area** marks out a zone, **Text** writes on the map, **Paint** draws freehand (see below). *Needs Edit on the map.* |
| **Measure** | **Sketch** draws temporary marks, **Measure** measures distances in the map's units (see below). Everyone can use these. |
| **Addon tools** | Tools added by addons: click the map to use them. |
| **Align** | How things snap to the grid: by their **Corners**, their **Center**, or **None**. |

While a Draw or Measure tool is on, its options appear over the map, one per row, with **Exit** at the bottom. **Esc** or a **right-click** on the map also leaves the tool. Each tool remembers its options in your browser, so it starts the way you left it.

### Draw tools

While a Draw tool is on, the drawings on the layer you're working on can still be grabbed: press one to move it instead of drawing a new one. Hold **Alt** to draw over a drawing instead.

**Area** marks out a zone: a room, a spell's reach, a trap.
- **Shape:** **Rectangle** (drag corner to corner), **Circle** (drag out from its centre) or **Polygon** (click each corner; double-click or **Enter** closes it, **Backspace** takes the last corner back, **Esc** drops it). While you drag, its size is shown in the map's units.
- **Type:** **Area** is see-through with a dashed outline; **Solid** is filled in.
- **Visible to** (GM): **Everyone**, or **GM only** (the crossed-out eye). A GM-only area never reaches the players: the server doesn't send it to them at all, unlike a [GM-only layer](./layers.md#hiding-layers). On the GMs' map it's drawn faded. To show it later, right-click it and set **Permissions → Everyone → See**.
- **Colour**, **Fill** (how see-through an Area is) and **Line** (outline width).

**Text:** click the map and type right there; drag instead of clicking to make the letters as tall as the drag. Click elsewhere or press **Esc** when done. Nothing typed, nothing added.
- **Font:** a choice of fonts nearly every computer has (classic serif, old book, plain, bold headline, typewriter, handwritten...), so every player sees the same one.
- **Colour** and **Outline**.

**Paint** draws freehand strokes that are saved on the map.
- **Tool:** **Brush** paints; **Eraser** removes the paint strokes you drag over, whole strokes at a time, for everyone. It only touches paint on the layer you're working on, never tokens or other drawings.
- **Colour** and **Width** (of the brush).

### Measure tools

**Measure** shows distances in the map's units (see [Map settings](./map-settings.md)) while you drag.
- **Shape:** **Line**, **Radius** (a circle from where you pressed), **Cone** or **Square**.
- **Angle** (cone): how wide it opens; 53° makes it as wide as it is long.
- **Visible to others:** the others see your measurement as you drag.
- **Keep on map:** measurements stay after you let go, until you **Clean** them. They're never saved: a reload clears them.
- **Highlight tokens** (radius, cone, square): the tokens the area covers light up on your screen.

**Sketch:** freehand marks anyone may draw, even without Edit on the map, e.g. to point out a route. They're never saved: a reload, or joining later, starts without them.
- **Colour**, **Width** and **Visible to others**.
- **Undo** and **Clean** remove your own; the game's owner can also **Clear everyone's**.

Grid snapping while moving and resizing can be changed per browser in **Settings → Keyboard Shortcuts → Battle Map Grid Snapping**: always **Snap**, **Only while holding** a key, or **Never**.

## Adding things to the map

- **Draw:** use the [Draw tools](#draw-tools) above.
- **Images:** drop image files from your computer onto the map. They're uploaded to the game's [materials](../materials.md) and placed where you dropped them. You can also drag an image from the Materials window.
- **Tokens:** see [Tokens](./tokens.md).

## The right-click menu

Right-click the map for a menu that depends on what's selected.

**With nothing selected:**
- **Add:** **Token** places a token for one of your cards (with a search box when there are many). Addons add more here, e.g. **Generic token** from [Basics](../basics.md). *Needs Control on the map.*
- **Paste:** pastes what you copied, where you clicked. *Needs Edit.*
- **Battle Map → Tools** opens the Tools window. **Battle Map → Show** (GM) opens this battle map on every player's screen, or on one player's.
- **Layers** (GM): show or hide custom layers, see [Layers](./layers.md#hiding-layers).
- **Switch Map:** shows another map in this battle map, or **Add Map** for a new one. *Needs Edit.*
- **Map Settings** and **Edit Grid** (see [Map settings](./map-settings.md)). *Needs Edit.*

**With something selected:**
- **Delete**, **Copy**, **Paste**.
- **Add to turn order** (tokens; see [Turn order](../turn-order.md)).
- **More Actions:** **Move Up** / **Move Down** within its layer, and **Ungroup** a group. *Needs Edit.* A group keeps its parts' properties and gives each player only what they could do with every part; tokens can't be grouped, so a selection with tokens groups the rest.
- **Move to layer:** puts it on another layer. *Needs Edit.*
- **Properties:** the raw values stored on it, mostly useful with addons.
- Token entries: **Manage Icons** and **Lock Scale/Rotate**, see [Tokens](./tokens.md).
- **Permissions** (GM): who may see, control or edit it, see [Permissions](../permissions.md).

Addons can add their own entries to this menu.

## Keyboard

| Key | Does |
|---|---|
| **Ctrl+C** / **Ctrl+V** | Copy / paste the selection |
| **Delete** | Delete the selection |
| **Shift+G** / **Shift+U** | Group / ungroup the selection (tokens are left out of groups) |
| **Ctrl+Z** / **Ctrl+Y** (or **Ctrl+Shift+Z**) | Undo / redo your last change on the map |

Change them in **Settings → Keyboard Shortcuts**.

### Undo

**Ctrl+Z** takes back your own changes on the map shown, newest first (the last 50 per map); **Ctrl+Y** does them again. Click the map first: elsewhere the keys keep their usual meaning.

- **Moving, resizing and turning** something goes back to where it was. Things moved together go back together.
- **Layer changes**, **Bring Forward** / **Send Backward** and **Lock Scale/Rotate** are undone too.
- **Something you added** (a shape, drawing, text, picture, token or pasted copy) is removed again.
- **Something you deleted** comes back, with a token's own values (its bars and statuses). It comes back as a copy, though: it isn't in the turn order any more, and permissions you gave on it have to be given again.
- What **someone else has changed or removed since** isn't forced back: that step is skipped, and you're told.
- While **sketching**, Ctrl+Z takes back your last sketch.

Only the map's elements: cards, properties, the turn order and settings aren't undone.

## Several battle maps (GM)

:::note[GM only]
**View → Battle Maps** lists the game's battle maps.
:::

For each battle map:
- **Open** shows it in a new window; one that's already open is ticked.
- **Map Selector** (open ones) lists the game's maps. Click a map to show it in this battle map; the one on show is marked *Active*. **Add Item** (the **+**) adds a map, as does the greyed **New map** row at the end of the list or of an open folder (into that folder). The selected map's **Settings** and **Remove** are in the toolbar and its right-click menu, as in the Cards list (the map on show can't be removed). You can also drag a map from here onto a battle map. **Duplicate** copies a map with everything on it, and **Export JSON** / **Import JSON** move one to another game (see [Cards](../cards.md#copying-export-and-import-gm)).
- **Switch Map** changes the map it shows.
- **Delete** (closed ones only) and **Permissions**.

**Add new** creates a battle map: give it a name and pick the map it starts with.
