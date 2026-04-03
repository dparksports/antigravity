// ── ai-orchestrator-worker.js ── Web Worker for AI/Heuristic Parsing ──
// Handles all parsing in a background thread.
// Implements Trap #1 fix: LLM outputs exact_quote, Worker computes indexOf offsets.
// Implements Trap #3 fix: regex JSON extraction to strip markdown hallucinations.

// ══════════════════════════════════════════════════════════════
// INLINE UUID (Web Workers can't use ES module imports)
// ══════════════════════════════════════════════════════════════

function uuid() {
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
    const r = Math.random() * 16 | 0;
    return (c === 'x' ? r : (r & 0x3 | 0x8)).toString(16);
  });
}

// ══════════════════════════════════════════════════════════════
// v1.2 P1: BYOM ENGINE STATE
// ══════════════════════════════════════════════════════════════

let _engineMode = 'heuristic'; // 'heuristic' | 'local_llm'
let _localLLMEndpoint = null;
// v3.0 P2: Multi-Agent Swarm — per-task model routing
let _localLLMModels = { parser: 'llama3', mutator: 'llama3', healer: 'qwen2.5-coder' };

// v1.2.4 P4: MCP Tool Registry (injected by IDE after relay handshake)
let _mcpTools = [];

// ══════════════════════════════════════════════════════════════
// MESSAGE HANDLER
// ══════════════════════════════════════════════════════════════

