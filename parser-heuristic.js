// ── parser.js ── The Scenarist: Heuristic Narrative-to-DAG Parser ──
// This is the last-resort fallback parser for low-end devices.
// It extracts motif, ingredients, and script_nodes from unstructured text.

import { uuid } from './utils.js';

// ── Keyword dictionaries ──

const MOTIF_KEYWORDS = [
  'protect', 'ensure', 'prioritize', 'maximize', 'minimize', 'never', 'always',
  'avoid', 'maintain', 'preserve', 'guard', 'secure', 'optimize', 'balance',
  'focus', 'respect', 'honor', 'safeguard', 'automate', 'streamline'
];

const RESOURCE_KEYWORDS = [
  'inbox', 'email', 'calendar', 'api', 'server', 'database', 'app', 'phone',
  'slack', 'discord', 'twitter', 'github', 'webhook', 'endpoint', 'service',
  'account', 'subscription', 'device', 'sensor', 'camera', 'microphone',
  'browser', 'website', 'dashboard', 'notification', 'alarm', 'timer',
  'spotify', 'alexa', 'siri', 'assistant', 'bot', 'wifi', 'bluetooth',
  'gps', 'location', 'weather', 'news', 'feed', 'stream', 'backup',
  'coffee', 'uber', 'lyft', 'doordash', 'grubhub'
];

const CONSTRAINT_KEYWORDS = [
  'budget', 'limit', 'max', 'only', 'within', 'under', 'before', 'after',
  'between', 'hours', 'minutes', 'daily', 'weekly', 'monthly', 'deadline',
  'never', 'except', 'unless', 'restrict', 'cap', 'threshold', 'boundary',
  'cost', 'price', 'free', 'paid', 'premium', 'dollars', '$', '€', '£'
];

const ACTION_VERBS = [
  'monitor', 'check', 'watch', 'scan', 'read', 'fetch', 'get', 'retrieve',
  'send', 'post', 'push', 'notify', 'alert', 'warn', 'email', 'message',
  'call', 'ring', 'wake', 'alarm', 'trigger', 'activate', 'start', 'begin',
  'stop', 'pause', 'disable', 'cancel', 'delete', 'remove', 'clear',
  'order', 'buy', 'purchase', 'subscribe', 'book', 'reserve', 'schedule',
  'filter', 'sort', 'categorize', 'organize', 'tag', 'label', 'flag',
  'log', 'record', 'track', 'save', 'store', 'archive', 'backup',
  'analyze', 'compare', 'evaluate', 'assess', 'measure', 'calculate',
  'open', 'close', 'toggle', 'switch', 'update', 'refresh', 'sync',
  'protect', 'block', 'mute', 'silence', 'snooze', 'ignore', 'skip',
  'connect', 'link', 'integrate', 'combine', 'merge', 'split',
  'create', 'generate', 'build', 'make', 'set', 'configure', 'deploy',
  'transform', 'convert', 'translate', 'summarize', 'extract', 'parse',
  'wait', 'delay', 'queue', 'retry', 'loop', 'repeat', 'iterate'
];

const CONDITIONAL_WORDS = [
  'if', 'when', 'whenever', 'unless', 'otherwise', 'else', 'except',
  'only if', 'only when', 'in case', 'provided', 'assuming', 'given'
];

const PERSON_PATTERNS = [
  /\b(?:my\s+)?boss\b/i, /\b(?:my\s+)?manager\b/i, /\b(?:my\s+)?wife\b/i,
  /\b(?:my\s+)?husband\b/i, /\b(?:my\s+)?partner\b/i, /\b(?:my\s+)?mom\b/i,
  /\b(?:my\s+)?dad\b/i, /\b(?:my\s+)?family\b/i, /\b(?:my\s+)?doctor\b/i,
  /\b(?:my\s+)?team\b/i, /\b(?:my\s+)?client\b/i, /\bVIP\b/i,
  /\b[A-Z][a-z]+(?:\s+[A-Z][a-z]+)?\b/
];

