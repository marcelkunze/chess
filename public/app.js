/**
 * LLM Chess Arena — Frontend Controller
 * Handles graphical board rendering, drag-and-drop & click-to-move,
 * promotion picker, local bot, and multi-provider LLM turn orchestration.
 */
(function () {
  'use strict';

  const { Chess, FILES, indexToSquare } = window.ChessEngine;
  const { getSvg } = window.ChessPieces;

  const game = new Chess();
  let initialFen = game.fen();
  let viewPly = null; // null = live (latest position); 0..history.length-1 = reviewing past position
  let providersById = {};
  let flipped = false;
  let selectedSq = null;
  let legalTargets = [];
  let pendingPromotion = null;
  let aiPaused = false;
  let aiBusy = false;
  let aiTimer = null;
  let matchEpoch = 0; // Incremented on reset/undo to cancel stale async LLM responses

  // DOM References
  const boardEl = document.getElementById('chessboard');
  const statusBanner = document.getElementById('statusBanner');
  const statusText = document.getElementById('statusText');
  const turnSubtext = document.getElementById('turnSubtext');
  const moveListEl = document.getElementById('moveList');
  const moveCountBadge = document.getElementById('moveCountBadge');
  const thoughtFeedEl = document.getElementById('thoughtFeed');
  const promoModal = document.getElementById('promoModal');
  const promoChoicesEl = document.getElementById('promoChoices');
  const toastEl = document.getElementById('toast');
  const toggleAutoBtn = document.getElementById('toggleAutoBtn');

  function showToast(msg) {
    toastEl.textContent = msg;
    toastEl.classList.add('show');
    clearTimeout(showToast._t);
    showToast._t = setTimeout(() => toastEl.classList.remove('show'), 2400);
  }

  function isLLMType(type) {
    return Boolean(providersById[type]);
  }

  function isLocalBotType(type) {
    return type.startsWith('local-');
  }

  function getSelectedModel(color) {
    const sel = document.getElementById(`model-${color}`);
    if (sel.value === '__custom__') {
      return document.getElementById(`model-custom-${color}`).value.trim();
    }
    return sel.value.trim();
  }

  function populateModelSelect(color, models, preferredModel) {
    const sel = document.getElementById(`model-${color}`);
    const customInput = document.getElementById(`model-custom-${color}`);
    const list = Array.isArray(models) ? [...new Set(models.filter(Boolean))] : [];

    sel.innerHTML = '';
    for (const m of list) {
      const opt = document.createElement('option');
      opt.value = m;
      opt.textContent = m;
      sel.appendChild(opt);
    }
    const customOpt = document.createElement('option');
    customOpt.value = '__custom__';
    customOpt.textContent = 'Custom model...';
    sel.appendChild(customOpt);

    if (preferredModel && list.includes(preferredModel)) {
      sel.value = preferredModel;
      customInput.style.display = 'none';
    } else if (preferredModel && list.length === 0) {
      sel.value = '__custom__';
      customInput.value = preferredModel;
      customInput.style.display = 'block';
    } else if (list.length > 0) {
      sel.value = list[0];
      customInput.style.display = 'none';
    } else {
      sel.value = '__custom__';
      customInput.style.display = 'block';
    }
  }

  function getPlayerConfig(color) {
    const type = document.getElementById(`type-${color}`).value;
    const model = getSelectedModel(color);
    const apiKey = document.getElementById(`key-${color}`).value.trim();
    const baseUrl = document.getElementById(`baseurl-${color}`).value.trim();
    const persona = document.getElementById(`persona-${color}`).value.trim();
    const temperature = parseFloat(document.getElementById(`temp-${color}`).value);

    let displayName = 'Human';
    if (isLocalBotType(type)) {
      const level = type.split('-')[1];
      displayName = `Local Bot (${level[0].toUpperCase() + level.slice(1)})`;
    } else if (isLLMType(type)) {
      const prov = providersById[type];
      displayName = `${prov.name}: ${model || prov.defaultModel}`;
    }

    return {
      color,
      type,
      model,
      apiKey,
      baseUrl,
      persona,
      temperature: Number.isFinite(temperature) ? temperature : 0.4,
      displayName,
    };
  }

  function persistSettings() {
    const data = {};
    for (const c of ['w', 'b']) {
      data[c] = {
        type: document.getElementById(`type-${c}`).value,
        model: getSelectedModel(c),
        baseUrl: document.getElementById(`baseurl-${c}`).value,
        persona: document.getElementById(`persona-${c}`).value,
        temp: document.getElementById(`temp-${c}`).value,
      };
    }
    try {
      localStorage.setItem('llm-chess-settings-v1', JSON.stringify(data));
    } catch (_) {}
  }

  function restoreSettings() {
    try {
      const raw = localStorage.getItem('llm-chess-settings-v1');
      if (!raw) return;
      const data = JSON.parse(raw);
      for (const c of ['w', 'b']) {
        if (!data[c]) continue;
        const typeSel = document.getElementById(`type-${c}`);
        if ([...typeSel.options].some((o) => o.value === data[c].type)) {
          typeSel.value = data[c].type;
        }
        onPlayerTypeChange(c, false);
        if (data[c].model && data[c].model !== 'gemini-2.5-flash') {
          const sel = document.getElementById(`model-${c}`);
          const customInput = document.getElementById(`model-custom-${c}`);
          if ([...sel.options].some((o) => o.value === data[c].model)) {
            sel.value = data[c].model;
            customInput.style.display = 'none';
          } else {
            sel.value = '__custom__';
            customInput.value = data[c].model;
            customInput.style.display = 'block';
          }
        }
        if (data[c].baseUrl) document.getElementById(`baseurl-${c}`).value = data[c].baseUrl;
        if (data[c].persona) document.getElementById(`persona-${c}`).value = data[c].persona;
        if (data[c].temp) document.getElementById(`temp-${c}`).value = data[c].temp;
      }
    } catch (_) {}
  }

  async function loadProviders() {
    try {
      const res = await fetch('/api/providers');
      const data = await res.json();
      for (const p of data.providers) {
        providersById[p.id] = p;
        for (const c of ['w', 'b']) {
          const opt = document.createElement('option');
          opt.value = p.id;
          opt.textContent = p.name + (p.hasEnvKey ? ' (env key ready)' : '');
          document.getElementById(`llm-opts-${c}`).appendChild(opt);
        }
      }
    } catch (err) {
      appendThought({
        title: 'Server Notice',
        text: 'Could not load LLM provider list from /api/providers.',
        isError: true,
      });
    }
    restoreSettings();
    renderStatusAndMeta();
    updatePlayerLabels();
  }

  function onPlayerTypeChange(color, shouldSchedule = true) {
    const type = document.getElementById(`type-${color}`).value;
    const fieldsEl = document.getElementById(`llm-fields-${color}`);
    const envBadge = document.getElementById(`env-badge-${color}`);
    const baseUrlWrap = document.getElementById(`baseurl-wrap-${color}`);
    const baseUrlInput = document.getElementById(`baseurl-${color}`);

    if (isLLMType(type)) {
      const prov = providersById[type];
      const keyPlaceholders = {
        openai: 'sk-... (optional if set in .env)',
        xai: 'xai-... (optional if set in .env)',
        anthropic: 'sk-ant-... (optional if set in .env)',
        gemini: 'AIza... (optional if set in .env)',
        openrouter: 'sk-or-... (optional if set in .env)',
        ollama: 'Optional (not required for local Ollama)',
        custom: 'Optional Bearer token',
      };
      fieldsEl.classList.remove('hidden');
      envBadge.style.display = prov.hasEnvKey ? 'inline-block' : 'none';
      baseUrlWrap.style.display = type === 'ollama' || type === 'custom' ? 'flex' : 'none';
      baseUrlInput.value = prov.defaultBaseUrl;
      document.getElementById(`key-${color}`).placeholder = keyPlaceholders[type] || 'API key (optional if set in .env)';
      populateModelSelect(color, prov.suggestedModels, prov.defaultModel);
    } else {
      fieldsEl.classList.add('hidden');
    }

    persistSettings();
    updatePlayerLabels();
    if (shouldSchedule) {
      scheduleTurnIfAI();
    }
  }

  function updatePlayerLabels() {
    const wName = getPlayerConfig('w').displayName;
    const bName = getPlayerConfig('b').displayName;
    document.getElementById('topPlayerLabel').textContent = flipped ? `White — ${wName}` : `Black — ${bName}`;
    document.getElementById('bottomPlayerLabel').textContent = flipped ? `Black — ${bName}` : `White — ${wName}`;
  }

  function appendThought({ title, meta, text, isError = false }) {
    const empty = thoughtFeedEl.querySelector('.empty-state');
    if (empty) empty.remove();

    const item = document.createElement('div');
    item.className = 'thought-item' + (isError ? ' error' : '');
    const metaEl = document.createElement('div');
    metaEl.className = 'thought-meta';
    const strong = document.createElement('strong');
    strong.textContent = title;
    const rightSpan = document.createElement('span');
    rightSpan.textContent = meta || '';
    metaEl.append(strong, rightSpan);

    const bodyEl = document.createElement('div');
    bodyEl.textContent = text;
    item.append(metaEl, bodyEl);
    thoughtFeedEl.prepend(item);
  }

  function isReviewing() {
    return viewPly !== null && viewPly < game.history.length;
  }

  function getActivePly() {
    return isReviewing() ? viewPly : game.history.length;
  }

  function getDisplayGame() {
    if (!isReviewing()) return game;
    const fen = viewPly === 0 ? initialFen : game.history[viewPly - 1].fenAfter;
    return new Chess(fen);
  }

  function setViewPly(ply) {
    const maxPly = game.history.length;
    if (ply === null || ply >= maxPly) {
      viewPly = null;
    } else {
      viewPly = Math.max(0, ply);
    }
    selectedSq = null;
    legalTargets = [];
    renderAll();
  }

  function renderBoard() {
    boardEl.innerHTML = '';
    const displayGame = getDisplayGame();
    const activePly = getActivePly();
    const reviewing = isReviewing();
    const lastMove = activePly > 0 ? game.history[activePly - 1] : null;
    const inCheckNow = displayGame.inCheck();
    const kingInCheckIdx = inCheckNow ? displayGame.findKing(displayGame.turn) : -1;

    for (let visualRow = 0; visualRow < 8; visualRow++) {
      for (let visualCol = 0; visualCol < 8; visualCol++) {
        const rankIdx = flipped ? 7 - visualRow : visualRow;
        const fileIdx = flipped ? 7 - visualCol : visualCol;
        const sqIdx = rankIdx * 8 + fileIdx;
        const sqName = indexToSquare(sqIdx);

        const sqEl = document.createElement('div');
        const isLight = (rankIdx + fileIdx) % 2 === 0;
        sqEl.className = `square ${isLight ? 'light' : 'dark'}`;
        sqEl.dataset.square = sqName;

        if (lastMove && (lastMove.from === sqIdx || lastMove.to === sqIdx)) {
          sqEl.classList.add('last-move');
        }
        if (selectedSq === sqName) {
          sqEl.classList.add('selected');
        }
        if (sqIdx === kingInCheckIdx) {
          sqEl.classList.add('in-check');
        }

        // Coordinates along outer edges
        if (visualCol === 0) {
          const rLabel = document.createElement('span');
          rLabel.className = 'coord coord-rank';
          rLabel.textContent = String(8 - rankIdx);
          sqEl.appendChild(rLabel);
        }
        if (visualRow === 7) {
          const fLabel = document.createElement('span');
          fLabel.className = 'coord coord-file';
          fLabel.textContent = FILES[fileIdx];
          sqEl.appendChild(fLabel);
        }

        const piece = displayGame.get(sqIdx);
        if (piece) {
          const wrap = document.createElement('div');
          wrap.className = 'piece-wrapper';
          wrap.innerHTML = getSvg(piece.color, piece.type);

          const isHumanTurn =
            !reviewing &&
            !game.isGameOver() &&
            !aiBusy &&
            getPlayerConfig(game.turn).type === 'human' &&
            piece.color === game.turn;

          if (isHumanTurn) {
            wrap.draggable = true;
            wrap.addEventListener('dragstart', (e) => {
              selectSquare(sqName, false);
              e.dataTransfer.setData('text/plain', sqName);
              e.dataTransfer.effectAllowed = 'move';
            });
          }
          sqEl.appendChild(wrap);
        }

        // Legal target indicators
        const targetMove = legalTargets.find((m) => m.toSq === sqName);
        if (targetMove) {
          const indicator = document.createElement('div');
          indicator.className = piece || targetMove.enPassant ? 'legal-capture-ring' : 'legal-dot';
          sqEl.appendChild(indicator);
        }

        sqEl.addEventListener('click', () => handleSquareClick(sqName));
        sqEl.addEventListener('dragover', (e) => e.preventDefault());
        sqEl.addEventListener('drop', (e) => {
          e.preventDefault();
          const fromSq = e.dataTransfer.getData('text/plain');
          if (fromSq && fromSq !== sqName) {
            attemptHumanMove(fromSq, sqName);
          }
        });

        boardEl.appendChild(sqEl);
      }
    }
  }

  function renderStatusAndMeta() {
    const st = game.status();
    const displayGame = getDisplayGame();
    const reviewing = isReviewing();
    const activePly = getActivePly();
    statusBanner.classList.remove('check', 'gameover', 'reviewing');

    if (reviewing) {
      statusBanner.classList.add('reviewing');
      statusText.textContent = `Reviewing ply ${activePly} of ${game.history.length} (click >| for live)`;
    } else if (st.over) {
      statusBanner.classList.add('gameover');
      if (st.winner === 'w') statusText.textContent = `White wins by ${st.reason} (1-0)`;
      else if (st.winner === 'b') statusText.textContent = `Black wins by ${st.reason} (0-1)`;
      else statusText.textContent = `Draw — ${st.reason} (½-½)`;
    } else {
      const turnLabel = game.turn === 'w' ? 'White' : 'Black';
      const playerName = getPlayerConfig(game.turn).displayName;
      statusText.textContent = `${turnLabel} to move (${playerName})${st.reason === 'Check' ? ' — CHECK!' : ''}`;
      if (st.reason === 'Check') statusBanner.classList.add('check');
    }

    turnSubtext.textContent = reviewing ? `Move ${displayGame.fullmoveNumber} (History)` : `Move ${game.fullmoveNumber}`;

    // Active turn card highlights
    document.getElementById('card-w').classList.toggle('active-turn', !st.over && game.turn === 'w');
    document.getElementById('card-b').classList.toggle('active-turn', !st.over && game.turn === 'b');

    // Captured pieces (for currently displayed position)
    const cap = displayGame.capturedPieces();
    const renderCap = (elId, colorOfCaptured, list, adv) => {
      const el = document.getElementById(elId);
      el.innerHTML = list.map((t) => getSvg(colorOfCaptured, t)).join('');
      if (adv > 0) {
        const badge = document.createElement('span');
        badge.className = 'material-adv';
        badge.textContent = `+${adv}`;
        el.appendChild(badge);
      }
    };

    if (!flipped) {
      // Top is Black (captured white pieces), Bottom is White (captured black pieces)
      renderCap('topCaptured', 'w', cap.byBlack, cap.advantage < 0 ? -cap.advantage : 0);
      renderCap('bottomCaptured', 'b', cap.byWhite, cap.advantage > 0 ? cap.advantage : 0);
    } else {
      renderCap('topCaptured', 'b', cap.byWhite, cap.advantage > 0 ? cap.advantage : 0);
      renderCap('bottomCaptured', 'w', cap.byBlack, cap.advantage < 0 ? -cap.advantage : 0);
    }

    // Move History
    moveCountBadge.textContent = `${game.history.length} ${game.history.length === 1 ? 'ply' : 'plies'}`;
    if (game.history.length === 0) {
      moveListEl.innerHTML =
        '<div class="empty-state" style="grid-column:1/-1">No moves yet. Make a move or start an AI match.</div>';
    } else {
      let html = '';
      for (let i = 0; i < game.history.length; i += 2) {
        const moveNum = Math.floor(i / 2) + 1;
        const wMove = game.history[i];
        const bMove = game.history[i + 1];
        const wActive = i + 1 === activePly ? ' latest' : '';
        const bActive = bMove && i + 2 === activePly ? ' latest' : '';
        html += `<div class="move-num">${moveNum}.</div>`;
        html += `<div class="move-cell${wActive}" data-ply="${i + 1}">${wMove.san}</div>`;
        if (bMove) {
          html += `<div class="move-cell${bActive}" data-ply="${i + 2}">${bMove.san}</div>`;
        } else {
          html += `<div class="move-cell empty-cell"></div>`;
        }
      }
      moveListEl.innerHTML = html;
      const activeCell = moveListEl.querySelector('.move-cell.latest');
      if (activeCell) {
        activeCell.scrollIntoView({ block: 'nearest' });
      } else if (!reviewing) {
        moveListEl.scrollTop = moveListEl.scrollHeight;
      }
    }

    // Navigation button states
    const total = game.history.length;
    document.getElementById('navFirstBtn').disabled = total === 0 || activePly === 0;
    document.getElementById('navPrevBtn').disabled = total === 0 || activePly === 0;
    document.getElementById('navNextBtn').disabled = total === 0 || activePly >= total;
    document.getElementById('navLastBtn').disabled = total === 0 || activePly >= total;

    document.getElementById('undoBtn').disabled = game.history.length === 0 || aiBusy;
  }

  function renderAll() {
    renderBoard();
    renderStatusAndMeta();
    updatePlayerLabels();
  }

  function selectSquare(sqName, shouldRender = true) {
    selectedSq = sqName;
    legalTargets = sqName ? game.legalMoves({ square: sqName, verbose: true }) : [];
    if (shouldRender) renderBoard();
  }

  function handleSquareClick(sqName) {
    if (isReviewing()) {
      showToast('Reviewing history — click >| to return to the live position.');
      return;
    }
    if (game.isGameOver() || aiBusy) return;
    const cfg = getPlayerConfig(game.turn);
    if (cfg.type !== 'human') return;

    // If clicking a legal target of currently selected square, execute move
    if (selectedSq && legalTargets.some((m) => m.toSq === sqName)) {
      attemptHumanMove(selectedSq, sqName);
      return;
    }

    const piece = game.get(sqName);
    if (piece && piece.color === game.turn) {
      if (selectedSq === sqName) {
        selectSquare(null);
      } else {
        selectSquare(sqName);
      }
    } else {
      selectSquare(null);
    }
  }

  function attemptHumanMove(fromSq, toSq) {
    const candidates = game
      .legalMoves({ square: fromSq, verbose: true })
      .filter((m) => m.toSq === toSq);

    if (candidates.length === 0) {
      selectSquare(null);
      return;
    }

    if (candidates.some((m) => m.promotion)) {
      openPromotionModal(fromSq, toSq, game.turn);
      return;
    }

    executeMove({ from: fromSq, to: toSq });
  }

  function openPromotionModal(fromSq, toSq, color) {
    pendingPromotion = { fromSq, toSq };
    promoChoicesEl.innerHTML = '';
    for (const p of ['q', 'r', 'b', 'n']) {
      const btn = document.createElement('button');
      btn.className = 'promo-btn';
      btn.innerHTML = getSvg(color, p);
      btn.addEventListener('click', () => {
        promoModal.classList.remove('open');
        const req = pendingPromotion;
        pendingPromotion = null;
        if (req) {
          executeMove({ from: req.fromSq, to: req.toSq, promotion: p });
        }
      });
      promoChoicesEl.appendChild(btn);
    }
    promoModal.classList.add('open');
  }

  function executeMove(moveInput) {
    const moved = game.move(moveInput);
    if (!moved) return false;
    selectedSq = null;
    legalTargets = [];
    renderAll();
    scheduleTurnIfAI();
    return true;
  }

  function setThinkingIndicator(color, isThinking) {
    const spin = document.getElementById(`spin-${color}`);
    const pill = document.getElementById(`pill-${color}`);
    spin.style.display = isThinking ? 'inline-block' : 'none';
    pill.textContent = isThinking ? 'Thinking...' : 'To Move';
  }

  function scheduleTurnIfAI(forceNow = false) {
    clearTimeout(aiTimer);
    if (game.isGameOver() || aiBusy) return;
    if (aiPaused && !forceNow) return;

    const cfg = getPlayerConfig(game.turn);
    if (cfg.type === 'human') return;

    // Don't fire an API call immediately if the user just picked a provider and hasn't entered a key yet
    if (!forceNow && isLLMType(cfg.type)) {
      const prov = providersById[cfg.type];
      if (prov && prov.requiresKey && !prov.hasEnvKey && !cfg.apiKey) {
        return;
      }
    }

    aiTimer = setTimeout(() => runAITurn(cfg), forceNow ? 50 : 350);
  }

  async function runAITurn(cfg) {
    if (game.isGameOver() || aiBusy) return;
    if (game.turn !== cfg.color) return;

    const currentEpoch = matchEpoch;
    aiBusy = true;
    setThinkingIndicator(cfg.color, true);
    renderStatusAndMeta();

    try {
      if (isLocalBotType(cfg.type)) {
        const depthMap = { 'local-easy': 0, 'local-medium': 2, 'local-hard': 3 };
        const depth = depthMap[cfg.type] ?? 2;
        const start = performance.now();
        // Yield a frame so spinner renders
        await new Promise((r) => setTimeout(r, 80));
        const best = game.bestLocalMove(depth);
        const ms = Math.round(performance.now() - start);
        if (currentEpoch !== matchEpoch) return;
        if (best) {
          game.move(best.uci);
          appendThought({
            title: `${cfg.color === 'w' ? 'White' : 'Black'} (${cfg.displayName}) → ${best.san}`,
            meta: `${ms} ms`,
            text: `Evaluated local search at depth ${depth}.`,
          });
        }
      } else if (isLLMType(cfg.type)) {
        const res = await fetch('/api/llm-move', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            provider: cfg.type,
            model: cfg.model,
            apiKey: cfg.apiKey,
            baseUrl: cfg.baseUrl,
            fen: game.fen(),
            moveHistory: game.history.map((h) => h.san),
            systemPrompt: cfg.persona,
            temperature: cfg.temperature,
          }),
        });
        const data = await res.json();
        if (currentEpoch !== matchEpoch) return;
        if (!res.ok || data.error) {
          throw new Error(data.error || `HTTP ${res.status}`);
        }
        const ok = game.move(data.uci);
        if (!ok) {
          throw new Error(`Received illegal move "${data.uci}" from server.`);
        }
        const retryNote = data.attempts > 1 ? ` · ${data.attempts} tries` : '';
        appendThought({
          title: `${cfg.color === 'w' ? 'White' : 'Black'} (${data.provider} ${data.model}) → ${data.san}`,
          meta: `${(data.latencyMs / 1000).toFixed(2)}s${retryNote}`,
          text: data.thought || 'Move played.',
        });
      }
    } catch (err) {
      if (currentEpoch !== matchEpoch) return;
      aiPaused = true;
      updatePauseButton();
      appendThought({
        title: `${cfg.color === 'w' ? 'White' : 'Black'} AI Error (Auto-paused)`,
        meta: cfg.displayName,
        text: err.message || String(err),
        isError: true,
      });
      showToast('AI paused due to error. Check commentary log.');
    } finally {
      aiBusy = false;
      setThinkingIndicator('w', false);
      setThinkingIndicator('b', false);
      selectedSq = null;
      legalTargets = [];
      renderAll();
      scheduleTurnIfAI();
    }
  }

  function updatePauseButton() {
    toggleAutoBtn.textContent = aiPaused ? 'Resume AI' : 'Pause AI';
    toggleAutoBtn.classList.toggle('btn-primary', aiPaused);
    toggleAutoBtn.classList.toggle('btn-warning', !aiPaused);
  }

  async function fetchLiveModels(color) {
    const cfg = getPlayerConfig(color);
    if (!isLLMType(cfg.type)) return;
    const btn = document.getElementById(`fetch-models-${color}`);
    const orig = btn.textContent;
    btn.textContent = '...';
    btn.disabled = true;
    try {
      const res = await fetch('/api/models', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider: cfg.type,
          apiKey: cfg.apiKey,
          baseUrl: cfg.baseUrl,
        }),
      });
      const data = await res.json();
      if (!res.ok || data.error) throw new Error(data.error || `HTTP ${res.status}`);
      if (Array.isArray(data.models) && data.models.length > 0) {
        const current = getSelectedModel(color);
        populateModelSelect(color, data.models, data.models.includes(current) ? current : data.models[0]);
        persistSettings();
        updatePlayerLabels();
        showToast(`Loaded ${data.models.length} live models for ${providersById[cfg.type].name}`);
      } else {
        showToast('No models returned by provider.');
      }
    } catch (err) {
      showToast(err.message || 'Could not fetch models.');
    } finally {
      btn.textContent = orig;
      btn.disabled = false;
    }
  }

  // Event Listeners
  for (const c of ['w', 'b']) {
    document.getElementById(`type-${c}`).addEventListener('change', () => onPlayerTypeChange(c, true));
    document.getElementById(`fetch-models-${c}`).addEventListener('click', () => fetchLiveModels(c));
    document.getElementById(`key-${c}`).addEventListener('change', () => {
      if (aiPaused && document.getElementById(`key-${c}`).value.trim()) {
        aiPaused = false;
        updatePauseButton();
      }
      scheduleTurnIfAI();
    });
    document.getElementById(`model-${c}`).addEventListener('change', (e) => {
      const customInput = document.getElementById(`model-custom-${c}`);
      customInput.style.display = e.target.value === '__custom__' ? 'block' : 'none';
      persistSettings();
      updatePlayerLabels();
    });
    for (const id of [`model-custom-${c}`, `baseurl-${c}`, `persona-${c}`, `temp-${c}`]) {
      document.getElementById(id).addEventListener('change', () => {
        persistSettings();
        updatePlayerLabels();
      });
    }
  }

  document.getElementById('themeSelect').addEventListener('change', (e) => {
    document.body.dataset.boardTheme = e.target.value;
  });

  document.getElementById('flipBtn').addEventListener('click', () => {
    flipped = !flipped;
    renderAll();
  });

  document.getElementById('newGameBtn').addEventListener('click', () => {
    matchEpoch++;
    clearTimeout(aiTimer);
    aiBusy = false;
    game.reset();
    initialFen = game.fen();
    viewPly = null;
    selectedSq = null;
    legalTargets = [];
    setThinkingIndicator('w', false);
    setThinkingIndicator('b', false);
    renderAll();
    showToast('Started a new standard chess game.');
    scheduleTurnIfAI();
  });

  document.getElementById('undoBtn').addEventListener('click', () => {
    if (aiBusy || game.history.length === 0) return;
    matchEpoch++;
    clearTimeout(aiTimer);
    game.undo();
    // If playing Human vs AI, undo back to human's turn when appropriate
    if (
      game.history.length > 0 &&
      getPlayerConfig(game.turn).type !== 'human' &&
      getPlayerConfig(game.turn === 'w' ? 'b' : 'w').type === 'human'
    ) {
      game.undo();
    }
    viewPly = null;
    selectedSq = null;
    legalTargets = [];
    renderAll();
  });

  // Move History Navigation (Buttons, Clickable Moves, Keyboard Arrows)
  document.getElementById('navFirstBtn').addEventListener('click', () => setViewPly(0));
  document.getElementById('navPrevBtn').addEventListener('click', () => setViewPly(getActivePly() - 1));
  document.getElementById('navNextBtn').addEventListener('click', () => setViewPly(getActivePly() + 1));
  document.getElementById('navLastBtn').addEventListener('click', () => setViewPly(null));

  moveListEl.addEventListener('click', (e) => {
    const cell = e.target.closest('.move-cell[data-ply]');
    if (!cell) return;
    const ply = parseInt(cell.dataset.ply, 10);
    if (!Number.isNaN(ply)) setViewPly(ply);
  });

  document.addEventListener('keydown', (e) => {
    const tag = (e.target && e.target.tagName) || '';
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if (game.history.length === 0) return;
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      setViewPly(getActivePly() - 1);
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      setViewPly(getActivePly() + 1);
    } else if (e.key === 'Home') {
      e.preventDefault();
      setViewPly(0);
    } else if (e.key === 'End') {
      e.preventDefault();
      setViewPly(null);
    }
  });

  toggleAutoBtn.addEventListener('click', () => {
    aiPaused = !aiPaused;
    updatePauseButton();
    if (!aiPaused) scheduleTurnIfAI();
  });

  document.getElementById('stepAiBtn').addEventListener('click', () => {
    scheduleTurnIfAI(true);
  });

  document.getElementById('copyFenBtn').addEventListener('click', async () => {
    const fen = getDisplayGame().fen();
    try {
      await navigator.clipboard.writeText(fen);
      showToast('FEN copied to clipboard!');
    } catch {
      showToast(fen);
    }
  });

  document.getElementById('copyPgnBtn').addEventListener('click', async () => {
    const pgn = game.pgn({
      White: getPlayerConfig('w').displayName,
      Black: getPlayerConfig('b').displayName,
    });
    try {
      await navigator.clipboard.writeText(pgn);
      showToast('PGN copied to clipboard!');
    } catch {
      showToast('Could not access clipboard.');
    }
  });

  document.getElementById('loadFenBtn').addEventListener('click', () => {
    const fenVal = document.getElementById('fenInput').value.trim();
    if (!fenVal) return;
    try {
      matchEpoch++;
      clearTimeout(aiTimer);
      game.load(fenVal);
      initialFen = game.fen();
      viewPly = null;
      selectedSq = null;
      legalTargets = [];
      renderAll();
      showToast('Position loaded from FEN.');
      scheduleTurnIfAI();
    } catch (err) {
      showToast(`Invalid FEN: ${err.message}`);
    }
  });

  document.getElementById('clearLogBtn').addEventListener('click', () => {
    thoughtFeedEl.innerHTML =
      '<div class="empty-state">When an LLM plays a move, its reasoning and latency will appear here.</div>';
  });

  promoModal.addEventListener('click', (e) => {
    if (e.target === promoModal) {
      promoModal.classList.remove('open');
      pendingPromotion = null;
    }
  });

  // Boot
  renderAll();
  loadProviders();
})();
