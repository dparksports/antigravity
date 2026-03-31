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
// MESSAGE HANDLER
// ══════════════════════════════════════════════════════════════

self.onmessage = function(e) {
  const { type, text, engine } = e.data;

  if (type === 'parse') {
    try {
      // Emit HUD thinking stream
      self.postMessage({ type: 'hud', text: '> Ingesting narrative…' });

      const recipe = parseNarrative(text);

      if (!recipe) {
        self.postMessage({ type: 'result', recipe: null });
        return;
      }

      // Trap #1 fix: Inject accurate startIndex/endIndex via indexOf
      injectAbsoluteOffsets(recipe, text);

      self.postMessage({ type: 'hud', text: '> Recipe compiled. Sending to renderer…' });
      self.postMessage({ type: 'result', recipe });
    } catch (err) {
      self.postMessage({ type: 'error', error: err.message });
    }
  }
};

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