// ── Core Parser Functions ──

/**
 * Extract the overarching philosophical rule (motif) from narrative text.
 */
export function extractMotif(text) {
  const sentences = splitSentences(text);
  let bestSentence = '';
  let bestScore = -1;

  for (const sentence of sentences) {
    let score = 0;
    const lower = sentence.toLowerCase();

    // Score by motif keywords
    for (const kw of MOTIF_KEYWORDS) {
      if (lower.includes(kw)) score += 3;
    }

    // Imperative sentences score higher
    const firstWord = lower.trim().split(/\s+/)[0];
    if (ACTION_VERBS.includes(firstWord)) score += 2;

    // Sentences with "my" suggest personal rules
    if (lower.includes(' my ')) score += 1;

    // Shorter, punchier sentences make better motifs
    const wordCount = sentence.split(/\s+/).length;
    if (wordCount >= 4 && wordCount <= 15) score += 2;
    if (wordCount > 15) score -= 1;

    // Constraint-heavy sentences are good motifs
    for (const kw of CONSTRAINT_KEYWORDS) {
      if (lower.includes(kw)) score += 1;
    }

    if (score > bestScore) {
      bestScore = score;
      bestSentence = sentence.trim();
    }
  }

  // If no good motif found, synthesize one
  if (bestScore < 3) {
    const actions = extractActionPhrases(text);
    if (actions.length > 0) {
      bestSentence = `Autonomously manage: ${actions.slice(0, 3).join(', ')}.`;
    } else {
      bestSentence = 'Execute the user\'s intent faithfully while respecting all stated constraints.';
    }
  }

  return bestSentence;
}

/**
 * Extract resources and constraints (ingredients) from narrative text.
 */
