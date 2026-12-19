---
sidebar_position: 17
title: Using AI in your game
---

# Using AI in your game

An AI can take part in a game in two ways:

- **Ask the game's AI assistant in chat:** `/ai who's next in turn order?`. It answers with the AI the server's owner set up, so players don't need an AI of their own. See [The AI assistant](#the-ai-assistant-ai).
- **Connect your own AI app** (Claude, Copilot in VS Code, Cursor) to the game, and ask it in that app to play: *"What's happening in my game?"*, *"Roll initiative for me and move my token next to the door"*. It uses your own AI subscription. See [Connect your own AI app](#connect-your-own-ai-app).

Either way, the AI acts as a player, through the same rules as everyone else. It can see and do only what that player may (see [Permissions](./permissions.md)). Whatever it posts in chat is marked with an **AI** badge, and every change it makes goes to the game's event log, with who asked for it.

Both need the [local server](./getting-started-gm/installing-the-server.md). A game [hosted from a browser](./getting-started-gm/browser-version.md) can't use either.

## Turning AI on in a game (GMs)

AI is off in every game until a GM turns it on. In the game, open **Settings → Game → AI**:

- **Enable LLMs:** lets AI models act in this game, through the AI assistant and through connected AI apps. While it's off, neither can do anything, and connected apps stop working until it's back on (their connections aren't removed). Players see only that AI is off.
- **Enable AI players:** lets GMs add [AI players](#ai-players), and lets an AI act as one. While it's off, no AI acts as an AI player, and the ones already in the game stay but do nothing. It needs **Enable LLMs** on.
- **Allow changing the game:** lets AIs build and change the game: tokens, cards, maps, turn order, layouts, actions and settings (see [What the AI can do](#what-the-ai-can-do)). While it's off, they only play: chat, roll, move tokens, change properties, end turns and run actions. It needs **Enable LLMs** on.

Only a GM changes these, by hand: an AI can't switch them.

## AI players

An AI doesn't have to play as you. A GM can add **AI players** (a narrator, a familiar, a band of goblins) and give each one exactly the rights it needs. Turn on **Enable LLMs** and **Enable AI players** first (see [Turning AI on](#turning-ai-on-in-a-game-gms)).

1. In **Players** (**View → Players**), choose **Add AI player**, give it a name and, optionally, a player who may drive it besides the GMs.
2. Give it rights like any player: by default it may only see the game. Let it control the tokens it should move and edit the cards it should change. See [Permissions](./permissions.md).

AI players have an **AI** badge in the player list. Nobody logs in as them: an AI drives them, through someone's connected app or through the AI assistant. GMs may drive every AI player; the player the GM chose may drive that one too. To remove an AI player, kick it from the Players window.

## The AI assistant (`/ai`)

Type in chat:

| Command | Does | Example |
|---|---|---|
| `/ai` | Asks the AI. Only you and the GMs see the question and the answer. | `/ai what's my AC?` |
| `/ai!` | Asks the AI, and everyone sees the question and the answer. | `/ai! describe the tavern we just entered` |

