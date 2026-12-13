# Antigravity

### The IDE Where You Stop Writing Code — and Start Directing Reality.

---

## Why Antigravity Exists

Every piece of software you use was born from a simple human wish: *"I want X to happen."*

But between that wish and a working program, there is a brutal gauntlet of syntax, compilers, stack traces, and debugging. We've spent 70 years teaching humans to speak the language of machines. Antigravity asks a different question:

**What if the machine learned to speak yours?**

Antigravity is a **post-code IDE** — an environment where you don't write functions, you narrate goals. You don't compile, you *preview*. You don't debug, you *argue*. And when the machine makes a mistake, you don't rewrite code — you issue a **Director's Note**, and the engine mathematically proves it understood your correction by replaying history.

This isn't autocomplete. This isn't a chatbot. This is an orchestration engine that transforms plain English into an interactive, mutable, and fully accountable Directed Acyclic Graph — a living storyboard you can watch execute, deliberately break, and fix through conversation.

---

## What Antigravity Does

Antigravity is a **5-stage orchestration loop** that runs entirely in your browser. No servers. No accounts. No API keys required.

### 🎬 Stage 1 — The Scenarist
*You write. It understands.*

Type a goal in plain English:

> *"Monitor my inbox, protect my sleep, wake me up only for my boss, order coffee otherwise."*

The engine distills your intent into a **Semantic Recipe** — a structured DAG with named actions, conditional branches, extracted ingredients, and a governing motif. You watch your words transform into an interactive flowchart in real time. Click any node on the canvas, and the exact phrase it came from highlights in your text.

### 🔮 Stage 2 — The Forecaster
*It shows you the future before it happens.*

Before executing anything, the engine runs a simulation and presents a **Trailer** — a cinematic preview of what it's about to do. Steps it's confident about appear in cyan. Steps it *assumed* pulse gold. Steps that conflict with your motif flash red.

### ⚡ Stage 3 — The Chronicler
*Reality unfolds — and you can break it.*

When you hit Execute, the engine walks the DAG step by step with a deliberate **1.5-second heartbeat** per node. But floating in the corner is the **Chaos Deck** — a panel of reality-breaking buttons. Mid-execution, you can kill the internet, exhaust the budget, or fast-forward to noon. The engine *adapts*. Every decision is recorded in the telemetry ledger.

### 🔍 Stage 4 — The Interrogator
*You demand an explanation. It gives one.*

A **Dual-Track Scrubber** shows what was *planned* vs what *actually happened*. Where the engine diverted, click the red button for a plain-language defense:

1. **The Origin:** *"I took this action because you said: 'protect my sleep.'"*
2. **The Divergence:** *"I did not execute it because sleep protection was active."*
3. **The Fix:** *"Issue a Director's Note below."*

No stack traces. No error codes. Just a transparent argument you can understand.

### ✂️ Stage 5 — The Continuity Editor
*You correct the machine — and it proves it understood.*

Type a Director's Note. The engine mutates the DAG *without regenerating node IDs*, performs a **Shadow Simulation**, and renders a **Retroactive Diff** with Onion Skinning.

---

## v1.2: The Durable Engine

Version 1.2 transforms Antigravity from a proof of concept into a **production-grade durable execution platform**.

### 💾 Write-Behind DurableCache (P0)
All state is written to a synchronous RAM cache at 60fps while `localForage` quietly flushes to IndexedDB in the background. The engine boots with a cinematic loading phase that hydrates the RAM cache before any module touches storage.

### 🤖 Bring Your Own Model (P1)
Connect any OpenAI-compatible LLM endpoint — Ollama, LM Studio, vLLM, or cloud APIs. The Web Worker injects tool schemas directly into the system prompt with UUID-preservation guardrails.

### 🔒 Durable HITL Checkpointing (P2)
When a hard constraint fires (budget exhausted), the engine serializes the exact cursor — node UUID, world state, execution log, and branch state — to IndexedDB and **exits the call stack cleanly**. Slam your laptop shut. Open it three days later. The engine hydrates the RAM cache, rebuilds the world, and boots directly back into the Interrogator.

