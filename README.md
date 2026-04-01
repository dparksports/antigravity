# Antigravity

### The IDE Where You Stop Writing Code — and Start Directing Reality.

---

## Why Antigravity Exists

Every piece of software you use was born from a simple human wish: *"I want X to happen."*

But between that wish and a working program, there is a brutal gauntlet of syntax, compilers, stack traces, and debugging. We've spent 70 years teaching humans to speak the language of machines. Antigravity asks a different question:

**What if the machine learned to speak yours?**

Antigravity is a working prototype of a **post-code IDE** — an environment where you don't write functions, you narrate goals. You don't compile, you *preview*. You don't debug, you *argue*. And when the machine makes a mistake, you don't rewrite code — you issue a **Director's Note**, and the engine mathematically proves it understood your correction by replaying history.

This isn't autocomplete. This isn't a chatbot. This is an orchestration engine that transforms plain English into an interactive, mutable, and fully accountable Directed Acyclic Graph — a living storyboard you can watch execute, deliberately break, and fix through conversation.

---

## What Antigravity Does

Antigravity is a **5-stage orchestration loop** that runs entirely in your browser. No servers. No accounts. No API keys required.

### 🎬 Stage 1 — The Scenarist
*You write. It understands.*

Type a goal in plain English:

> *"Monitor my inbox, protect my sleep, wake me up only for my boss, order coffee otherwise."*

The engine instantly distills your intent into a **Semantic Recipe** — a structured DAG (Directed Acyclic Graph) with named actions, conditional branches, extracted ingredients, and a governing motif. You watch your words transform into an interactive flowchart in real time. Click any node on the canvas, and the exact phrase it came from highlights in your text. Click the text, and the node glows.

### 🔮 Stage 2 — The Forecaster
*It shows you the future before it happens.*