export function extractIngredients(text) {
  const ingredients = [];
  const lower = text.toLowerCase();
  const words = lower.split(/\s+/);

  // Extract resources
  for (const kw of RESOURCE_KEYWORDS) {
    if (lower.includes(kw)) {
      ingredients.push({
        id: uuid(),
        type: 'resource',
        definition: kw.charAt(0).toUpperCase() + kw.slice(1)
      });
    }
  }

  // Extract monetary constraints (e.g., "$50", "50 dollars")
  const moneyMatch = text.match(/\$(\d+(?:\.\d{2})?)/g);
  if (moneyMatch) {
    for (const m of moneyMatch) {
      ingredients.push({
        id: uuid(),
        type: 'constraint',
        definition: `Budget limit: ${m}`
      });
    }
  }

  // Extract time constraints
  const timePatterns = [
    /\b(\d{1,2}:\d{2}\s*(?:am|pm)?)\b/gi,
    /\b(morning|afternoon|evening|night|midnight|noon|dawn|dusk)\b/gi,
    /\b(\d+\s*(?:hour|minute|second|day|week|month)s?)\b/gi,
    /\b(before|after|by)\s+(\d{1,2}(?::\d{2})?\s*(?:am|pm)?)\b/gi
  ];

  for (const pattern of timePatterns) {
    const matches = text.matchAll(pattern);
    for (const m of matches) {
      const def = m[0].trim();
      if (!ingredients.find(i => i.definition.toLowerCase() === def.toLowerCase())) {
        ingredients.push({
          id: uuid(),
          type: 'constraint',
          definition: `Time boundary: ${def}`
        });
      }
    }
  }

  // Extract person constraints  
  for (const pattern of PERSON_PATTERNS) {
    const match = text.match(pattern);
    if (match && match[0].length > 2) {
      const person = match[0].trim();
      if (!ingredients.find(i => i.definition.toLowerCase().includes(person.toLowerCase()))) {
        ingredients.push({
          id: uuid(),
          type: 'constraint',
          definition: `Key person: ${person}`
        });
      }
    }
  }

  // Deduplicate
  const seen = new Set();
  return ingredients.filter(i => {
    const key = i.definition.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * Extract chronological script nodes from narrative text.
 */
export function extractScriptNodes(text) {
  const clauses = splitClauses(text);
  const nodes = [];
  let prevNodeId = null;

  for (let i = 0; i < clauses.length; i++) {
    const clause = clauses[i].trim();
    if (!clause || clause.length < 3) continue;

    const action = extractAction(clause);
    if (!action) continue;

    const node = {
      id: uuid(),
      action: action,
      origin_quote: clause,
      is_assumption: false,
      required_ingredients: findRelatedIngredients(clause),
      condition: extractCondition(clause),
      plot_anchor: false,
      directors_notes: []
    };

    // Detect if this is a conditional branch
    const condMatch = detectConditionalBranch(clause);
    if (condMatch) {
      node.condition = condMatch;
    }

    nodes.push(node);
    prevNodeId = node.id;
  }

  // Gap detection: insert assumption nodes where logical steps are missing
  const withAssumptions = insertAssumptionNodes(nodes, text);

  return withAssumptions;
}

/**
 * Build DAG edges from script nodes
 */
export function buildDAGEdges(nodes) {
  const edges = [];
  
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    
    // Check if this node has a condition that references a previous node
    if (node.condition) {
      // Find the node this condition depends on
      const depNode = findConditionalDependency(node, nodes.slice(0, i));
      if (depNode) {
        edges.push({ source: depNode.id, target: node.id, label: node.condition.type });
        continue;
      }
    }
    
    // Default: sequential dependency
    if (i > 0) {
      edges.push({ source: nodes[i - 1].id, target: node.id, label: 'then' });
    }
  }

  return edges;
}

/**
 * Master function: generate the full Semantic Recipe from narrative text.
 */
export function generateSemanticRecipe(text) {
  if (!text || text.trim().length === 0) {
    return null;
  }

  const motif = extractMotif(text);
  const ingredients = extractIngredients(text);
  const scriptNodes = extractScriptNodes(text);
  const edges = buildDAGEdges(scriptNodes);

  return {
    motif,
    ingredients,
    script_nodes: scriptNodes,
    edges,
    metadata: {
      parsed_at: new Date().toISOString(),
      source_length: text.length,
      parser: 'heuristic-v1',
      revision_history: []
    }
  };
}

// ══ Helper Functions ══

function splitSentences(text) {
  return text.split(/(?<=[.!?])\s+|(?<=\n)/).filter(s => s.trim().length > 0);
}

function splitClauses(text) {
  // Split on sentence boundaries, commas before conjunctions, and semicolons
  return text
    .split(/(?<=[.!?])\s+|;\s*|\n+/)
    .flatMap(s => {
      // Further split on ", and ", ", but ", ", then ", ", or ", "otherwise"
      return s.split(/,\s*(?=and\b|but\b|then\b|or\b|otherwise\b|else\b|if\b|when\b|unless\b)/i);
    })
    .filter(s => s.trim().length > 3);
}

function extractAction(clause) {
  const lower = clause.toLowerCase().trim();
  
  // Try to find an action verb
  for (const verb of ACTION_VERBS) {
    const idx = lower.indexOf(verb);
    if (idx !== -1) {
      // Extract the action phrase (verb + object)
      const rest = clause.substring(idx);
      const actionPhrase = rest.replace(/[.!?]+$/, '').trim();
      return capitalizeFirst(actionPhrase);
    }
  }

  // If no verb found, use the whole clause as the action
  const cleaned = clause.replace(/^(and|then|also|next|finally|first|but)\s+/i, '').trim();
  return cleaned.length > 3 ? capitalizeFirst(cleaned.replace(/[.!?]+$/, '')) : null;
}

function extractActionPhrases(text) {
  const clauses = splitClauses(text);
  return clauses.map(c => extractAction(c)).filter(Boolean);
}

function extractCondition(clause) {
  const lower = clause.toLowerCase();
  
  for (const cond of CONDITIONAL_WORDS) {
    if (lower.includes(cond)) {
      return {
        type: cond === 'otherwise' || cond === 'else' ? 'else' : 'if',
        raw: clause
      };
    }
  }
  
  return null;
}

function detectConditionalBranch(clause) {
  const lower = clause.toLowerCase();
  
  // "if X" / "when X" / "only for X"
  const ifMatch = lower.match(/\b(if|when|whenever|only\s+(?:for|if|when))\s+(.+)/i);
  if (ifMatch) {
    return { type: 'if', condition: ifMatch[2].trim() };
  }
  
  // "otherwise" / "else"
  if (/\b(otherwise|else)\b/i.test(lower)) {
    return { type: 'else', condition: clause.trim() };
  }
  
  // "unless"
  const unlessMatch = lower.match(/\bunless\s+(.+)/i);
  if (unlessMatch) {
    return { type: 'unless', condition: unlessMatch[1].trim() };
  }

  return null;
}

function findRelatedIngredients(clause) {
  const lower = clause.toLowerCase();
  const related = [];
  
  for (const kw of RESOURCE_KEYWORDS) {
    if (lower.includes(kw)) related.push(kw);
  }
  
  return related;
}

function findConditionalDependency(node, previousNodes) {
  // Find the most recent non-conditional node or the node that sets up this condition
  for (let i = previousNodes.length - 1; i >= 0; i--) {
    const prev = previousNodes[i];
    if (!prev.condition || prev.condition.type !== 'else') return prev;
  }
  return previousNodes[previousNodes.length - 1] || null;
}

function insertAssumptionNodes(nodes, originalText) {
  const result = [];
  const lower = originalText.toLowerCase();

  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    const prev = i > 0 ? nodes[i - 1] : null;

    // Gap detection: check if there's a logical gap between actions
    if (prev) {
      const gap = detectLogicalGap(prev, node, lower);
      if (gap) {
        result.push({
          id: uuid(),
          action: gap.action,
          origin_quote: gap.reason,
          is_assumption: true,
          required_ingredients: gap.ingredients || [],
          condition: null,
          plot_anchor: false,
          directors_notes: []
        });
      }
    }

    result.push(node);
  }

  return result;
}

function detectLogicalGap(prevNode, currentNode, fullText) {
  const prevAction = prevNode.action.toLowerCase();
  const currAction = currentNode.action.toLowerCase();

  // Pattern: "monitor X" → "wake up / alert for Y" (missing: "check who sent it")
  if (
    (prevAction.includes('monitor') || prevAction.includes('check') || prevAction.includes('watch') || prevAction.includes('scan')) &&
    (currAction.includes('wake') || currAction.includes('alert') || currAction.includes('notify') || currAction.includes('call'))
  ) {
    if (!fullText.includes('determine') && !fullText.includes('identify') && !fullText.includes('check who') && !fullText.includes('filter')) {
      return {
        action: 'Determine the sender/source and evaluate priority',
        reason: 'Logical gap: monitoring was mentioned, then an alert action, but no evaluation step to decide when to trigger the alert.',
        ingredients: []
      };
    }
  }

  // Pattern: "order X" without specifying where
  if (currAction.includes('order') && !fullText.includes('from') && !fullText.includes('via')) {
    return {
      action: 'Select the preferred vendor/service for ordering',
      reason: 'Logical gap: an order action was mentioned without specifying the source or vendor.',
      ingredients: []
    };
  }

  // Pattern: action on external service without authentication mention
  if (
    (currAction.includes('send') || currAction.includes('post') || currAction.includes('connect')) &&
    !fullText.includes('login') && !fullText.includes('auth') && !fullText.includes('api key') && !fullText.includes('credential')
  ) {
    // Only flag once for external service actions
    if (!prevAction.includes('send') && !prevAction.includes('post')) {
      return {
        action: 'Authenticate with required external service',
        reason: 'Logical gap: an external service action requires authentication that wasn\'t specified.',
        ingredients: ['api']
      };
    }
  }

  return null;
}

function capitalizeFirst(str) {
  return str.charAt(0).toUpperCase() + str.slice(1);
}
