/**
 * Builds the reference strategy chart (hard totals, soft totals, pairs) from
 * the same data the trainer grades against, so the two can never disagree.
 */
(function (BJ) {
  'use strict';

  const S = BJ.strategy;

  // Cell colour class for each chart code. Surrender codes ("Rh", "Rs") are handled separately.
  const CODE_CLASS = Object.freeze({
    H: 'hit',
    S: 'stand',
    D: 'double',
    Ds: 'double',
    Y: 'split',
    'Y/N': 'split-das',
    N: 'no-split',
  });

  const SURRENDER_FALLBACK = Object.freeze({ H: 'hit', S: 'stand' });

  /** Surrender cells read "Rh" / "Rs": surrender if allowed, otherwise hit / stand. */
  const surrenderCode = (base) => `R${base.toLowerCase()}`;

  function meaningOf(code) {
    if (code.startsWith('R')) {
      return `Surrender if allowed, otherwise ${SURRENDER_FALLBACK[code.slice(1).toUpperCase()]}`;
    }
    return S.CODE_MEANINGS[code];
  }

  const create = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  };

  /**
   * @param {string} caption
   * @param {Array<{ label: string, title: string, codes: string[] }>} rows
   */
  function buildTable(caption, rows) {
    const table = create('table', 'chart-table');
    table.append(create('caption', null, caption));

    const head = table.createTHead().insertRow();
    const corner = create('th', 'chart-table__corner', 'You');
    corner.scope = 'col';
    head.append(corner);
    S.UPCARDS.forEach((up) => {
      const th = create('th', null, S.upcardName(up));
      th.scope = 'col';
      th.title = `Dealer shows ${S.upcardName(up)}`;
      head.append(th);
    });

    const body = table.createTBody();
    rows.forEach(({ label, title, codes }) => {
      const tr = body.insertRow();
      const th = create('th', null, label);
      th.scope = 'row';
      th.title = title;
      tr.append(th);
      codes.forEach((code, col) => {
        const td = tr.insertCell();
        const kind = code.startsWith('R') ? 'surrender' : CODE_CLASS[code];
        td.className = `chart-cell chart-cell--${kind}`;
        td.textContent = code;
        td.title = `${title} vs ${S.upcardName(S.UPCARDS[col])}: ${meaningOf(code)}`;
      });
    });
    return table;
  }

  const descending = (table) =>
    Object.keys(table)
      .map(Number)
      .sort((a, b) => b - a);

  function hardRows() {
    const keys = descending(S.HARD);
    const max = keys[0];
    const min = keys[keys.length - 1];
    return keys.map((total) => {
      const surrenderUps = S.SURRENDER[total] || [];
      const codes = S.HARD[total].map((code, col) =>
        surrenderUps.includes(S.UPCARDS[col]) ? surrenderCode(code) : code,
      );
      const label = total === max ? `${total}+` : total === min ? `≤${total}` : String(total);
      return { label, title: `Hard ${label}`, codes };
    });
  }

  function softRows() {
    return descending(S.SOFT).map((total) => ({
      label: `A,${total - 11}`,
      title: `Soft ${total} (A,${total - 11})`,
      codes: S.SOFT[total],
    }));
  }

  function pairRows() {
    return descending(S.PAIRS).map((value) => {
      const r = value === 11 ? 'A' : value === 10 ? 'T' : String(value);
      return { label: `${r},${r}`, title: `Pair of ${r}s`, codes: S.PAIRS[value] };
    });
  }

  function buildLegend(codes, rules) {
    const list = create('dl', 'chart-legend');
    codes.forEach((code) => {
      const item = create('div', 'chart-legend__item');
      const kind = code.startsWith('R') ? 'surrender' : CODE_CLASS[code];
      item.append(create('dt', `chart-cell chart-cell--${kind}`, code));
      let meaning = meaningOf(code);
      if (code === 'Y/N') meaning += ` (DAS is ${rules.doubleAfterSplit ? 'on' : 'off'})`;
      if (code.startsWith('R') && !rules.surrender) meaning += ' (surrender is off)';
      item.append(create('dd', null, meaning));
      list.append(item);
    });
    return list;
  }

  /**
   * Build the full chart for the current rules.
   * @param {{ doubleAfterSplit: boolean, surrender: boolean }} rules
   * @returns {DocumentFragment}
   */
  function build(rules) {
    const sections = [
      ['Hard totals', hardRows()],
      ['Soft totals', softRows()],
      ['Pairs', pairRows()],
    ];

    const frag = document.createDocumentFragment();
    const seen = new Set();
    sections.forEach(([caption, rows]) => {
      rows.forEach((r) => r.codes.forEach((c) => seen.add(c)));
      const wrap = create('div', 'chart-scroll');
      wrap.append(buildTable(caption, rows));
      frag.append(wrap);
    });

    const order = ['H', 'S', 'D', 'Ds', 'Rh', 'Rs', 'Y', 'Y/N', 'N'];
    frag.append(buildLegend(order.filter((c) => seen.has(c)), rules));
    frag.append(
      create(
        'p',
        'chart-note',
        'Dealer hits soft 17. Columns are the dealer upcard. Pairs are checked first; ' +
          'if you don’t split, play the hand as a hard or soft total.',
      ),
    );
    return frag;
  }

  BJ.chart = Object.freeze({ build });
})(window.BJ);