### ⏰ Simulated Clock (P3)
Integer-based `time_minutes` with discrete 5-minute ticks. `advanceToTime()` fast-forwards reality by firing `SCHEDULED_TRIGGERS` at exact causality checkpoints. Supports absolute (`"10 AM"`) and relative (`"30 minutes"`) time parsing.

### 🌐 MCP Relay Bridge (P4)
A Node.js WebSocket server (`packages/relay/`) connects the browser IDE to real-world tools. **CSWSH-protected** — strict Origin validation prevents malicious sites from hijacking localhost. REST `GET /capabilities` handshake injects tool schemas (with `idempotent` flags and `compensate_with` fields) into the Worker's prompt. The Chronicler executes tools via WebSocket with a 15-second timeout.

### 🌌 Multiverse Tree (P5)
The ledger is a DAG — not a linear array. Snapshots have `parentId` pointers. Undo navigates HEAD without destroying abandoned futures. Non-idempotent MCP tools (credit card charges, emails) are 🔒 **locked** in the timeline. Time-traveling past a lock triggers a **Temporal Paradox**: the engine offers to execute compensating transactions (refund, delete) via the Relay before unlocking the branch.

### 📦 Sub-Recipes (P6)
Compose DAGs inside DAGs. Cytoscape **compound nodes** draw bounding boxes around grouped steps. Double-click to collapse/expand. A `ContextBus` (stored in the World State) passes data between tool nodes using `{{nodeId.output.key}}` templates — persisted to IndexedDB, survives F5 and time-travel. The Forecaster recursively unpacks sub-recipes to bubble up cost/time badges. The LangGraph exporter compiles each sub-recipe into an isolated `StateGraph` subgraph.

---

## Quick Start

```bash
git clone https://github.com/dparksports/antigravity.git
cd antigravity
python3 -m http.server 8080
```

Open `http://localhost:8080` in any modern browser. That's it.

No `npm install`. No `webpack`. No `docker compose`. No API keys. The entire engine runs client-side using plain ES Modules.

### Your First Storyboard

1. **Dismiss the Engine Bay** — Click *"Skip for now"* to use the built-in heuristic parser.
2. **Write your goal** — Type naturally. The DAG builds itself as you type.
3. **Preview** — Click *▶ Preview* to watch the Simulation Trailer.
4. **Execute** — Click *✓ Accept & Execute*. Watch the nodes pulse. Use the Chaos Deck to break things.
5. **Interrogate** — Click any red `✕` in the Scrubber to demand an explanation.
6. **Direct** — Submit a Director's Note. Watch the Shadow Simulation prove the fix.
7. **Multiverse** — Press `Ctrl+M` to see the timeline tree. Click to jump. 🔒 nodes require compensation.

### Optional: Connect to Real-World Tools

```bash
cd packages/relay
npm install
npm start
```

The MCP Relay boots on `ws://localhost:8080`. In the Engine Bay, choose **Option 4: MCP Relay**, click **Connect**, and 9 demo tools (email, Slack, files, payments) become available. The AI will map your narrative actions to real tool calls.

### Optional: Bring Your Own LLM

In the Engine Bay, choose **Option 3: Local LLM**. Enter your Ollama/LM Studio endpoint (e.g., `http://localhost:11434/v1`). Click **Test** to verify, then **Connect**.

---

## Architecture

```
┌──────────────────────────────────────────────────────────────────────┐
│                       ANTIGRAVITY ENGINE v1.2.7                      │
│                                                                      │
│  ┌──────────┐    ┌──────────┐    ┌────────────────────────────────┐ │
│  │ CM6      │    │ Web      │    │ Cytoscape.js DAG Canvas        │ │
│  │ Editor   │───▶│ Worker   │───▶│ + Compound Nodes (P6)          │ │
│  │          │    │ (Parser) │    │ + Expand-Collapse               │ │
│  └──────────┘    └──────────┘    │ + 🔒 Idempotency Badges (P5)   │ │
│       │               │         └────────────────────────────────┘ │
│       ▼               ▼                       │                     │
│  ┌──────────┐    ┌──────────────┐   ┌──────────────────────────┐  │
│  │ Forecast │    │ Chronicler   │   │ World Simulator          │  │
│  │ Trailer  │───▶│ 1500ms HB    │◀─▶│ + Simulated Clock (P3)   │  │
│  │ + Recur- │    │ + MCP Exec   │   │ + ContextBus (P6)        │  │
│  │   sive   │    │   (P4)       │   │ + Chaos Deck             │  │
│  └──────────┘    └──────────────┘   └──────────────────────────┘  │
│                       │                                             │
│                       ▼                                             │
│  ┌──────────┐    ┌──────────┐    ┌────────────────────────────┐   │
│  │ Dual-    │    │ DAG      │    │ MCP Relay (P4)             │   │
│  │ Track    │───▶│ Ledger   │    │ ws://localhost:8080        │   │
│  │ Scrubber │    │ (P5)     │◀──▶│ CSWSH Protected            │   │
│  └──────────┘    └──────────┘    │ 9 Tools + Compensating Txns│   │
│                                  └────────────────────────────┘   │
│                                                                     │
│  22 files · 1 Node.js package · 0 frontend deps · 100% browser     │
└──────────────────────────────────────────────────────────────────────┘
```

