# TapHome MCP

An [MCP](https://modelcontextprotocol.io) server that lets Claude look into a TapHome smart home: current values, why something switched, what a smart rule does, and how values developed. You ask in your own words in Claude Code or Claude Desktop, and Claude reads the answer from your Core.

**It can only read.** It has no tool that switches a device, changes the configuration or sends a request of Claude's choice.

> **Unofficial.** Personal proof of concept, not affiliated with or endorsed by TapHome. It uses [TapHome-Core-WS](https://github.com/SoCoxx/TapHome-Core-WS), a client for the protocol the TapHome apps speak with the Core.

Example questions:
- Why was the garage light on last night?
- Which rules control the blinds in the living room, and is any of them blocked right now?
- What was the outdoor temperature over the past week?

## How it works

```
Claude Code / Claude Desktop  ->  this server  ->  TapHome-Core-WS tools  ->  TapHome Core
      (your Claude account)       (your computer)                             (your LAN)
```

The server contains no AI and needs no API key. The model runs in the Claude client you connect, under the account you are signed in to there. The client starts the server on your computer and talks to it over stdin/stdout; it opens no network port.

| Tool | What it does | TapHome-Core-WS tool |
|---|---|---|
| `find` | devices, rules, zones and categories by name, with live values | `find.mjs` |
| `explain_device` | why a device did or didn't change: log, rules, blocking conditions | `why.mjs` |
| `get_rule` | one smart rule: script, condition, status, errors, last run | `rule.mjs` |
| `history` | recorded values with a summary (from the Core only, not the TapHome cloud) | `history.mjs` |
| `read_docs` | notes on rule types, priorities, error codes, interfaces and more, by topic and section | the reference files of its skill |

## Setup

You need Node.js 20 or newer (there are no npm dependencies) and a TapHome Core on your LAN.

1. **Clone both repositories next to each other:**
   ```
   git clone https://github.com/SoCoxx/TapHome-Core-WS
   git clone https://github.com/SoCoxx/TapHome-MCP
   ```
   If TapHome-Core-WS is somewhere else, set the environment variable `TAPHOME_CORE_WS` to its folder.
2. **Set up TapHome-Core-WS** as its [README](https://github.com/SoCoxx/TapHome-Core-WS#setup) describes: `config.json` with the Core's address and a local admin user, then `node probe/auth.mjs`. This server uses the same configuration and stored session.
3. **Test it** in the TapHome-MCP folder: `node test.mjs --live`. It calls every tool on your Core and prints only sizes. Without `--live` it needs no Core.
4. **Connect a client.** Replace `<folder>` with the full path of the TapHome-MCP clone.
   - **Claude Code:**
     ```
     claude mcp add --scope user taphome -- node <folder>/server.mjs
     ```
   - **Claude Desktop:** in Settings → Developer → Edit Config, add the following, then restart the app. On Windows, write the path with forward slashes.
     ```json
     { "mcpServers": { "taphome": { "command": "node", "args": ["<folder>/server.mjs"] } } }
     ```

## Privacy and safety

- **What leaves your home:** everything a tool returns (device names, values, logs, rule scripts) goes to the Claude model.
- **Credentials:** those in `config.json` are never returned. Passwords and tokens written inside rule scripts are masked by pattern, which can miss an unusual form.
- **Who sees what:** the server reads with the Core user from `config.json`, so everybody who can start it sees everything that user sees.
- **Claude's other tools are not restricted.** Claude Code with a terminal can still run the write tools of TapHome-Core-WS. Only this server is read-only.

## Known limits

- A device's log holds about its last 40 entries. The Core keeps raw values about 5 hours, hourly averages about 8 days, and daily and monthly averages 1 year.
- After a Core update, replies can carry an `UNTESTED Core` warning until TapHome-Core-WS is checked against the new version (`node probe/version.mjs` there).
- Tested with Claude Code on Windows. Claude Desktop and other MCP clients should work but have not been tried.

## License

[MIT](LICENSE). It covers this repository only, not TapHome-Core-WS or anything of TapHome.
