// ── renderer.js ── Cytoscape.js DAG Renderer + Thread Puller ──

export class DAGRenderer {
  constructor(containerEl, options = {}) {
    this.container = containerEl;
    this.onNodeHover = options.onNodeHover || (() => {});
    this.onNodeClick = options.onNodeClick || (() => {});
    this.onAssumptionDblClick = options.onAssumptionDblClick || (() => {});
    this.onNodeSelect = options.onNodeSelect || (() => {});
    this.onNodeAltClick = options.onNodeAltClick || (() => {}); // v2.0: Breakpoint toggle
    this.cy = null;
    this._animateEntries = options.animate !== false;
    this._glowInterval = null;
  }

  init() {
    this.cy = cytoscape({
      container: this.container,
      style: this._getStylesheet(),
      layout: { name: 'preset' },
      minZoom: 0.3,
      maxZoom: 3,
      wheelSensitivity: 0.15,
      boxSelectionEnabled: false,
      autounselectify: false,
    });

    this._bindEvents();
    this._startAssumptionGlow();
  }

  _getStylesheet() {
    return [
      // ── Nodes ──
      {
        selector: 'node',
        style: {
          'label': 'data(label)',
          'text-wrap': 'wrap',
          'text-max-width': '160px',
          'text-valign': 'center',
          'text-halign': 'center',
          'font-family': 'Inter, sans-serif',
          'font-size': '11px',
          'font-weight': '500',
          'color': '#f1f5f9',
          'background-color': '#1e293b',
          'border-width': 2,
          'border-color': '#00e5ff',
          'shape': 'roundrectangle',
          'width': 'label',
          'height': 'label',
          'padding': '14px',
          'text-margin-y': 0,
          'transition-property': 'border-color, background-color, opacity, width, height',
          'transition-duration': '0.3s',
          'ghost': 'yes',
          'ghost-offset-x': 2,
          'ghost-offset-y': 2,
          'ghost-opacity': 0.05,
        }
      },
      // Assumption nodes (golden glow)
      {
        selector: 'node[?isAssumption]',
        style: {
          'border-color': '#ffc107',
          'border-width': 3,
          'background-color': 'rgba(255, 193, 7, 0.08)',
          'font-style': 'italic',
        }
      },
      // Plot anchor nodes
      {
        selector: 'node[?isPlotAnchor]',
        style: {
          'border-color': '#8b5cf6',
          'border-width': 3,
          'border-style': 'double',
        }
      },
      // Director's Note badge
      {
        selector: 'node[?hasDirectorsNote]',
        style: {
          'border-color': '#a78bfa',
        }
      },
      // Approved assumptions (turned cyan)
      {
        selector: 'node[approved]',
        style: {
          'border-color': '#00e5ff',
          'font-style': 'normal',
          'background-color': '#1e293b',
        }
      },
      // Executing (chronicler animation)
      {
        selector: 'node.executing',
        style: {
          'border-color': '#00e5ff',
          'border-width': 4,
          'background-color': 'rgba(0, 229, 255, 0.12)',
        }
      },
      // Highlighted (Thread Puller)
      {
        selector: 'node.highlighted',
        style: {
          'border-width': 4,
          'z-index': 999,
        }
      },
      // Selected
      {
        selector: 'node:selected',
        style: {
          'border-width': 3,
          'border-color': '#7c3aed',
        }
      },
      // P5: Locked node (non-idempotent MCP tool executed)
      {
        selector: 'node[?isLocked]',
        style: {
          'border-color': '#ef4444',
          'border-width': 3,
          'border-style': 'double',
          'background-color': 'rgba(239, 68, 68, 0.08)',
        }
      },
      // v2.0: Visual Breakpoint node (🛑)
      {
        selector: 'node[?isBreakpoint]',
        style: {
          'border-color': '#ef4444',
          'border-width': 3,
          'border-style': 'solid',
          'background-color': 'rgba(239, 68, 68, 0.12)',
          'overlay-color': '#ef4444',
          'overlay-opacity': 0.08,
        }
      },
      // v3.0: Trigger node (event-driven daemon — "always listening")
      {
        selector: 'node[?isTrigger]',
        style: {
          'border-color': '#d946ef',
          'border-width': 3,
          'border-style': 'double',
          'background-color': 'rgba(217, 70, 239, 0.1)',
          'overlay-color': '#d946ef',
          'overlay-opacity': 0.06,
        }
      },
      // P6: Sub-Recipe compound parent node
      {
        selector: 'node[?isSubRecipe]',
        style: {
          'background-color': 'rgba(99, 102, 241, 0.06)',
          'border-color': '#6366f1',
          'border-width': 2,
          'border-style': 'dashed',
          'shape': 'roundrectangle',
          'padding': '24px',
          'text-valign': 'top',
          'text-halign': 'center',
          'font-weight': 'bold',
          'font-size': '11px',
          'color': '#818cf8',
        }
      },

      // ── Edges ──
      {
        selector: 'edge',
        style: {
          'width': 2,
          'line-color': '#334155',
          'target-arrow-color': '#334155',
          'target-arrow-shape': 'triangle',
          'arrow-scale': 0.8,
          'curve-style': 'bezier',
          'opacity': 0.7,
          'transition-property': 'line-color, opacity',
          'transition-duration': '0.3s',
        }
      },
      // Conditional edges
      {
        selector: 'edge[label="if"]',
        style: {
          'line-color': '#00e5ff',
          'target-arrow-color': '#00e5ff',
          'line-style': 'solid',
          'label': 'if',
          'font-size': '9px',
          'color': '#64748b',
          'text-rotation': 'autorotate',
          'text-margin-y': -10,
        }
      },
      {
        selector: 'edge[label="else"]',
        style: {
          'line-color': '#ffc107',
          'target-arrow-color': '#ffc107',
          'line-style': 'dashed',
          'label': 'else',
          'font-size': '9px',
          'color': '#64748b',
          'text-rotation': 'autorotate',
          'text-margin-y': -10,
        }
      },
      {
        selector: 'edge[label="then"]',
        style: {
          'line-style': 'solid',
        }
      },
      // v3.0: Data-flow edges (ContextBus lexical scoping)
      {
        selector: 'edge[type="data_flow"]',
        style: {
          'line-style': 'dashed',
          'line-dash-pattern': [4, 4],
          'line-color': '#00e5ff',
          'target-arrow-color': '#00e5ff',
          'target-arrow-shape': 'triangle',
          'arrow-scale': 0.6,
          'curve-style': 'unbundled-bezier',
          'control-point-distances': [20],
          'control-point-weights': [0.5],
          'opacity': 0.4,
          'width': 1.5,
          'label': 'data',
          'font-size': '8px',
          'color': '#00e5ff',
          'text-rotation': 'autorotate',
          'text-margin-y': -8,
          'text-opacity': 0.6,
        }
      },
      // Highlighted edge
      {
        selector: 'edge.highlighted',
        style: {
          'line-color': '#00e5ff',
          'target-arrow-color': '#00e5ff',
          'opacity': 1,
          'width': 3,
        }
      }
    ];
  }

