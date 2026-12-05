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

## AI players

An AI doesn't have to play as you. A GM can add **AI players** (a narrator, a familiar, a band of goblins) and give each one exactly the rights it needs.

1. In **Players** (**View → Players**), choose **Add AI player**, give it a name and, optionally, a player who may drive it besides the GMs.
2. Give it rights like any player: by default it may only see the game. Let it control the tokens it should move and edit the cards it should change. See [Permissions](./permissions.md).

AI players have an **AI** badge in the player list. Nobody logs in as them: an AI drives them, through someone's connected app or through the AI assistant. GMs may drive every AI player; the player the GM chose may drive that one too. To remove an AI player, kick it from the Players window.

## The AI assistant (`/ai`)

Type in chat:

| Command | Does | Example |
|---|---|---|
| `/ai` | Asks the AI. Only you and the GMs see the question and the answer. | `/ai what's my AC?` |
| `/ai!` | Asks the AI, and everyone sees the question and the answer. | `/ai! describe the tavern we just entered` |

The AI looks at the game to answer (the chat, the map, turn order, character sheets) and can act in it: roll, move tokens, change properties, run the game's actions. The answer takes a few seconds to arrive. If the AI can't answer (it's off, you've reached today's limit, the provider failed), you alone are told why.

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

In the game, open **Settings → Game → AI**:

- **Answer /ai in this game:** off at first.
- **Who may ask:** only GMs (the default), or every player.
- **Questions per player a day:** when every player may ask (20 at first; 0 means no limit). GMs have no limit. The count starts over when the server restarts, and a question that got no answer (the provider failed) doesn't count.
- **Speaks and acts as:**
  - **Whoever asks** (the default): it answers in the asker's name, with the asker's rights.
  - **An AI player** (for example a *Narrator*): it always answers as that player, with that player's rights, whoever asks. Give that player only the rights the assistant should have. Removing that AI player sets this back to whoever asks.

Players see in **Settings → Player → AI** whether `/ai` works in the game and who may ask.

## Connect your own AI app

You can connect an AI app that supports MCP to the game: Claude Code, Claude Desktop, Copilot in VS Code, or Cursor. It then plays as you, or as an AI player you may drive. It uses your own subscription or key, and nothing goes through the server's owner's account.

1. In the game, open **Settings → Player → AI** (GMs also find it in **Settings → Game → AI**).
2. Choose who it acts as: **you**, or an AI player you may drive.
3. Give the connection a name (for example *Claude on my laptop*) and choose how long it works, then **Make connection**.
4. Copy the setup for your app. **The token is shown only once.** Then do what the tab says:
   - **Claude Code:** run the command in a terminal.
   - **Claude Desktop:** add it to `claude_desktop_config.json` (**Settings → Developer → Edit Config**) and restart Claude. This needs [Node.js](https://nodejs.org).
   - **VS Code:** add it to `.vscode/mcp.json`, or use **MCP: Open User Configuration**.
   - **Cursor:** add it to `~/.cursor/mcp.json`.
5. Ask your AI about the game: *"What's happening in my game?"*

The setup for Claude Code looks like this:

```bash
claude mcp add --transport http nordvik http://localhost:8213/mcp --header "Authorization: Bearer nmat_…"
```

**Your connections in this game** lists your tokens, with when each was last used. **Disconnect** stops one at once. A token works only for one game and one player. It stops working when you disconnect it, when it expires, when you may no longer drive that player, or when the game is deleted.

### Connecting from another computer

The address in the window is where the server listens, which works on the GM's own computer. Players connecting from elsewhere need to reach the server from their computer. The server's owner sets the address others reach it at in `appsettings.json`, so the window shows it:

```json
"Mcp": { "PublicUrl": "https://my-server.example.com/mcp" }
```

How to make the server reachable (port forwarding, a VPN such as Tailscale, a tunnel) depends on your network. Only apps with a token can connect, and the server refuses requests from other websites in a browser.

### What the AI can do

| Tool | Does |
|---|---|
| `get_game_overview` | The game, who it plays as, the other players, the maps. |
| `read_chat` | The latest chat messages it may see. |
| `send_chat` | Says something in chat, including `/w` whispers, `/gm` and the game's own commands. |
| `roll` | Rolls dice in chat, for everyone or only for the GM. |
| `list_elements` | The tokens and shapes on a map, with their properties. |
| `move_element` | Moves a token. It needs Control on the token. |
| `get_properties`, `set_property` | Reads and changes the properties of a token, a card, a map or the game. Changing one needs Edit. |
| `get_turn_order`, `end_turn` | The turn order, and ending the turn. |
| `list_actions`, `run_action` | The game's [actions](/addon-guide/actions/overview), and running one. |
| `create_action` | GMs only: writes a new action, following [the guide for AI assistants](pathname:///ai/ACTIONS.md). It's added switched off, for the GM to check. |

The AI assistant uses the same tools.

## Privacy

- **The AI assistant** sends the provider:
  - the game's name and the names of the asker and the player it acts as;
  - the question;
  - what the AI reads from the game to answer it: chat messages, tokens, properties, turn order, as far as that player may see them.

  The provider handles that under its own terms. A local model (Ollama, LM Studio) keeps it on your computer.
- **Your own AI app** gets what it reads from the game through its token: what the player it acts as may see. It handles that under its own terms (your Claude, GitHub Copilot or Cursor account).
- **Hidden values stay hidden.** Protected properties and other players' whispers never reach an AI that couldn't see them anyway.
