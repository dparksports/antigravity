# Antigravity Storyboard Engine

The Antigravity Storyboard Engine is a client-side IDE for natural language narrative-to-DAG orchestration. It transforms plain-language directives into interactive, mutable, and accountable Directed Acyclic Graphs (DAGs) — a "Living Storyboard" for orchestrating complex real-world goals.

## Architecture: The 5-Stage Orchestration Loop

This engine operates on a strict "post-code, pure intent" philosophy across 5 distinct stages:

1. **The Scenarist (Parsing & Storyboarding)**
   - The Director types a natural language goal.
   - The engine (via Web Worker heuristic parsing) distills this into a Semantic Recipe (Motif, Ingredients, Script Nodes).
   - Generates a rich, interactive Cytoscape.js DAG with clear assumption branching.

2. **The Forecaster (Simulation Trailer)**
   - Simulates the DAG against world parameters before execution.
   - Generates a cinematic "trailer" highlighting confirmed steps (cyan), assumed steps requiring verification (gold), and detected conflicts (red).

3. **The Chronicler (Execution & Telemetry)**
   - Walks the DAG in topological order with a deliberate "heartbeat" latency.
   - Allows mid-flight world state mutations via the **Chaos Deck**.
   - Strict accountability: Every action is logged as a telemetry event.

4. **The Interrogator (Accountability Dialog)**
   - If the AI diverts from the script (e.g., due to budget or sleep protection rules), you can click the divergence in the Dual-Track Scrubber timeline to demand an explanation.
   - The AI formulates a plain-language, three-part defense (The Origin, The Divergence, The Fix).

5. **The Continuity Editor (DAG Mutation)**
   - You can issue a "Director's Note" to correct behavior.
   - The engine generates a **Retroactive Diff**: a shadow simulation of what *would* have happened under the new rule, rendered with Onion Skinning.

## Key Technical Features

- **Zero-Build, Pure ESM**: The entire architecture is built with plain ES Modules, requiring zero bundlers.
- **Client-Side execution**: Fully local processing ensures privacy and maximum responsiveness.
- **Sparse Array Visualization**: Dual-Track timeline cleanly aligns Expected vs Reality, factoring in skipped/deferred steps.
- **Shadow Simulation**: Robust state forking prevents historical snapshots from corrupting active state.
- **Textarea+Overlay Editing**: Employs an exact absolute-offset mapping to support bidirectional "Thread Puller" highlights between the canvas and script.

## Getting Started

1. Clone the repository.
2. Serve the directory using any static file server:
   ```bash
   python3 -m http.server 8080
   ```
3. Open `http://localhost:8080` in your browser.

## Tech Stack
- Vanilla JavaScript (ESM)
- Cytoscape.js (DAG visualization)
- Web Workers (Background AI inference layer)
- `speechSynthesis` API (Companion Voice)

## License
Apache License 2.0