  _bindEvents() {
    // Hover → Thread Puller
    this.cy.on('mouseover', 'node', (e) => {
      const node = e.target;
      node.addClass('highlighted');
      node.connectedEdges().addClass('highlighted');
      this.onNodeHover(node.data(), true);
    });

    this.cy.on('mouseout', 'node', (e) => {
      const node = e.target;
      node.removeClass('highlighted');
      node.connectedEdges().removeClass('highlighted');
      this.onNodeHover(node.data(), false);
    });

    // Click → select and show in JSON
    // v2.0 Pre-Flight Trap #1: Cytoscape wraps browser events.
    // We must access e.originalEvent to check modifier keys.
    this.cy.on('tap', 'node', (e) => {
      const nodeData = e.target.data();
      if (e.originalEvent && e.originalEvent.altKey) {
        this.onNodeAltClick(nodeData);
      } else {
        this.onNodeClick(nodeData);
      }
    });

    // Double-click assumption node → resolution modal
    this.cy.on('dbltap', 'node[?isAssumption]', (e) => {
      const node = e.target;
      if (!node.data('approved')) {
        this.onAssumptionDblClick(node.data());
      }
    });
  }

  _startAssumptionGlow() {
    // Oscillate assumption node borders for glow effect
    let phase = 0;
    this._glowInterval = setInterval(() => {
      phase += 0.05;
      const opacity = 0.5 + 0.5 * Math.sin(phase * Math.PI);
      const width = 2 + 2 * Math.sin(phase * Math.PI);
      
      this.cy?.nodes('[?isAssumption]').forEach(node => {
        if (!node.data('approved')) {
          node.style('border-width', width);
          node.style('border-opacity', opacity);
        }
      });
    }, 50);
  }

