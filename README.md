# TapHome MCP

An [MCP](https://modelcontextprotocol.io) server that lets Claude look into a TapHome smart home: current values, why something switched, what a smart rule does, and how values developed. You ask in your own words in Claude Code or Claude Desktop, and Claude reads the answer from your Core.

**It can only read.** It has no tool that switches a device, changes the configuration or sends a request of Claude's choice.

> **Unofficial.** Personal proof of concept, not affiliated with or endorsed by TapHome. It speaks the protocol of the TapHome apps, worked out in [TapHome-Core-WS](https://github.com/SoCoxx/TapHome-Core-WS). You don't need that repository to use this one.

Example questions:
- Why was the garage light on last night?
- Which rules control the blinds in the living room, and is any of them blocked right now?
- What was the outdoor temperature over the past week?

## What you need

- **A TapHome Core in your network** and a **local Core user with admin rights**, that is, a user created in the TapHome app who doesn't sign in with a TapHome cloud account.
- **The TapHome Windows app** from the Microsoft Store on the same computer. The server reads a constant from it that the login needs (see [below](#macos-and-linux) for other systems).

## Setup in Claude Desktop

Nothing else has to be installed, not even Node.js.

1. Get `taphome-mcp-<version>.mcpb`: download it from the [latest release](https://github.com/SoCoxx/TapHome-MCP/releases/latest), or build it yourself (see [Development](#development)).
2. Double-click the file, or drag it onto Settings → Extensions in Claude Desktop, and confirm the installation.
3. Fill in the Core's IP address, the user name and the password, and turn the extension on.
4. Ask about your home in a new conversation. The first answer takes a few seconds longer, because the login is checked then.

## Setup in Claude Code

This needs **Node.js 20 or newer** ([download](https://nodejs.org)). Node.js only runs the server, no programming is involved.
```
git clone https://github.com/SoCoxx/TapHome-MCP
cd TapHome-MCP/node
node setup.mjs
```
Without git, use *Code → Download ZIP* on GitHub.

The setup asks for the Core's IP address, the user name and the password, checks them with one login, and offers to add the server to Claude Code. Then start a new conversation and ask.

Run `node setup.mjs` there again to change an answer. `node test.mjs --live` calls every tool on your Core and prints only sizes.

### macOS and Linux

Copy `TapHome.Core.Lib.Common.dll` from a Windows installation of the TapHome app (folder `TapHome.Client.Desktop.Avalonia` of the package) to your computer. In Claude Desktop, choose the file in the extension's settings; for Claude Code, run `node setup.mjs <path to the dll>`. This has not been tried yet.

## How it works

```
Claude Code / Claude Desktop  ->  this server  ->  TapHome Core
      (your Claude account)       (your computer)    (your network)
```

The server contains no AI and needs no API key. The model runs in the Claude client you connect, under the account you are signed in to there. The client starts the server on your computer and talks to it over stdin/stdout; it opens no network port.

| Tool | What it does |
|---|---|
| `find` | devices, rules, zones and categories by name, with live values |
| `explain_device` | why a device did or didn't change: log, rules, blocking conditions |
| `get_rule` | one smart rule: script, condition, status, errors, last run |
| `history` | recorded values with a summary (from the Core only, not the TapHome cloud) |
| `read_docs` | notes on rule types, priorities, error codes, interfaces and more, by topic and section |

## Privacy and safety

- **What leaves your home:** everything a tool returns (device names, values, logs, rule scripts) goes to the Claude model.
- **Credentials:** Claude Desktop keeps the password in its secure storage, and the extension never writes it to disk. The setup for Claude Code stores it unencrypted in `node/config.json`, which git ignores. The tools never return it. Passwords and tokens written inside rule scripts are masked by pattern, which can miss an unusual form.
- **Who sees what:** the server reads with the Core user you entered, so everybody who can start it sees everything that user sees.
- **Claude's other tools are not restricted.** Claude Code with a terminal can run any program on your computer. Only this server is read-only.

## Known limits

- A device's log holds about its last 40 entries. The Core keeps raw values about 5 hours, hourly averages about 8 days, and daily and monthly averages 1 year.
- After a Core update, replies can carry an `UNTESTED Core` warning until this repository is updated. `node probe/version.mjs` in the `node` folder shows whether the client still fits your Core.
- Tested with Claude Desktop and Claude Code on Windows. macOS, Linux and other MCP clients have not been tried.

## Development

The parts that don't depend on a programming language are kept apart from the code, so that the server can also be written in another language, or built into another product:

| Folder | Content |
|---|---|
| `shared/tools.json` | the tools: names, descriptions, argument schemas, exactly as `tools/list` sends them |
| `shared/instructions.md` | the instructions the server gives the model when it connects |
| `shared/docs/` | the reference notes behind `read_docs` |
| `shared/schema/` | the protocol of the Core: message classes, field numbers, enums |
| `node/` | the server in Node.js, the only implementation so far: `server.mjs` speaks MCP, `tools.mjs` runs the tools, `probe/` is the client for the Core |
| `desktop/` | manifest and icon of the Claude Desktop extension |

`shared/docs/`, `shared/schema/` and `node/probe/` are unchanged copies from TapHome-Core-WS: change them there, then run `node sync.mjs` in `node/` (`--check` only compares). `node test.mjs` runs the tests that need no Core.

`node build-mcpb.mjs` in `node/` builds the extension into `dist/`. It takes the version from `node/package.json`; raise it before a release.

## License

[MIT](LICENSE) for the code and texts written for this repository. **Exception:** it does not cover `shared/schema/taphome-schema.json`, which was extracted from the TapHome app (see [NOTICE.md](shared/schema/NOTICE.md)), nor anything else that belongs to TapHome.