self.onmessage = async function(e) {
  const { type, text, engine, recipe, divergenceLog, directorsNote, endpoint, model, models, tools, memories } = e.data;

  // v3.0 P2: Configure Swarm engine (multi-model routing)
  if (type === 'set_engine') {
    _engineMode = engine || 'heuristic';
    _localLLMEndpoint = endpoint || null;
    if (models) {
      _localLLMModels = { ...(_localLLMModels), ...models };
    } else if (model) {
      // Legacy single-model compat
      _localLLMModels = { parser: model, mutator: model, healer: model };
    }
    self.postMessage({ type: 'hud', text: `> Engine: ${_engineMode} | 🧠${_localLLMModels.parser} 🧬${_localLLMModels.mutator} 🤖${_localLLMModels.healer}` });
    return;
  }

  // v1.2.4 P4: Receive MCP tool capabilities from relay handshake
  if (type === 'set_mcp_tools') {
    _mcpTools = tools || [];
    const idempotent = _mcpTools.filter(t => t.idempotent).length;
    const locked = _mcpTools.filter(t => !t.idempotent).length;
    self.postMessage({
      type: 'hud',
      text: `> MCP tools loaded: ${_mcpTools.length} total (${idempotent} safe, ${locked} 🔒 locked)`,
    });
    return;
  }

  if (type === 'parse') {
    try {
      // Emit HUD thinking stream
      self.postMessage({ type: 'hud', text: '> Ingesting narrative…' });

      let result;

      if (_engineMode === 'local_llm' && _localLLMEndpoint) {
        // v1.2 P1: Parse via local LLM daemon (Ollama, LM Studio, etc.)
        self.postMessage({ type: 'hud', text: `> 🧠 Parser (${_localLLMModels.parser}) compiling recipe…` });
        result = await parseViaLocalLLM(text, memories);
      } else {
        // Default: heuristic parser
        result = parseNarrative(text);
      }

      if (!result) {
        self.postMessage({ type: 'result', recipe: null });
        return;
      }

      // Trap #1 fix: Inject accurate startIndex/endIndex via indexOf
      injectAbsoluteOffsets(result, text);

      self.postMessage({ type: 'hud', text: '> Recipe compiled. Injecting data lineage…' });
      injectDataFlowEdges(result);
      self.postMessage({ type: 'result', recipe: result });
    } catch (err) {
      self.postMessage({ type: 'error', error: err.message });
    }
  }

  // ── Fix #2: UUID-PRESERVING DAG MUTATION ──
  // The Continuity Editor sends the current recipe, the divergence log,
  // and the Director's Note. We ONLY mutate specific nodes/ingredients.
  // CRITICAL: All existing node UUIDs remain completely intact.
  else if (type === 'mutate_dag') {
    try {
      self.postMessage({ type: 'hud', text: '> Processing Director\'s Note…' });

      let mutations;

      if (_engineMode === 'local_llm' && _localLLMEndpoint) {
        // v4.0 P2: Shadow Simulation — fire 3 parallel mutations
        self.postMessage({ type: 'hud', text: `> 🧬 Mutator (${_localLLMModels.mutator}) generating 3 shadow timelines…` });

        const variants = await Promise.allSettled([
          mutateViaLocalLLM(recipe, divergenceLog, directorsNote, memories, 0.1),
          mutateViaLocalLLM(recipe, divergenceLog, directorsNote, memories, 0.5),
          mutateViaLocalLLM(recipe, divergenceLog, directorsNote, memories, 0.8),
        ]);

        mutations = variants
          .filter(v => v.status === 'fulfilled' && v.value)
          .map(v => v.value);

        // Fall back to single heuristic if all LLM calls failed
        if (mutations.length === 0) {
          mutations = [mutateDag(recipe, divergenceLog, directorsNote)];
        }
      } else {
        mutations = [mutateDag(recipe, divergenceLog, directorsNote)];
      }

      // Inject data lineage into each variant
      for (const m of mutations) { injectDataFlowEdges(m); }

      self.postMessage({ type: 'hud', text: `> ${mutations.length} timeline(s) generated.` });
      self.postMessage({
        type: 'mutation_result',
        recipe: mutations[0],  // backward compat
        recipes: mutations,    // v4.0: all variants
      });
    } catch (err) {
      self.postMessage({ type: 'error', error: err.message });
    }
  }

  // v2.0 P3: Autonomous Healing — LLM auto-corrects failed tool parameters
  else if (type === 'auto_heal') {
    const { node, error, contextBus } = e.data;

    if (_engineMode !== 'local_llm' || !_localLLMEndpoint) {
      // No LLM available — signal failure immediately
      self.postMessage({ type: 'heal_result', nodeId: null, newParameters: null, healError: 'No LLM connected for auto-heal' });
      return;
    }

    self.postMessage({ type: 'hud', text: `> 🤖 Auto-Heal (${_localLLMModels.healer}) analyzing ${node.mcp_tool} failure…` });

    try {
      const healPrompt = `You are the Auto-Heal Daemon. A tool execution failed. Look at the error and the ContextBus, and return ONLY the corrected \`parameters\` JSON object.
CRITICAL: If the parameters use \`{{node_id.output.key}}\` JSONPath templates, you MUST preserve that exact syntax!
Do NOT add explanation. Return ONLY pure JSON.

FAILED TOOL: ${node.mcp_tool}
NODE ACTION: ${node.action}
CURRENT PARAMETERS: ${JSON.stringify(node.parameters, null, 2)}
ERROR: ${error}
CONTEXT BUS: ${JSON.stringify(contextBus, null, 2)}

Return the corrected parameters JSON object:`;

      const resp = await fetch(`${_localLLMEndpoint}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: _localLLMModels.healer,
          messages: [
            { role: 'system', content: 'You are the Auto-Heal Daemon. Return ONLY a valid JSON object containing corrected tool parameters. No markdown, no explanation.' },
            { role: 'user', content: healPrompt },
          ],
          temperature: 0.1,
          max_tokens: 2048,
        }),
      });

      if (!resp.ok) {
        self.postMessage({ type: 'heal_result', nodeId: node.id, newParameters: null, healError: `LLM HTTP ${resp.status}` });
        return;
      }

      const data = await resp.json();
      const raw = data.choices?.[0]?.message?.content || '';

      // Trap 4 fix: Use the existing robust JSON extractor instead of fragile regex.
      // safeParseLLMJSON handles markdown code fences, conversational preamble, etc.
      const parsed = safeParseLLMJSON(raw);
      if (!parsed) {
        self.postMessage({ type: 'heal_result', nodeId: node.id, newParameters: null, healError: 'LLM failed to return valid JSON' });
        return;
      }

      self.postMessage({ type: 'hud', text: '> 🤖 Auto-Heal: Parameters corrected. Retrying…' });
      self.postMessage({ type: 'heal_result', nodeId: node.id, newParameters: parsed });
    } catch (healErr) {
      self.postMessage({ type: 'heal_result', nodeId: node.id, newParameters: null, healError: healErr.message });
    }
  }
};

// ══════════════════════════════════════════════════════════════
// EPISODIC MEMORY PROMPT INJECTION (v2.0 Phase 2)
// ══════════════════════════════════════════════════════════════

function buildMemoryPromptBlock(memories) {
  if (!memories || memories.length === 0) return '';
  const rules = memories.map((m, i) => `${i + 1}. "${m.text}" (${m.savedAt})`).join('\n');
  return `\n\nGLOBAL DIRECTOR PREFERENCES (Episodic Memory):\nThe following are persistent rules the Director has established across all sessions. Proactively apply these historical constraints as 'ingredients' or modified behaviors to the generated recipe structure and conditions.\n${rules}`;
}

// ══════════════════════════════════════════════════════════════
// v3.0 PHASE 1: DATA FLOW EDGE INJECTION
// ══════════════════════════════════════════════════════════════

/**
 * Scan node parameters for {{uuid.output.key}} ContextBus templates.
 * For each match, inject a data_flow edge into the recipe so the
 * renderer can visualize the lexical scoping as dashed cyan lines.
 * Existing control-flow edges are explicitly tagged.
 */
function injectDataFlowEdges(recipe) {
  if (!recipe || !recipe.script_nodes || !recipe.edges) return recipe;

  const nodeIds = new Set(recipe.script_nodes.map(n => n.id));
  // UUID regex: matches {{<uuid>.output...}} templates
  const templateRegex = /\{\{([a-f0-9\-]{36})\.output/gi;

  // Tag existing edges as control_flow
  for (const edge of recipe.edges) {
    if (!edge.type) edge.type = 'control_flow';
  }

  // Build set of existing data-flow edges to prevent duplicates
  const existingDataEdges = new Set(
    recipe.edges.filter(e => e.type === 'data_flow').map(e => `${e.source}->${e.target}`)
  );

  for (const node of recipe.script_nodes) {
    if (!node.parameters) continue;

    const paramStr = JSON.stringify(node.parameters);
    let match;
    templateRegex.lastIndex = 0; // Reset regex state

    while ((match = templateRegex.exec(paramStr)) !== null) {
      const sourceId = match[1];

      // Validate source exists in the DAG
      if (!nodeIds.has(sourceId)) continue;
      // Prevent self-loops
      if (sourceId === node.id) continue;
      // Prevent duplicate data edges
      const edgeKey = `${sourceId}->${node.id}`;
      if (existingDataEdges.has(edgeKey)) continue;

      existingDataEdges.add(edgeKey);
      recipe.edges.push({
        source: sourceId,
        target: node.id,
        label: 'data',
        type: 'data_flow',
      });
    }
  }

  return recipe;
}

// ══════════════════════════════════════════════════════════════
// v1.2 P1: LOCAL LLM PARSING (OpenAI-compatible endpoint)
// ══════════════════════════════════════════════════════════════

async function parseViaLocalLLM(text, memories = []) {
  let systemPrompt = `You are a Semantic Recipe Compiler. Given a natural language directive, extract a JSON object with these fields:
- motif: The overarching theme/constraint (string)
- ingredients: Array of { id, type ("resource"|"constraint"|"preference"), definition }
- script_nodes: Array of { id, action, origin_quote (exact substring from input), is_assumption (boolean), required_ingredients (string array), condition (null or { type: "if"|"else", condition: string }), plot_anchor (boolean) }
- edges: Array of { source (node id), target (node id), label }

Return ONLY valid JSON. No markdown, no explanation.`;

  // P4: Inject MCP tool capabilities into the prompt
  if (_mcpTools.length > 0) {
    const toolList = _mcpTools.map(t =>
      `- ${t.name}: ${t.description} [idempotent: ${t.idempotent}]${t.compensate_with ? ` [compensate: ${t.compensate_with}]` : ''}`
    ).join('\n');

    systemPrompt += `\n\nAVAILABLE MCP TOOLS:\n${toolList}\n\nIMPORTANT: When generating script_nodes, if an action maps to one of these tools, add these fields:
- "mcp_tool": the exact tool name from the list above
- "idempotent": boolean matching the tool's idempotent flag
- "parameters": object matching the tool's parameter schema
Only map to tools listed above. If no tool matches, omit these fields.

DATA FLOW: To pass data between tool nodes, use double curly brace templates in parameters referencing the source node's UUID:
  Example: { "body": "{{source_node_id.output.file_content}}" }
The engine will hydrate these templates from the ContextBus at execution time.

SUB-RECIPES: If the user groups multiple steps into a named block (e.g., "Morning Routine: ..."), add:
- A "sub_recipes" array at the recipe root: [{ "id": "uuid", "name": "Morning Routine" }]
- A "sub_recipe_id" field on each child node pointing to the sub-recipe's UUID

TRIGGER NODES (v3.0): If the very first action in the narrative represents waiting for an external asynchronous event to occur (e.g., "Monitor my inbox", "When I receive a Slack message", "When a file is uploaded"), mark that specific script_node with: "is_trigger": true
Only the FIRST event-listener node should be a trigger. Downstream reaction nodes are normal nodes.`;
  }

  // v2.0 Phase 2: Inject episodic memories as global preferences
  systemPrompt += buildMemoryPromptBlock(memories);

  try {
    const resp = await fetch(`${_localLLMEndpoint}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: _localLLMModels.parser,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: text },
        ],
        temperature: 0.1,
        max_tokens: 4096,
      }),
    });

    if (!resp.ok) {
      self.postMessage({ type: 'hud', text: `> LLM error: HTTP ${resp.status}. Falling back to heuristic.` });
      return parseNarrative(text);
    }

    const data = await resp.json();
    const content = data.choices?.[0]?.message?.content || '';

    // Extract JSON (strip markdown fences if present)
    const jsonMatch = content.match(/```(?:json)?\s*([\s\S]*?)```/) || [null, content];
    const jsonStr = jsonMatch[1].trim();

    try {
      const parsed = JSON.parse(jsonStr);

      // Ensure all nodes have UUIDs
      if (parsed.script_nodes) {
        for (const node of parsed.script_nodes) {
          if (!node.id) node.id = uuid();
        }
      }
      if (parsed.ingredients) {
        for (const ing of parsed.ingredients) {
          if (!ing.id) ing.id = uuid();
        }
      }

      self.postMessage({ type: 'hud', text: `> 🧠 Parser (${_localLLMModels.parser}) compiled successfully.` });
      return parsed;
    } catch (parseErr) {
      self.postMessage({ type: 'hud', text: `> LLM returned invalid JSON. Falling back to heuristic.` });
      return parseNarrative(text);
    }
  } catch (fetchErr) {
    self.postMessage({ type: 'hud', text: `> Connection failed: ${fetchErr.message}. Falling back.` });
    return parseNarrative(text);
  }
}