  /**
   * Render a Semantic Recipe as a DAG
   */
  render(recipe) {
    if (!this.cy || !recipe) return;

    this.cy.elements().remove();

    const elements = [];

    // ── P6 PASS 1: Sub-Recipe compound parent nodes (MUST be added FIRST) ──
    // Cytoscape requires parent nodes to exist before children reference them.
    const subRecipes = (recipe.sub_recipes || []);
    for (const sr of subRecipes) {
      elements.push({
        group: 'nodes',
        data: {
          id: sr.id,
          label: `📦 ${sr.name || 'Sub-Recipe'}`,
          isSubRecipe: true,
          // P6: Bubble up costs from children for badge display
          totalCost: sr.total_cost || 0,
          totalTime: sr.total_time || 0,
        }
      });
    }

    // ── P6 PASS 2: Regular script nodes (may reference parent sub-recipe) ──
    for (const node of recipe.script_nodes) {
      elements.push({
        group: 'nodes',
        data: {
          id: node.id,
          // Patch 2: Hydrate 🛑 prefix on re-render so breakpoints survive undo/redo/jump
          label: (node.is_trigger ? '📡 ' : '') + (node.isBreakpoint ? '🛑 ' : '') + (node.mcp_tool && node.idempotent === false ? '🔒 ' : '') + this._truncateLabel(node.action),
          fullAction: node.action,
          originQuote: node.origin_quote,
          isAssumption: node.is_assumption,
          isPlotAnchor: node.plot_anchor,
          hasDirectorsNote: node.directors_notes && node.directors_notes.length > 0,
          condition: node.condition,
          requiredIngredients: node.required_ingredients,
          approved: node.is_assumption ? false : undefined,
          // P5: MCP tool mapping and idempotency
          mcpTool: node.mcp_tool || null,
          isLocked: node.mcp_tool && node.idempotent === false ? true : false,
          // P6: Compound node parent reference
          parent: node.sub_recipe_id || undefined,
          // v2.0: Breakpoint state (survives re-render)
          isBreakpoint: !!node.isBreakpoint,
          // v3.0: Trigger node (event-driven daemon)
          isTrigger: !!node.is_trigger,
        }
      });
    }

    // Add edges
    for (const edge of recipe.edges) {
      elements.push({
        group: 'edges',
        data: {
          id: `${edge.source}-${edge.target}-${edge.type || 'control'}`,
          source: edge.source,
          target: edge.target,
          label: edge.label || 'then',
          type: edge.type || 'control_flow',
        }
      });
    }

    this.cy.add(elements);

    // Apply dagre layout
    this.cy.layout({
      name: 'dagre',
      rankDir: 'TB',
      rankSep: 60,
      nodeSep: 40,
      edgeSep: 20,
      padding: 40,
      animate: this._animateEntries,
      animationDuration: 500,
      fit: true,
    }).run();

    // ── P6: Initialize expand-collapse for compound Sub-Recipe nodes ──
    if (subRecipes.length > 0 && typeof this.cy.expandCollapse === 'function') {
      this.cy.expandCollapse({
        layoutBy: {
          name: 'dagre',
          rankDir: 'TB',
          animate: true,
          animationDuration: 300,
        },
        fisheye: false,
        animate: true,
        undoable: false,
      });
    }

    // Staggered entry animation
    if (this._animateEntries) {
      this.cy.nodes().forEach((node, i) => {
        node.style('opacity', 0);
        setTimeout(() => {
          node.animate({
            style: { opacity: 1 },
            duration: 400,
            easing: 'ease-out-cubic',
          });
        }, i * 120);
      });
    }
  }

  _truncateLabel(text) {
    return text.length > 45 ? text.substring(0, 42) + '…' : text;
  }

  /**
   * Highlight a specific node (Thread Puller reverse direction)
   */
  highlightNode(nodeId) {
    this.cy.nodes().removeClass('highlighted');
    this.cy.edges().removeClass('highlighted');
    
    if (nodeId) {
      const node = this.cy.getElementById(nodeId);
      if (node.length) {
        node.addClass('highlighted');
        node.connectedEdges().addClass('highlighted');
        this.cy.animate({
          center: { eles: node },
          duration: 300,
        });
      }
    }
  }

  /**
   * Mark a node as executing (Chronicler)
   */
  setExecuting(nodeId) {
    this.cy.nodes().removeClass('executing');
    if (nodeId) {
      const node = this.cy.getElementById(nodeId);
      if (node.length) {
        node.addClass('executing');
      }
    }
  }

  /**
   * Approve an assumption node (turns cyan)
   */
  approveAssumption(nodeId) {
    const node = this.cy.getElementById(nodeId);
    if (node.length) {
      node.data('approved', true);
      node.data('isAssumption', false);
    }
  }

  /**
   * Fit the view to all elements
   */
  fit() {
    this.cy.fit(undefined, 40);
  }

  /**
   * Export canvas as PNG
   */
  exportPNG() {
    return this.cy.png({
      output: 'blob',
      bg: '#0a0e1a',
      scale: 2,
      full: true,
    });
  }

  destroy() {
    if (this._glowInterval) clearInterval(this._glowInterval);
    if (this.cy) this.cy.destroy();
  }
}