The AI looks at the game to answer (the chat, the map, turn order, character sheets) and can act in it, as far as the player it acts as may: roll, move tokens, change properties, run the game's actions, and, for a GM, build the game (see [What the AI can do](#what-the-ai-can-do)). The answer takes a few seconds to arrive. If the AI can't answer (it's off, you've reached today's limit, the provider failed), you alone are told why.

### Setting it up (the server's owner)

The assistant uses an AI provider that the server's admin sets in **Application Settings → Server → AI assistant**:

1. Choose a **provider**: OpenAI, Anthropic (Claude), Google Gemini, OpenRouter, Ollama or LM Studio. Any other provider that speaks OpenAI's chat format works too: choose **Other** and enter its address.
2. Enter the **model** to use (the provider's name for it, for example `gpt-4.1-mini`).
3. Paste your **API key** from the provider's site. Ollama and LM Studio, which run on your own computer, don't need one.
4. **Save**, then **Test**: it asks the AI for a one-word reply and shows the answer, or the provider's reason for refusing.

Two more settings: **Tool calls per question** is how many times the AI may look at or change the game before it answers (10 at first). **Wait** is how long it may take, in seconds (60 at first). Save before you **Test**: it checks the saved settings.

The key stays on the server. It's never shown again or sent to any player. Changing the address removes it, so a key is never sent to a different provider. **Remove key** deletes it, and **Turn off** turns the assistant off for every game on the server.

:::note[Who pays]
Questions go to the provider on the API key's account, so its owner pays for every question asked in every game that turns the assistant on. Limit who may ask (below), or use a local model with Ollama or LM Studio.
:::

### Turning it on in a game (GMs)

In the game, open **Settings → Game → AI**. Turn on **Enable LLMs** first; the assistant's settings show below it:

- **Answer /ai in this game:** off at first.
- **Who may ask:** only GMs (the default), or every player.
- **Questions per player a day:** when every player may ask (20 at first; 0 means no limit). GMs have no limit. The count starts over when the server restarts, and a question that got no answer (the provider failed) doesn't count.
- **Speaks and acts as:**
  - **Whoever asks** (the default): it answers in the asker's name, with the asker's rights.
  - **An AI player** (for example a *Narrator*): it always answers as that player, with that player's rights, whoever asks. Give that player only the rights the assistant should have. Removing that AI player sets this back to whoever asks.

Players see in **Settings → Player → AI** whether `/ai` works in the game and who may ask.

## Connect your own AI app

You can connect an AI app that supports MCP to the game: Claude Code, Claude Desktop, Copilot in VS Code, or Cursor. It then plays as you, or as an AI player you may drive. It uses your own subscription or key, and nothing goes through the server's owner's account.

**First, the server's owner allows it.** Connecting AI apps is off on a server until its owner turns on **Allow connecting AI apps** in **Application Settings → Server → MCP**. There they can also allow it for GMs only (**Only GMs may connect AI apps**). Turning it off stops every connection already made; they work again once it's back on. The game also needs **Enable LLMs** on (see [Turning AI on in a game](#turning-ai-on-in-a-game-gms)).

1. In the game, open **Settings → Player → AI** (GMs also find it in **Settings → Game → AI**).
2. Choose who it acts as: **you**, or an AI player you may drive.
3. Give the connection a name (for example *Claude on my laptop*) and choose how long it works, then **Make connection**.
4. Copy the setup for your app. **The token is shown only once.** Then do what the tab says:
   - **Claude Code:** run the command in a terminal.
   - **Claude Desktop:** select **Download for Claude Desktop**, open the downloaded file (double-click it, or drag it onto Claude Desktop) and choose **Install**. When Claude asks for the connection token, paste the token. Nothing else to install. To set it up by hand instead, open **Or set it up by hand**: it goes in `claude_desktop_config.json` and needs [Node.js](https://nodejs.org).

     Claude's **Add custom connector** doesn't work for this: Anthropic's servers make that connection, so it needs a public https address, and it signs in another way than with a token.
   - **VS Code:** add it to `.vscode/mcp.json`, or use **MCP: Open User Configuration**.
   - **Cursor:** add it to `~/.cursor/mcp.json`.
5. Ask your AI about the game: *"What's happening in my game?"*

The setup for Claude Code looks like this:

```bash
claude mcp add --transport http nordvik http://localhost:8213/mcp --header "Authorization: Bearer nmat_…"
```

**Your connections in this game** lists your tokens, with when each was last used. **Disconnect** stops one at once. A token works only for one game and one player. It stops working when you disconnect it, when it expires, when you may no longer drive that player, or when the game is deleted. It also pauses while a GM has AI switched off in the game (or AI players, for a connection that acts as one), and works again once it's back on.

### Connecting from another computer

The address in the window is where the server listens, which works on the GM's own computer. Players connecting from elsewhere need to reach the server from their computer. The server's owner sets the address others reach it at in `appsettings.json`, so the window shows it:

```json
"Mcp": { "PublicUrl": "https://my-server.example.com/mcp" }
```

How to make the server reachable (port forwarding, a VPN such as Tailscale, a tunnel) depends on your network. Only apps with a token can connect, and the server refuses requests from other websites in a browser.

### What the AI can do

Every tool works only as far as the player the AI acts as may: an AI playing a player with Read on the game can look and talk, not build. A GM's AI can set up a whole scene: *"Set up a fight in the cave: two goblin tokens from the Goblin template by the door, everyone in the turn order, and switch everyone to a combat layout."*

**Playing**

| Tool | Does |
|---|---|
| `get_game_overview` | The game, who it plays as, the other players, the maps and the map shown now. |
| `read_chat`, `send_chat` | Reads the latest chat; says something, including `/w` whispers, `/gm` and the game's own commands. |
| `roll` | Rolls dice in chat, for everyone or only for the GM. |
| `list_elements`, `move_element` | The tokens and shapes on a map with their properties and layer; moving one (needs Control on it). |
| `list_layers` | The map's layers, yours included, with whether each is visible, GM only or hidden. The AI doesn't make, rename, hide or remove layers: that stays in the map's layer menu. |
| `get_properties`, `set_property` | Reads and changes the properties of a token, a card, a map or the game (changing needs Edit). |
| `get_turn_order`, `end_turn` | The turn order, and ending the turn. |
| `list_actions`, `run_action` | The game's [actions](/addon-guide/actions/overview), and running one. |
| `list_materials`, `read_material` | The game's [materials](./materials.md) the player may see (their own, or all of them for a GM), each with the folder it's in, and the text of one: token files, card pages, data. Pictures and sounds can't be read. |
| `list_cards` | The cards the player may see, with their folder and template. |
| `get_guide` | How-tos the AI reads when it needs them: [token files](/addon-guide/tokens) with the full schema they're checked against, restyling the game, layout specs, drawing. |

**Running the session** (who runs the game: the GM and co-GMs)

| Tool | Does |
|---|---|
| `list_playlists`, `control_playlist` | The playlists and soundboards with their tracks and folders; plays, pauses, stops and skips a playlist for everyone. |
| `play_sound`, `stop_sound` | Plays a sound from a soundboard for everyone; stops one, or all. |
| `get_permissions`, `set_permissions` | Who sees, moves and edits a card, token, map or layout; changes it for everyone or for one player. |
| `read_event_log` | The game's event log: what actions ran and why some failed, what addons and AIs did. |

**Building the game** (only while the game has **Allow changing the game** on; mostly GMs: each needs the same rights as doing it by hand)

| Area | Tools | Does |
|---|---|---|
| Tokens | `create_token`, `update_element`, `delete_element` | Places a token from a card or a token file; changes a token or shape (position, rotation, size, visibility, text, or its layer, your own layers included, by name); removes one. |
| Token files | `save_token_file` | Writes a token file (bars, labels, status icons, quick-edit fields) and saves it as a material. It's checked against the token editor's rules first: a broken file is never saved, and the AI is told what to fix. An existing file is overwritten only when the AI is asked to, and only by its uploader or a GM. Open it in the [token editor](/addon-guide/tokens) to see it drawn and adjust it. |
| Cards | `list_templates`, `create_card`, `update_card`, `delete_card`, `delete_property` | Makes cards from templates, with their values and an owner; renames them; deletes cards or properties. |
| Templates | `create_template`, `update_template`, `delete_template`, `apply_template` | Makes templates with their starting values and page; switches a card to another template or updates it from its own, as the card's *Template* tab does. |
| Folders | `folders` | Organises any panel's folders (cards, templates, materials, maps, playlists...): makes, renames and moves them, files things in them, removes empty ones. |
| Materials | `write_material`, `delete_material` | Writes text materials: notes and handouts, data, a card's page, or a stylesheet; deletes materials. |
| Drawing | `draw_shape` | Draws areas (rectangle, circle, polygon) and text on a map, as the *Tools* panel does, for everyone or hidden from players. Grouping stays in the map. |
| Maps | `create_map`, `update_map`, `create_battle_map`, `show_map` | Adds maps and sets their name and grid; shows a map to everyone. |
| Turn order | `add_to_turn_order`, `set_initiative`, `sort_turn_order`, `remove_from_turn_order`, `reset_turn_order` | Builds and sorts the order, with hidden entries for the GM; clears it after the fight. |
| Layouts | `list_layouts`, `create_layout`, `apply_layout`, `set_default_layout`, `delete_layout` | Makes a layout from a description (or the *combat*, *exploration* and *roleplay* presets), switches everyone to it, makes it the game's default or one player's own (`set_default_layout` with `playerId`). |
| Actions | `create_action`, `update_action`, `enable_action`, `delete_action` | Writes and changes [actions](/addon-guide/actions/overview), following [the guide for AI assistants](pathname:///ai/ACTIONS.md). A new action is added switched off, for the GM to check. |
| Settings | `update_game_settings` | The game's name, description, picture, distances, character sheets, layout rules and [stylesheets](./custom-styling.md). Never the password or script rights. |

**Deleting asks first.** The tools that delete or clear something are marked as such, so apps like Claude ask you before running them. The AI assistant asks in chat before deleting unless you clearly asked it to.

The AI assistant uses the same tools.

## Privacy

- **The AI assistant** sends the provider:
  - the game's name and the names of the asker and the player it acts as;
  - the question;
  - what the AI reads from the game to answer it: chat messages, tokens, properties, turn order, as far as that player may see them.

  The provider handles that under its own terms. A local model (Ollama, LM Studio) keeps it on your computer.
- **Your own AI app** gets what it reads from the game through its token: what the player it acts as may see. It handles that under its own terms (your Claude, GitHub Copilot or Cursor account).
- **Hidden values stay hidden.** Protected properties and other players' whispers never reach an AI that couldn't see them anyway.