// ══════════════════════════════════════════════════════════════
// v1.2 P1: LOCAL LLM DAG MUTATION
// ══════════════════════════════════════════════════════════════

async function mutateViaLocalLLM(recipe, divergenceLog, directorsNote, memories = [], temperature = 0.1) {
  let systemPrompt = `You are a DAG Mutation Engine. You will receive:
1. A JSON Semantic Recipe (the current DAG)
2. A divergence log (what went wrong during execution)
3. A Director's Note (the human's fix instruction)

Your job: Apply the Director's Note to the recipe JSON. Return the COMPLETE modified recipe JSON.
${temperature > 0.3 ? '\nBe CREATIVE with your approach. Consider alternative strategies like adding new compensating steps, relaxing constraints, or restructuring the flow.' : ''}

CRITICAL RULES:
- PRESERVE ALL EXISTING node "id" and ingredient "id" fields EXACTLY. Do NOT change any UUIDs.
- You may modify action text, add new nodes (with new UUIDs), add ingredients, or modify conditions.
- You may NOT delete nodes that are marked as plot_anchor: true.
- Return ONLY valid JSON. No markdown, no explanation.`;

  // v2.0 Phase 2: Inject episodic memories as global preferences
  systemPrompt += buildMemoryPromptBlock(memories);

  const userMsg = `RECIPE:
${JSON.stringify(recipe, null, 2)}

DIVERGENCE LOG:
${JSON.stringify(divergenceLog, null, 2)}

DIRECTOR'S NOTE:
"${directorsNote}"

Apply the Director's Note and return the complete mutated recipe JSON.`;

  try {
    const resp = await fetch(`${_localLLMEndpoint}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: _localLLMModels.mutator,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userMsg },
        ],
        temperature,
        max_tokens: 8192,
      }),
    });

    if (!resp.ok) {
      self.postMessage({ type: 'hud', text: `> LLM mutation error: HTTP ${resp.status}. Falling back.` });
      return mutateDag(recipe, divergenceLog, directorsNote);
    }

    const data = await resp.json();
    const content = data.choices?.[0]?.message?.content || '';
    const jsonMatch = content.match(/```(?:json)?\s*([\s\S]*?)```/) || [null, content];

    try {
      const mutated = JSON.parse(jsonMatch[1].trim());

      // Verify UUID preservation
      const originalIds = new Set(recipe.script_nodes.map(n => n.id));
      const mutatedIds = new Set((mutated.script_nodes || []).map(n => n.id));
      const preserved = [...originalIds].filter(id => mutatedIds.has(id)).length;

      if (preserved < originalIds.size * 0.5) {
        self.postMessage({ type: 'hud', text: `> LLM destroyed too many UUIDs (${preserved}/${originalIds.size}). Falling back.` });
        return mutateDag(recipe, divergenceLog, directorsNote);
      }

      self.postMessage({ type: 'hud', text: `> 🧬 Mutator (${_localLLMModels.mutator}) mutation successful (${preserved}/${originalIds.size} UUIDs preserved).` });
      return mutated;
    } catch (parseErr) {
      self.postMessage({ type: 'hud', text: `> LLM returned invalid JSON. Falling back.` });
      return mutateDag(recipe, divergenceLog, directorsNote);
    }
  } catch (fetchErr) {
    self.postMessage({ type: 'hud', text: `> Mutation connection failed. Falling back.` });
    return mutateDag(recipe, divergenceLog, directorsNote);
  }
}

// ══════════════════════════════════════════════════════════════
// TRAP #1 FIX: Inject absolute character offsets via indexOf
// The AI/heuristic outputs exact_quote strings. We use standard
// JS string math to compute infallible offsets.
// ══════════════════════════════════════════════════════════════

function injectAbsoluteOffsets(recipe, fullText) {
  const lowerText = fullText.toLowerCase();
  const usedRanges = []; // Track used ranges to handle duplicate quotes

  for (const node of recipe.script_nodes) {
    const quote = node.origin_quote;
    if (!quote) {
      node.startIndex = -1;
      node.endIndex = -1;
      continue;
    }

    const lowerQuote = quote.toLowerCase();
    
    // Find the first occurrence that hasn't been claimed
    let searchFrom = 0;
    let idx = -1;
    
    while (true) {
      idx = lowerText.indexOf(lowerQuote, searchFrom);
      if (idx === -1) break;
      
      // Check if this range overlaps with a previously claimed range
      const end = idx + quote.length;
      const overlaps = usedRanges.some(r => idx < r.end && end > r.start);
      
      if (!overlaps) {
        usedRanges.push({ start: idx, end });
        break;
      }
      
      searchFrom = idx + 1;
    }

    node.startIndex = idx;
    node.endIndex = idx !== -1 ? idx + quote.length : -1;
  }
}

// ══════════════════════════════════════════════════════════════
// TRAP #3 FIX: Strip markdown hallucinations from LLM output
// ══════════════════════════════════════════════════════════════

function sanitizeLLMOutput(rawOutput) {
  // Strip markdown code fences
  let cleaned = rawOutput.trim();
  
  // Remove ```json ... ``` or ``` ... ```
  cleaned = cleaned.replace(/^```(?:json|javascript|js)?\s*\n?/i, '');
  cleaned = cleaned.replace(/\n?```\s*$/i, '');
  
  // Try to extract JSON object or array
  const jsonMatch = cleaned.match(/(\{[\s\S]*\}|\[[\s\S]*\])/);
  if (jsonMatch) {
    cleaned = jsonMatch[1];
  }
  
  return cleaned;
}

function safeParseLLMJSON(rawOutput) {
  const sanitized = sanitizeLLMOutput(rawOutput);
  try {
    return JSON.parse(sanitized);
  } catch (e) {
    console.warn('Failed to parse LLM JSON output:', e.message);
    return null;
  }
}

// ══════════════════════════════════════════════════════════════
// HEURISTIC PARSER (Tier 1 — Fast Fallback)
// ══════════════════════════════════════════════════════════════

const MOTIF_KEYWORDS = ['protect','ensure','prioritize','maximize','minimize','never','always','avoid','maintain','preserve','guard','secure','optimize','balance','focus','respect','honor','safeguard','automate','streamline'];
const RESOURCE_KEYWORDS = ['inbox','email','calendar','api','server','database','app','phone','slack','discord','twitter','github','webhook','service','account','device','sensor','camera','browser','website','dashboard','notification','alarm','timer','spotify','alexa','siri','assistant','bot','coffee','uber','lyft','doordash'];
const CONSTRAINT_KEYWORDS = ['budget','limit','max','only','within','under','before','after','between','hours','minutes','daily','weekly','monthly','deadline','never','except','unless','restrict','cap','cost','price','dollars','$'];
const ACTION_VERBS = ['monitor','check','watch','scan','read','fetch','get','retrieve','send','post','push','notify','alert','warn','email','message','call','ring','wake','alarm','trigger','activate','start','begin','stop','pause','disable','cancel','delete','remove','clear','order','buy','purchase','subscribe','book','reserve','schedule','filter','sort','categorize','organize','tag','label','flag','log','record','track','save','store','archive','backup','analyze','compare','evaluate','assess','measure','calculate','open','close','toggle','switch','update','refresh','sync','protect','block','mute','silence','snooze','ignore','skip','connect','link','integrate','create','generate','build','make','set','configure','deploy','transform','convert','translate','summarize','extract','parse','wait','delay','queue','retry'];

function parseNarrative(text) {
  if (!text || text.trim().length < 5) return null;

  self.postMessage({ type: 'hud', text: '> Scanning for motif…' });
  const motif = extractMotif(text);

  self.postMessage({ type: 'hud', text: '> Extracting ingredients (resources + constraints)…' });
  const ingredients = extractIngredients(text);

  self.postMessage({ type: 'hud', text: '> Building script nodes…' });
  const scriptNodes = extractScriptNodes(text);

  if (scriptNodes.length === 0) return null;

  self.postMessage({ type: 'hud', text: '> Detecting logical gaps (assumptions)…' });
  const withAssumptions = insertAssumptions(scriptNodes, text);

  self.postMessage({ type: 'hud', text: '> Wiring DAG edges…' });
  const edges = buildDAGEdges(withAssumptions);

  return {
    motif,
    ingredients,
    script_nodes: withAssumptions,
    edges,
    metadata: {
      parsed_at: new Date().toISOString(),
      source_length: text.length,
      parser: 'heuristic-v1',
      revision_history: []
    }
  };
}

// ── Motif Extraction ──

function extractMotif(text) {
  const sentences = text.split(/(?<=[.!?])\s+|\n+/).filter(s => s.trim().length > 0);
  let best = '', bestScore = -1;

  for (const s of sentences) {
    let score = 0;
    const l = s.toLowerCase();
    for (const kw of MOTIF_KEYWORDS) if (l.includes(kw)) score += 3;
    const firstWord = l.trim().split(/\s+/)[0];
    if (ACTION_VERBS.includes(firstWord)) score += 2;
    if (l.includes(' my ')) score += 1;
    const wordCount = s.split(/\s+/).length;
    if (wordCount >= 4 && wordCount <= 15) score += 2;
    if (wordCount > 15) score -= 1;
    for (const kw of CONSTRAINT_KEYWORDS) if (l.includes(kw)) score += 1;
    if (score > bestScore) { bestScore = score; best = s.trim(); }
  }

  if (bestScore < 2) {
    best = 'Execute the user\'s intent autonomously while respecting all stated constraints.';
  }

  return best;
}

// ── Ingredient Extraction ──

function extractIngredients(text) {
  const ingredients = [];
  const lower = text.toLowerCase();
  const seen = new Set();

  for (const kw of RESOURCE_KEYWORDS) {
    if (lower.includes(kw) && !seen.has(kw)) {
      seen.add(kw);
      ingredients.push({ id: uuid(), type: 'resource', definition: capitalize(kw) });
    }
  }

  // Money
  const money = text.match(/\$\d+(?:\.\d{2})?/g);
  if (money) {
    for (const m of money) {
      if (!seen.has(m)) {
        seen.add(m);
        ingredients.push({ id: uuid(), type: 'constraint', definition: `Budget limit: ${m}` });
      }
    }
  }

  // Time constraints
  const times = [...text.matchAll(/\b(\d{1,2}:\d{2}\s*(?:am|pm)?)\b/gi)];
  for (const m of times) {
    const t = m[0].trim();
    if (!seen.has(t.toLowerCase())) {
      seen.add(t.toLowerCase());
      ingredients.push({ id: uuid(), type: 'constraint', definition: `Time: ${t}` });
    }
  }

  // Named persons (simple heuristic: "my X" patterns)
  const personPatterns = text.match(/\bmy\s+(boss|manager|wife|husband|partner|mom|dad|family|doctor|team|client)\b/gi);
  if (personPatterns) {
    for (const p of personPatterns) {
      const key = p.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        ingredients.push({ id: uuid(), type: 'constraint', definition: `Key person: ${capitalize(p)}` });
      }
    }
  }

  return ingredients;
}

// ── Script Node Extraction ──

function extractScriptNodes(text) {
  // Phase 1: Split on sentence boundaries, semicolons, newlines
  const sentenceParts = text
    .split(/(?<=[.!?])\s+|;\s*|\n+/)
    .filter(s => s.trim().length > 3);

  // Phase 2: Further split on commas — this handles "Monitor X, protect Y, wake Z"
  const clauses = [];
  for (const part of sentenceParts) {
    // Split on commas
    const commaParts = part.split(/,\s*/);
    
    if (commaParts.length <= 1) {
      // No commas — try splitting on conjunctions
      const conjParts = part.split(/\s+(?:and then|and|but|then|or else|or)\s+/i);
      for (const cp of conjParts) {
        if (cp.trim().length > 3) clauses.push(cp.trim());
      }
    } else {
      // Has commas — check if each part starts with an action verb
      for (let ci = 0; ci < commaParts.length; ci++) {
        let frag = commaParts[ci].trim();
        
        // Strip leading conjunctions
        frag = frag.replace(/^(and\s+|but\s+|then\s+|or\s+|otherwise\s+|else\s+)/i, '').trim();
        
        if (frag.length > 3) {
          clauses.push(frag);
        }
      }
    }
  }

  const nodes = [];

  for (const clause of clauses) {
    const action = extractAction(clause);
    if (!action) continue;

    const condition = detectCondition(clause);
    const lower = clause.toLowerCase();
    const relatedIngredients = RESOURCE_KEYWORDS.filter(kw => lower.includes(kw));

    nodes.push({
      id: uuid(),
      action,
      origin_quote: clause,      // exact_quote for Trap #1
      exact_quote: clause,       // duplicate field for clarity
      is_assumption: false,
      required_ingredients: relatedIngredients,
      condition,
      plot_anchor: false,
      directors_notes: []
    });
  }

  return nodes;
}

function extractAction(clause) {
  const lower = clause.toLowerCase().trim();
  for (const verb of ACTION_VERBS) {
    const idx = lower.indexOf(verb);
    if (idx !== -1) {
      const phrase = clause.substring(idx).replace(/[.!?]+$/, '').trim();
      return capitalize(phrase);
    }
  }
  const cleaned = clause.replace(/^(and|then|also|next|finally|first|but)\s+/i, '').replace(/[.!?]+$/, '').trim();
  return cleaned.length > 3 ? capitalize(cleaned) : null;
}

function detectCondition(clause) {
  const lower = clause.toLowerCase();
  
  const ifMatch = lower.match(/\b(if|when|whenever|only\s+(?:for|if|when))\s+(.+)/i);
  if (ifMatch) return { type: 'if', condition: ifMatch[2].trim() };
  
  if (/\b(otherwise|else)\b/i.test(lower)) return { type: 'else', condition: clause.trim() };
  
  const unlessMatch = lower.match(/\bunless\s+(.+)/i);
  if (unlessMatch) return { type: 'unless', condition: unlessMatch[1].trim() };

  return null;
}

// ── Assumption Gap Detection ──

function insertAssumptions(nodes, fullText) {
  const result = [];
  const lower = fullText.toLowerCase();

  for (let i = 0; i < nodes.length; i++) {
    if (i > 0) {
      const prev = nodes[i - 1].action.toLowerCase();
      const curr = nodes[i].action.toLowerCase();

      // Gap: monitoring → alerting without evaluation
      if ((prev.includes('monitor') || prev.includes('check') || prev.includes('watch') || prev.includes('scan')) &&
          (curr.includes('wake') || curr.includes('alert') || curr.includes('notify') || curr.includes('call') || curr.includes('ring'))) {
        if (!lower.includes('determine') && !lower.includes('identify') && !lower.includes('evaluate') && !lower.includes('filter')) {
          result.push({
            id: uuid(),
            action: 'Determine the sender/source and evaluate priority',
            origin_quote: 'Inferred: monitoring → alerting requires evaluation',
            exact_quote: '',
            is_assumption: true,
            required_ingredients: [],
            condition: null,
            plot_anchor: false,
            directors_notes: []
          });
        }
      }

      // Gap: ordering without specifying vendor
      if (curr.includes('order') && !lower.includes('from ') && !lower.includes('via ')) {
        result.push({
          id: uuid(),
          action: 'Select preferred vendor/service for ordering',
          origin_quote: 'Inferred: ordering requires choosing a vendor',
          exact_quote: '',
          is_assumption: true,
          required_ingredients: [],
          condition: null,
          plot_anchor: false,
          directors_notes: []
        });
      }
    }
    result.push(nodes[i]);
  }

  return result;
}

// ── DAG Edge Construction ──

function buildDAGEdges(nodes) {
  const edges = [];
  for (let i = 1; i < nodes.length; i++) {
    const node = nodes[i];
    const prev = nodes[i - 1];

    if (node.condition && node.condition.type === 'else') {
      // Connect "else" branches to the parent of the most recent "if" node
      let connected = false;
      for (let j = i - 1; j >= 0; j--) {
        if (nodes[j].condition && nodes[j].condition.type === 'if') {
          const parentEdge = edges.find(e => e.target === nodes[j].id);
          if (parentEdge) {
            edges.push({ source: parentEdge.source, target: node.id, label: 'else' });
          } else if (j > 0) {
            edges.push({ source: nodes[j - 1].id, target: node.id, label: 'else' });
          }
          connected = true;
          break;
        }
      }
      if (!connected) {
        edges.push({ source: prev.id, target: node.id, label: 'else' });
      }
    } else {
      const label = node.condition?.type === 'if' ? 'if' : 'then';
      edges.push({ source: prev.id, target: node.id, label });
    }
  }
  return edges;
}

// ── Helpers ──

function capitalize(str) {
  return str.charAt(0).toUpperCase() + str.slice(1);
}

// ══════════════════════════════════════════════════════════════
// FIX #2: UUID-PRESERVING DAG MUTATION
// The Continuity Editor's heuristic mutation engine.
// CRITICAL: ALL existing node UUIDs remain intact.
// Only modifies specific script_nodes or ingredients.
// ══════════════════════════════════════════════════════════════

function mutateDag(recipe, divergenceLog, directorsNote) {
  // Deep clone to avoid side effects
  const mutated = JSON.parse(JSON.stringify(recipe));
  const note = directorsNote.toLowerCase();

  // Find the node that diverged
  let targetNode = null;
  if (divergenceLog && divergenceLog.matched_step_id) {
    targetNode = mutated.script_nodes.find(n => n.id === divergenceLog.matched_step_id);
  }

  // ── Strategy 1: Constraint relaxation ──
  // "X doesn't violate Y", "X is fine", "allow X"
  if (note.includes("doesn't violate") || note.includes('does not violate') ||
      note.includes('is fine') || note.includes('is okay') || note.includes('allow')) {
    mutated.ingredients.push({
      id: uuid(),
      type: 'constraint',
      definition: `Director Override: ${directorsNote}`,
    });

    // If the note relaxes a specific motif constraint, annotate the target node
    if (targetNode) {
      if (!targetNode.directors_notes) targetNode.directors_notes = [];
      targetNode.directors_notes.push({
        id: uuid(),
        text: directorsNote,
        timestamp: new Date().toISOString(),
      });
    }
  }

  // ── Strategy 2: Specification injection ──
  // "leave it on the porch", "use X instead", "deliver to Y"
  else if (note.includes('leave') || note.includes('instead') || note.includes('deliver') ||
           note.includes('use ') || note.includes('set ') || note.includes('change ')) {
    // Add as an ingredient constraint
    mutated.ingredients.push({
      id: uuid(),
      type: 'constraint',
      definition: `Specification: ${directorsNote}`,
    });

    // Modify the target node action if it exists
    if (targetNode) {
      targetNode.action = `${targetNode.action} [Override: ${directorsNote}]`;
      targetNode.plot_anchor = true; // Lock this step
      if (!targetNode.directors_notes) targetNode.directors_notes = [];
      targetNode.directors_notes.push({
        id: uuid(),
        text: directorsNote,
        timestamp: new Date().toISOString(),
      });
    }
  }

  // ── Strategy 3: Step skip/add ──
  // "skip X", "don't do X", "add a step for Y"
  else if (note.includes('skip') || note.includes("don't do") || note.includes('remove')) {
    if (targetNode) {
      targetNode.action = `[SKIPPED by Director] ${targetNode.action}`;
      targetNode.is_assumption = false;
    }
  }

  // ── Strategy 4: Conditional modification ──
  // "only if", "unless", "but only when"
  else if (note.includes('only if') || note.includes('unless') || note.includes('but only')) {
    if (targetNode) {
      targetNode.action = `${targetNode.action} (${directorsNote})`;
      targetNode.plot_anchor = true;
      if (!targetNode.directors_notes) targetNode.directors_notes = [];
      targetNode.directors_notes.push({
        id: uuid(),
        text: directorsNote,
        timestamp: new Date().toISOString(),
      });
    }
    mutated.ingredients.push({
      id: uuid(),
      type: 'constraint',
      definition: `Conditional: ${directorsNote}`,
    });
  }

  // ── Fallback: General constraint addition ──
  else {
    mutated.ingredients.push({
      id: uuid(),
      type: 'constraint',
      definition: `Director's Note: ${directorsNote}`,
    });
    if (targetNode) {
      if (!targetNode.directors_notes) targetNode.directors_notes = [];
      targetNode.directors_notes.push({
        id: uuid(),
        text: directorsNote,
        timestamp: new Date().toISOString(),
      });
    }
  }

  // Bump metadata
  if (!mutated.metadata) mutated.metadata = {};
  if (!mutated.metadata.revision_history) mutated.metadata.revision_history = [];
  mutated.metadata.revision_history.push({
    id: uuid(),
    type: 'directors_note',
    note: directorsNote,
    target_node_id: targetNode?.id || null,
    divergence_type: divergenceLog?.execution_status || null,
    timestamp: new Date().toISOString(),
  });

  return mutated;
}
