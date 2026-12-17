/**
 * UI controller: deals hands, handles input, grades every decision, plays the
 * dealer's turn and tracks stats.
 *
 * Hand phases:
 *   dealing -> player (one or more graded decisions) -> dealer -> done
 *
 * Splitting turns one player hand into two. Split hands are played one at a
 * time, left to right: each gets its second card when its turn starts, and
 * every decision on it is graded like any other.
 */
(function (BJ) {
  'use strict';

  const { cards: Cards, strategy: Strategy } = BJ;
  const STORAGE_KEYS = Object.freeze({ stats: 'bst.stats', settings: 'bst.settings' });
  const LABEL = Strategy.ACTION_LABELS;

  // Split up to three times (four hands). Aces split once and get one card each.
  const MAX_HANDS = 4;

  // Animation timing (ms). Keep DEAL/FLIP in sync with --deal-ms / --flip-ms in styles.css.
  const REDUCED_MOTION = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const TIMING = Object.freeze({
    DEAL: 300,
    DEAL_STAGGER: 140,
    FLIP: 500,
    DEALER_DRAW_GAP: 550,
    NEXT_HAND_GAP: 350,
  });
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, REDUCED_MOTION ? 0 : ms));

  const KEY_TO_ACTION = Object.freeze({
    h: 'hit',
    s: 'stand',
    d: 'double',
    p: 'split',
    r: 'surrender',
  });

  // --------------------------------------------------------------------------
  // Persistence (localStorage may be unavailable, e.g. private mode)
  // --------------------------------------------------------------------------
  const storage = {
    load(key, fallback) {
      try {
        const raw = window.localStorage.getItem(key);
        return raw ? { ...fallback, ...JSON.parse(raw) } : { ...fallback };
      } catch {
        return { ...fallback };
      }
    },
    save(key, value) {
      try {
        window.localStorage.setItem(key, JSON.stringify(value));
      } catch {
        /* ignore */
      }
    },
  };

  const DEFAULT_STATS = Object.freeze({ correct: 0, total: 0, streak: 0, best: 0 });
  const DEFAULT_SETTINGS = Object.freeze({
    focus: 'all',
    showTotals: false, // off by default so you practise adding the cards up yourself
    ...Strategy.DEFAULT_RULES,
  });

  /**
   * One player hand.
   * @typedef {object} PlayerHand
   * @property {Array} cards
   * @property {boolean} fromSplit   Came from a split (no surrender; double only with DAS).
   * @property {boolean} splitAces   Split aces: one card only, no further play.
   * @property {boolean} doubled
   * @property {boolean} surrendered
   * @property {boolean} done        No more decisions on this hand.
   * @property {{ text: string, result: string } | null} outcome
   * @property {HTMLElement} node    Its .player-hand element.
   */
  const newHand = (cards, extra = {}) => ({
    cards,
    fromSplit: false,
    splitAces: false,
    doubled: false,
    surrendered: false,
    done: false,
    outcome: null,
    node: null,
    ...extra,
  });

  const state = {
    handId: 0, // bumps on every deal so stale async turns can bail out
    phase: 'dealing',
    hands: [], // PlayerHand[]
    active: 0, // index of the hand being played
    dealer: [], // [upcard, hole card, ...draws]
    dealerRevealed: false,
    outcome: { text: '', result: '' },
    decisions: [], // { situation, chosen, result, correct }
    stats: storage.load(STORAGE_KEYS.stats, DEFAULT_STATS),
    settings: storage.load(STORAGE_KEYS.settings, DEFAULT_SETTINGS),
  };

  const dealerUp = () => state.dealer[0];
  const activeHand = () => state.hands[state.active];
  const isSplit = () => state.hands.length > 1;

  /** What the current table rules let you do with a hand. */
  function handOptions(hand) {
    const opening = hand.cards.length === 2;
    return {
      opening,
      canDouble: opening && (!hand.fromSplit || state.settings.doubleAfterSplit),
      canSplit: opening && Cards.isPair(hand.cards) && !hand.splitAces && state.hands.length < MAX_HANDS,
      canSurrender: opening && !hand.fromSplit && state.settings.surrender,
    };
  }

  // --------------------------------------------------------------------------
  // DOM references
  // --------------------------------------------------------------------------
  const $ = (id) => document.getElementById(id);
  const el = {
    dock: $('dock'),
    dealerCards: $('dealer-cards'),
    dealerTotal: $('dealer-total'),
    playerHands: $('player-hands'),
    playerTotal: $('player-total'),
    actionButtons: document.querySelectorAll('[data-action]'),
    feedback: $('feedback'),
    verdict: $('feedback-verdict'),
    situation: $('feedback-situation'),
    detail: $('feedback-detail'),
    log: $('decision-log'),
    outcome: $('hand-outcome'),
    nextBtn: $('next-hand'),
    settingsForm: $('settings-form'),
    resetStats: $('reset-stats'),
    openChart: $('open-chart'),
    closeChart: $('close-chart'),
    chartDialog: $('chart-dialog'),
    chartBody: $('chart-body'),
    stats: {
      accuracy: $('stat-accuracy'),
      hands: $('stat-hands'),
      streak: $('stat-streak'),
      best: $('stat-best'),
    },
  };

  // --------------------------------------------------------------------------
  // Card rendering
  // --------------------------------------------------------------------------
  const cardLabel = (card) => `${card.rank} of ${card.suit.name}`;

  /**
   * Build a card element. Every card has both faces so it can be flipped.
   * @param {object} card
   * @param {{ faceDown?: boolean, delay?: number, placed?: boolean }} [opts]
   *   placed: already on the table, so skip the deal animation.
   */
  function renderCard(card, { faceDown = false, delay = 0, placed = false } = {}) {
    const node = document.createElement('div');
    node.className = 'card';
    if (card.suit.color === 'red') node.classList.add('card--red');
    if (faceDown) node.classList.add('is-facedown');
    if (placed) node.classList.add('is-placed');
    node.style.setProperty('--delay', `${delay}ms`);
    node.setAttribute('role', 'img');
    node.setAttribute('aria-label', faceDown ? 'Face-down card' : cardLabel(card));

    const corner = (extra = '') =>
      `<span class="card__corner${extra}"><span>${card.rank}</span><span>${card.suit.symbol}</span></span>`;

    node.innerHTML = `
      <div class="card__inner" aria-hidden="true">
        <div class="card__face card__face--front">
          ${corner()}
          <span class="card__pip">${card.suit.symbol}</span>
          ${corner(' card__corner--bottom')}
        </div>
        <div class="card__face card__face--back"></div>
      </div>`;
    return node;
  }

  function flipCard(node, card) {
    node.classList.remove('is-facedown');
    node.setAttribute('aria-label', cardLabel(card));
  }

  /** Deal a single card onto a hand with the slide-in animation. */
  async function dealCardTo(container, card) {
    container.append(renderCard(card));
    await sleep(TIMING.DEAL);
  }

  /** Build the element for one player hand (label row + card row). */
  function createHandNode() {
    const node = document.createElement('div');
    node.className = 'player-hand';
    node.innerHTML = `
      <p class="player-hand__label">
        <span class="player-hand__name"></span>
        <span class="hand__total"></span>
        <span class="player-hand__result"></span>
      </p>
      <div class="hand__cards"></div>`;
    return node;
  }

  const cardsOf = (hand) => hand.node.querySelector('.hand__cards');

  /**
   * Rebuild every hand's element from state, with cards already in place
   * (used after a split, when one hand becomes two).
   */
  function layoutHands() {
    el.playerHands.replaceChildren(
      ...state.hands.map((hand) => {
        hand.node = createHandNode();
        cardsOf(hand).append(...hand.cards.map((card) => renderCard(card, { placed: true })));
        return hand.node;
      }),
    );
    renderPlayerHands();
  }

  // --------------------------------------------------------------------------
  // Other rendering
  // --------------------------------------------------------------------------
  function formatTotal(cards) {
    const { total, soft } = Cards.handTotal(cards);
    return soft && total < 21 ? `${total - 10} / ${total}` : String(total);
  }

  const RESULT_LABEL = Object.freeze({ win: 'Win', lose: 'Lose', push: 'Push' });

  /** Totals, the active-hand highlight and per-hand results. */
  function renderPlayerHands() {
    const split = isSplit();
    const showTotals = state.settings.showTotals && state.phase !== 'dealing';
    const playing = state.phase === 'player' || state.phase === 'busy';

    // A single hand keeps its total next to "You", like the dealer's.
    el.playerTotal.hidden = split || !showTotals;
    if (!el.playerTotal.hidden) {
      const cards = state.hands[0].cards;
      el.playerTotal.textContent = formatTotal(cards);
      el.playerTotal.classList.toggle('is-bust', Cards.handTotal(cards).total > 21);
    }

    el.playerHands.classList.toggle('is-split', split);
    el.playerHands.classList.toggle('is-playing', playing);

    state.hands.forEach((hand, i) => {
      const node = hand.node;
      const active = split && playing && i === state.active;
      node.classList.toggle('is-active', active);
      if (active) node.setAttribute('aria-current', 'true');
      else node.removeAttribute('aria-current');

      const label = node.querySelector('.player-hand__label');
      label.hidden = !split;
      if (!split) return;

      node.querySelector('.player-hand__name').textContent = `Hand ${i + 1}${hand.doubled ? ' ×2' : ''}`;

      const total = node.querySelector('.hand__total');
      total.hidden = !showTotals;
      total.textContent = formatTotal(hand.cards);
      total.classList.toggle('is-bust', Cards.handTotal(hand.cards).total > 21);

      const result = node.querySelector('.player-hand__result');
      const settled = state.phase === 'done' && hand.outcome;
      result.hidden = !settled;
      result.textContent = settled ? RESULT_LABEL[hand.outcome.result] : '';
      result.dataset.result = settled ? hand.outcome.result : '';
    });
  }

  function renderDealerTotal() {
    el.dealerTotal.hidden = !state.settings.showTotals || !state.dealerRevealed;
    if (el.dealerTotal.hidden) return;
    const { total, soft } = Cards.handTotal(state.dealer);
    // Show the final number once the dealer is done drawing.
    el.dealerTotal.textContent = state.phase === 'done' || !soft ? String(total) : formatTotal(state.dealer);
    el.dealerTotal.classList.toggle('is-bust', total > 21);
  }

  function renderStats() {
    const { correct, total, streak, best } = state.stats;
    el.stats.accuracy.textContent = total ? `${Math.round((correct / total) * 100)}%` : '—';
    el.stats.hands.textContent = String(total);
    el.stats.streak.textContent = String(streak);
    el.stats.best.textContent = String(best);
  }

  function updateButtons() {
    const acting = state.phase === 'player';
    const opts = acting ? handOptions(activeHand()) : {};
    const last = state.decisions[state.decisions.length - 1];
    const showMarks = state.phase === 'done' && last;

    el.actionButtons.forEach((btn) => {
      const action = btn.dataset.action;
      let enabled = acting;
      if (action === 'double') enabled = enabled && opts.canDouble;
      if (action === 'split') enabled = enabled && opts.canSplit;
      if (action === 'surrender') enabled = enabled && opts.canSurrender;
      btn.disabled = !enabled;

      // Mark right/wrong only once the hand is over, so mid-hand highlights
      // don't read as hints for the next decision.
      btn.classList.toggle('is-correct', Boolean(showMarks && action === last.result.action));
      btn.classList.toggle('is-wrong', Boolean(showMarks && !last.correct && action === last.chosen));
    });
  }

  function renderFeedback() {
    const last = state.decisions[state.decisions.length - 1];
    if (!last) {
      el.feedback.hidden = true;
      return;
    }

    el.feedback.classList.toggle('is-correct', last.correct);
    el.feedback.classList.toggle('is-wrong', !last.correct);
    el.verdict.textContent = last.correct
      ? `Correct — ${LABEL[last.chosen]} follows basic strategy.`
      : `Not quite — basic strategy says ${LABEL[last.result.action]}.`;
    el.situation.textContent = last.situation;

    const chartLine = `Chart: ${last.result.code} (${Strategy.CODE_MEANINGS[last.result.code]}).`;
    el.detail.textContent = [chartLine, ...last.result.notes].join(' ');

    renderLog();

    const handFinished = state.phase === 'dealer' || state.phase === 'done';
    el.outcome.hidden = !handFinished;
    el.outcome.textContent = state.outcome.text;
    el.outcome.dataset.result = state.outcome.result;
    el.nextBtn.hidden = state.phase !== 'done';

    el.feedback.hidden = false;
  }

  /** Lists every decision this hand once there's more than one. */
  function renderLog() {
    const items = state.decisions.length > 1 ? state.decisions : [];
    el.log.hidden = items.length === 0;
    el.log.replaceChildren(
      ...items.map((d) => {
        const li = document.createElement('li');
        li.className = d.correct ? 'is-correct' : 'is-wrong';
        const fix = d.correct ? '' : ` (should ${LABEL[d.result.action].toLowerCase()})`;
        li.textContent = `${d.situation}: ${LABEL[d.chosen]}${fix}`;
        return li;
      }),
    );
  }

  function renderAll() {
    renderStats();
    renderFeedback();
    renderPlayerHands();
    updateButtons();
    el.dock.classList.toggle('is-done', state.phase === 'done');
  }

  /**
   * On phones the dock is fixed to the bottom of the screen; mirror its height
   * into --dock-h so the page can pad itself and nothing hides behind it.
   */
  function watchDockHeight() {
    if (!('ResizeObserver' in window)) return;
    const root = document.documentElement;
    new ResizeObserver(() => {
      const fixed = getComputedStyle(el.dock).position === 'fixed';
      root.style.setProperty('--dock-h', fixed ? `${el.dock.offsetHeight}px` : '0px');
    }).observe(el.dock);
  }

  // --------------------------------------------------------------------------
  // Game flow
  // --------------------------------------------------------------------------
  const isCurrent = (id) => id === state.handId;

  /** Deal player, dealer up, player, dealer hole — like a real table. */
  async function dealHand() {
    const id = ++state.handId;
    state.phase = 'dealing';
    state.hands = [newHand(Cards.dealPlayerHand(state.settings.focus))];
    state.active = 0;
    state.dealer = Cards.dealDealerHand();
    state.dealerRevealed = false;
    state.outcome = { text: '', result: '' };
    state.decisions = [];

    const hand = state.hands[0];
    hand.node = createHandNode();
    el.playerHands.replaceChildren(hand.node);
    el.dealerCards.replaceChildren();

    const order = [
      [cardsOf(hand), hand.cards[0], false],
      [el.dealerCards, state.dealer[0], false],
      [cardsOf(hand), hand.cards[1], false],
      [el.dealerCards, state.dealer[1], true],
    ];
    order.forEach(([container, card, faceDown], i) => {
      container.append(renderCard(card, { faceDown, delay: i * TIMING.DEAL_STAGGER }));
    });

    renderDealerTotal();
    renderAll();

    await sleep(TIMING.DEAL_STAGGER * (order.length - 1) + TIMING.DEAL);
    if (!isCurrent(id)) return;

    state.phase = 'player';
    renderPlayerHands();
    updateButtons();
  }

  function recordDecision(chosen) {
    const hand = activeHand();
    const opts = handOptions(hand);
    const result = Strategy.getCorrectAction(
      hand.cards,
      dealerUp().value,
      { doubleAfterSplit: state.settings.doubleAfterSplit, surrender: state.settings.surrender },
      { fromSplit: hand.fromSplit, canSplit: opts.canSplit },
    );
    const correct = chosen === result.action;
    const prefix = isSplit() ? `Hand ${state.active + 1}: ` : '';

    state.decisions.push({
      situation: prefix + Strategy.describeSituation(hand.cards, dealerUp().value),
      chosen,
      result,
      correct,
    });

    const stats = state.stats;
    stats.total += 1;
    if (correct) {
      stats.correct += 1;
      stats.streak += 1;
      stats.best = Math.max(stats.best, stats.streak);
    } else {
      stats.streak = 0;
    }
    storage.save(STORAGE_KEYS.stats, stats);
  }

  async function answer(action) {
    if (state.phase !== 'player') return;
    const btn = document.querySelector(`[data-action="${action}"]`);
    if (!btn || btn.disabled) return;

    const id = state.handId;
    const hand = activeHand();
    recordDecision(action);

    // Lock input while any card is in flight.
    state.phase = 'busy';
    renderAll();

    switch (action) {
      case 'hit':
      case 'double': {
        const card = Cards.randomCard();
        hand.cards.push(card);
        if (action === 'double') {
          hand.doubled = true;
          hand.done = true;
        }
        await dealCardTo(cardsOf(hand), card);
        if (!isCurrent(id)) return;
        break;
      }
      case 'stand':
        hand.done = true;
        break;
      case 'surrender':
        hand.surrendered = true;
        hand.done = true;
        break;
      case 'split':
        splitActiveHand();
        break;
      default:
        break;
    }

    await continuePlay(id);
  }

  /** Turn the active pair into two one-card hands; the left one is played first. */
  function splitActiveHand() {
    const hand = activeHand();
    const aces = hand.cards[0].value === 11;
    const [first, second] = hand.cards;
    const extra = { fromSplit: true, splitAces: aces };
    state.hands.splice(state.active, 1, newHand([first], extra), newHand([second], extra));
    layoutHands();
  }

  /**
   * Keep the hand moving: give a split hand its second card, finish hands that
   * have nothing left to decide, move on to the next hand, and hand over to the
   * dealer once every hand is done.
   */
  async function continuePlay(id) {
    for (;;) {
      const hand = activeHand();

      if (hand.cards.length === 1) {
        // A split hand gets its second card when its turn comes round.
        state.phase = 'busy';
        renderPlayerHands();
        const card = Cards.randomCard();
        hand.cards.push(card);
        await dealCardTo(cardsOf(hand), card);
        if (!isCurrent(id)) return;
        if (hand.splitAces) hand.done = true; // split aces take one card only
      }

      if (Cards.handTotal(hand.cards).total >= 21) hand.done = true;

      if (!hand.done) {
        state.phase = 'player';
        renderAll();
        return;
      }

      if (state.active === state.hands.length - 1) break;

      state.active += 1;
      renderPlayerHands();
      await sleep(TIMING.NEXT_HAND_GAP);
      if (!isCurrent(id)) return;
    }

    await playDealer(id);
  }

  /** Reveal the hole card, let the dealer draw if needed, then settle the hand. */
  async function playDealer(id) {
    state.phase = 'dealer';
    const live = (hand) => !hand.surrendered && Cards.handTotal(hand.cards).total <= 21;
    const dealerMustPlay = state.hands.some(live);
    state.outcome = { text: dealerMustPlay ? 'Dealer’s turn…' : '', result: 'pending' };
    renderAll();

    // Flip the hole card.
    const holeNode = el.dealerCards.children[1];
    flipCard(holeNode, state.dealer[1]);
    await sleep(TIMING.FLIP);
    if (!isCurrent(id)) return;
    state.dealerRevealed = true;
    renderDealerTotal();

    if (dealerMustPlay) {
      while (Cards.dealerShouldHit(state.dealer)) {
        await sleep(TIMING.DEALER_DRAW_GAP);
        if (!isCurrent(id)) return;
        const card = Cards.randomCard();
        state.dealer.push(card);
        await dealCardTo(el.dealerCards, card);
        if (!isCurrent(id)) return;
        renderDealerTotal();
      }
    }

    state.phase = 'done';
    state.outcome = settle();
    renderDealerTotal();
    renderAll();
    el.nextBtn.focus({ preventScroll: true });
  }

  /** Result of one hand against the dealer, plus its win/loss in bets. */
  function settleHand(hand, dealerTotal) {
    const playerTotal = Cards.handTotal(hand.cards).total;
    const stake = hand.doubled ? 2 : 1;
    const doubled = hand.doubled ? ' (doubled)' : '';

    if (hand.surrendered) {
      return { text: 'Surrendered — you get half your bet back.', result: 'lose', net: -0.5 };
    }
    if (playerTotal > 21) {
      return { text: `Bust with ${playerTotal} — dealer wins${doubled}.`, result: 'lose', net: -stake };
    }
    if (dealerTotal > 21) {
      return { text: `Dealer busts with ${dealerTotal} — you win${doubled}!`, result: 'win', net: stake };
    }
    if (playerTotal > dealerTotal) {
      return { text: `${playerTotal} beats ${dealerTotal} — you win${doubled}!`, result: 'win', net: stake };
    }
    if (playerTotal < dealerTotal) {
      return { text: `Dealer’s ${dealerTotal} beats your ${playerTotal}${doubled}.`, result: 'lose', net: -stake };
    }
    return { text: `Push — both have ${playerTotal}.`, result: 'push', net: 0 };
  }

  const formatBets = (n) => {
    const abs = Math.abs(n);
    const sign = n > 0 ? '+' : n < 0 ? '−' : '';
    return `${sign}${abs} ${abs === 1 ? 'bet' : 'bets'}`;
  };

  /** Work out the result of the whole round for display. */
  function settle() {
    const dealerTotal = Cards.handTotal(state.dealer).total;
    const right = state.decisions.filter((d) => d.correct).length;
    const summary =
      state.decisions.length > 1 ? `${right} of ${state.decisions.length} decisions correct.` : '';

    state.hands.forEach((hand) => {
      hand.outcome = settleHand(hand, dealerTotal);
    });

    if (!isSplit()) {
      const { text, result } = state.hands[0].outcome;
      return { text: summary ? `${text} ${summary}` : text, result };
    }

    const net = state.hands.reduce((sum, hand) => sum + hand.outcome.net, 0);
    const lines = state.hands.map((hand, i) => `Hand ${i + 1}: ${hand.outcome.text}`);
    lines.push(`Net: ${formatBets(net)}. ${summary}`.trim());
    return { text: lines.join('\n'), result: net > 0 ? 'win' : net < 0 ? 'lose' : 'push' };
  }

  // --------------------------------------------------------------------------
  // Settings
  // --------------------------------------------------------------------------
  function syncSettingsForm() {
    const form = el.settingsForm.elements;
    form.focus.value = state.settings.focus;
    form.showTotals.checked = state.settings.showTotals;
    form.doubleAfterSplit.checked = state.settings.doubleAfterSplit;
    form.surrender.checked = state.settings.surrender;
  }

  function onSettingsChange() {
    const form = el.settingsForm.elements;
    const focusChanged = form.focus.value !== state.settings.focus;
    state.settings = {
      focus: form.focus.value,
      showTotals: form.showTotals.checked,
      doubleAfterSplit: form.doubleAfterSplit.checked,
      surrender: form.surrender.checked,
    };
    storage.save(STORAGE_KEYS.settings, state.settings);

    // Only a new practice focus needs a new hand; other settings apply in place.
    if (focusChanged) {
      dealHand();
      return;
    }
    renderPlayerHands();
    renderDealerTotal();
    updateButtons();
  }

  function resetStats() {
    state.stats = { ...DEFAULT_STATS };
    storage.save(STORAGE_KEYS.stats, state.stats);
    renderStats();
  }

  // --------------------------------------------------------------------------
  // Strategy chart modal
  // --------------------------------------------------------------------------
  function openChart() {
    if (el.chartDialog.open) return;
    // Rebuilt on every open so it reflects the current DAS / surrender settings.
    el.chartBody.replaceChildren(
      BJ.chart.build({
        doubleAfterSplit: state.settings.doubleAfterSplit,
        surrender: state.settings.surrender,
      }),
    );
    el.chartBody.scrollTop = 0;
    el.chartDialog.showModal();
  }

  function closeChart() {
    el.chartDialog.close();
  }

  function initChart() {
    el.openChart.addEventListener('click', openChart);
    el.closeChart.addEventListener('click', closeChart);
    // A click that lands on the dialog itself (not the panel) is on the backdrop.
    el.chartDialog.addEventListener('click', (event) => {
      if (event.target === el.chartDialog) closeChart();
    });
  }

  // --------------------------------------------------------------------------
  // Events
  // --------------------------------------------------------------------------
  function onKeyDown(event) {
    if (event.ctrlKey || event.metaKey || event.altKey || event.repeat) return;
    if (el.chartDialog.open) {
      // Escape is handled by the dialog itself; C toggles it closed.
      if (event.key.toLowerCase() === 'c') {
        event.preventDefault();
        closeChart();
      }
      return;
    }
    if (event.target.closest('select, input, textarea')) return;

    if (event.key.toLowerCase() === 'c') {
      event.preventDefault();
      openChart();
      return;
    }

    if (event.key === 'Enter' || event.key === ' ') {
      // A focused button already activates on Enter/Space natively.
      if (state.phase === 'done' && !event.target.closest('button')) {
        event.preventDefault();
        dealHand();
      }
      return;
    }

    const action = KEY_TO_ACTION[event.key.toLowerCase()];
    if (action) {
      event.preventDefault();
      answer(action);
    }
  }

  function init() {
    el.actionButtons.forEach((btn) => {
      btn.addEventListener('click', () => answer(btn.dataset.action));
    });
    el.nextBtn.addEventListener('click', dealHand);
    el.settingsForm.addEventListener('change', onSettingsChange);
    el.resetStats.addEventListener('click', resetStats);
    document.addEventListener('keydown', onKeyDown);
    initChart();

    syncSettingsForm();
    watchDockHeight();
    renderStats();
    dealHand();
  }

  init();
})(window.BJ);