Before executing anything, the engine runs a simulation and presents a **Trailer** — a cinematic preview of what it's about to do. Steps it's confident about appear in cyan. Steps it *assumed* (because you didn't say them explicitly) pulse gold. Steps that might conflict with your motif flash red.

You review the trailer. You accept, or you revise. Nothing executes until you say so.

### ⚡ Stage 3 — The Chronicler
*Reality unfolds — and you can break it.*

When you hit Execute, the engine walks the DAG step by step with a deliberate **1.5-second heartbeat** per node. You watch each node pulse on the canvas as the Chronicler evaluates it against the simulated world.

But here's the twist: floating in the corner is the **Chaos Deck** — a panel of reality-breaking buttons. Mid-execution, you can:
- Kill the internet
- Exhaust the budget
- Have the boss send an urgent email
- Fast-forward to noon

The engine doesn't crash. It *adapts*. It detects the new constraint, logs the divergence with a causal explanation, and moves on. Every decision is recorded in the telemetry ledger.

### 🔍 Stage 4 — The Interrogator
*You demand an explanation. It gives one.*

After execution, you see the **Dual-Track Scrubber** — a timeline showing what was *planned* (Track A) versus what *actually happened* (Track B), aligned row by row. Where the engine diverted, a glowing red button appears in the gap.

Click it, and the engine opens the **Interrogation Dialog** — a plain-language, three-part defense:

1. **The Origin:** *"I took this action because you said: 'protect my sleep.'"*
2. **The Divergence:** *"However, I did not execute it because sleep protection was active and notifications were muted."*
3. **The Fix:** *"If you want to override this, issue a Director's Note below."*

No stack traces. No error codes. Just a transparent argument you can actually understand.

### ✂️ Stage 5 — The Continuity Editor
*You correct the machine — and it proves it understood.*

Type a Director's Note:

> *"Ordering coffee doesn't violate sleep. Just leave it on the porch."*

The engine absorbs your correction. It mutates the DAG *without regenerating any node IDs*, preserving the entire execution history. Then it performs a **Shadow Simulation** — a headless replay of yesterday's execution using the original world state, but with the new rule applied.

The result is a **Retroactive Diff** rendered with **Onion Skinning**: the old failed path fades to a ghost, and the new successful path glows violet. You see, mathematically, that the fix works.

Accept the change. The loop closes. The engine is smarter now.

---

## How to Use It

### Quick Start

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

### Optional: Bring Your Own AI

The Engine Bay supports API keys for cloud LLMs (OpenAI, Anthropic) or local WebLLM inference. These enhance the parser but are not required — the built-in heuristic engine handles the full 5-stage loop on its own.

---

## Architecture at a Glance

```
┌─────────────────────────────────────────────────────────────┐
│                    ANTIGRAVITY ENGINE                        │
│                                                             │
│  ┌──────────┐    ┌──────────┐    ┌──────────────────────┐  │
│  │ CM6      │    │ Web      │    │ Cytoscape.js         │  │
│  │ Editor   │───▶│ Worker   │───▶│ DAG Canvas           │  │
│  │          │    │ (Parser) │    │                      │  │
│  └──────────┘    └──────────┘    └──────────────────────┘  │
│       │                                    │                │
│       ▼                                    ▼                │
│  ┌──────────┐    ┌──────────┐    ┌──────────────────────┐  │
│  │ Forecast │    │Chronicler│    │ World Simulator      │  │
│  │ Trailer  │───▶│ 1500ms   │◀──▶│ + Chaos Deck         │  │
│  │          │    │ Heartbeat│    │                      │  │
│  └──────────┘    └──────────┘    └──────────────────────┘  │
│                       │                                     │
│                       ▼                                     │
│  ┌──────────┐    ┌──────────┐    ┌──────────────────────┐  │
│  │ Dual-    │    │Interro-  │    │ Continuity Editor    │  │
│  │ Track    │───▶│ gator    │───▶│ + Shadow Simulation  │  │
│  │ Scrubber │    │ Dialog   │    │ + Onion Skinning     │  │
│  └──────────┘    └──────────┘    └──────────────────────┘  │
│                                                             │
│  19 files · 0 dependencies · 0 build tools · 100% browser  │
└─────────────────────────────────────────────────────────────┘
```

### Key Technical Decisions

| Decision | Why |
|----------|-----|
| **Zero build tools** | The engine uses pure ES Modules. No webpack, no Vite, no npm. Serve the folder and it works. |
| **CodeMirror 6 via esm.sh** | Loaded dynamically with `?deps=` to prevent duplicate dependency crashes. Falls back to textarea if it fails. |
| **1500ms Heartbeat** | Deliberate latency between DAG nodes gives humans time to inject Chaos Deck mutations mid-execution. |
| **structuredClone snapshots** | The Chronicler captures pristine world state before every evaluation. The Shadow Simulation replays mutations against these historical states — never the corrupted present. |
| **UUID preservation** | When the Director's Note mutates the DAG, all existing node IDs survive. The Scrubber, Canvas, and Retroactive Diff never lose their mapping. |

---

## The Bigger Picture

Antigravity is an experiment in a radical thesis:

> **In a post-code world, humans don't fix software by rewriting syntax. They fix software by having a well-documented, state-aware argument with the machine.**

Every developer has had this experience: you know *exactly* what the bug is and *exactly* how to fix it — but translating that knowledge into the correct 14-character code change takes an hour of context-switching, file-hunting, and compilation cycles.

Antigravity eliminates that translation layer. Your intent *is* the source code. Your correction *is* the patch. And the machine's accountability report *is* the pull request.

This is not a finished product. It is a proof of concept — a working demonstration that the loop can be sealed. That narrative can become DAG, DAG can become execution, execution can become telemetry, telemetry can become debate, and debate can become a better DAG.

The entire engine runs in your browser. Clone it. Break it. Direct it. Make it yours.

---

## License

Apache License 2.0

---

<p align="center">
  <em>"We don't need to write code to fix software. We just need to have a well-documented argument with the machine."</em>
</p>