### Key Technical Decisions

| Decision | Why |
|----------|-----|
| **Zero build tools** | Pure ES Modules. No webpack, no Vite, no npm. Serve the folder and it works. |
| **CodeMirror 6 via esm.sh** | Loaded dynamically with `?deps=` to prevent duplicate dependency crashes. Falls back to textarea. |
| **1500ms Heartbeat** | Deliberate latency gives humans time to inject Chaos Deck mutations mid-execution. |
| **Write-Behind Cache** | Synchronous RAM reads at 60fps. Async IndexedDB writes in the background. No "Async Infection." |
| **UUID Preservation** | DAG mutations never regenerate node IDs. The Scrubber, Canvas, and Ledger never lose their mapping. |
| **Integer Time** | `time_minutes` from midnight. No floating-point drift. No timezone bugs. Pure arithmetic. |
| **DAG Ledger** | Snapshots with `parentId` pointers. Non-destructive undo. Abandoned futures survive. Git for Reality. |
| **CSWSH Protection** | WebSocket `Origin` validation prevents malicious sites from hijacking the localhost relay. |
| **ContextBus in World State** | Sub-recipe variables persisted inside the World Simulator. Survive F5, time-travel, and cursor restore. |

### Keyboard Shortcuts

| Shortcut | Action |
|----------|--------|
| `Ctrl+Z` | Undo |
| `Ctrl+Shift+Z` | Redo |
| `Ctrl+M` | Open Multiverse Timeline |
| `Esc` | Close any modal |

---

## Release History

| Version | Description |
|---------|-------------|
| **v1.0** | RC: 5-stage loop, DRY physics, branch pruning, speech GC, LangGraph export |
| **v1.1** | Undo/Redo, keyboard manager, scrubber pause, world persistence |
| **v1.2** | Write-Behind DurableCache, MODES.BOOTING, BYOM local LLM |
| **v1.2.1** | F5 session restore, undo text sync, Ollama CORS, AI mutation |
| **v1.2.2** | P2: Durable HITL Checkpointing — UUID cursors, AWAITING_DIRECTOR |
| **v1.2.3** | P2 polish + P3 Simulated Clock |
| **v1.2.4** | Pruning Paradox fix, static import, relative time parsing |
| **v1.2.5** | P4: MCP Relay — CSWSH WebSocket, 9 tools, IDE handshake, prompt injection |
| **v1.2.6** | P5: Multiverse Tree — DAG ledger, lock/unlock, compensating transactions |
| **v1.2.7** | Gap fixes + P6: Sub-Recipes, ContextBus, compound nodes, LangGraph subgraphs |

---

## The Bigger Picture

Antigravity is an experiment in a radical thesis:

> **In a post-code world, humans don't fix software by rewriting syntax. They fix software by having a well-documented, state-aware argument with the machine.**

Your intent *is* the source code. Your correction *is* the patch. And the machine's accountability report *is* the pull request.

The entire engine runs in your browser. Clone it. Break it. Direct it. Make it yours.

---

<p align="center">
  <em>"We don't need to write code to build software anymore. We just need a well-documented, state-aware argument with the machine."</em>
</p>

---

Copyright © 2026 Dan Park.
Released under the [Apache License 2.0](LICENSE).
Made with ❤️ in California.
