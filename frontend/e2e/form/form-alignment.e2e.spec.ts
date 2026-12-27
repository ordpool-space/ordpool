import { test, expect, Page } from '@playwright/test';
import { DELEGATE_TARGET, INSCRIBED_COIN_INSCRIPTION, LONG_RUNE_NAME, largeTextFile, textFile, visit } from './form-harness';

/**
 * HQ FORM-CONCEPT.md, "Spacing, alignment, type": every element of a form
 * starts on the column's left edge, the fields, the button and the "Paid
 * from" value end on its right edge, the sections sit exactly one large gap
 * apart and their parts one small gap apart, and the connect dialog's row
 * buttons have one width. Measured in the
 * real layout at 1280 and 390, so an element pushed off the line by a stray
 * margin, padding or wrapper fails here even when every unit test is green.
 */

const WIDTHS = [1280, 390, 360, 320] as const;
/** Rounding of sub-pixel layout; a 4 px shift is far outside it. */
const TOLERANCE = 0.5;

interface Box { what: string; left: number; top: number; bottom: number; }

/** The form column's two spacing tokens, read from the custom properties the layout uses. */
async function tokens(page: Page): Promise<{ gap: number; column: Box }> {
  return page.locator('.mint-column').first().evaluate((el) => {
    const px = (v: string): number => {
      const probe = document.createElement('div');
      probe.style.height = v;
      el.appendChild(probe);
      const h = probe.getBoundingClientRect().height;
      probe.remove();
      return h;
    };
    const r = el.getBoundingClientRect();
    return { gap: px(getComputedStyle(el).getPropertyValue('--mint-gap')), column: { what: 'column', left: r.left, top: r.top, bottom: r.bottom } };
  });
}

/** The visible boxes of `selector`, each labelled with the selector. */
async function boxes(page: Page, selector: string): Promise<Box[]> {
  return page.locator(selector).evaluateAll((els, sel) => els
    .map((e) => e.getBoundingClientRect())
    .filter((r) => r.width > 0 && r.height > 0)
    .map((r) => ({ what: sel, left: r.left, top: r.top, bottom: r.bottom })), selector);
}

/** Every selector names at least one visible element, and each starts on the column's left edge. */
async function expectOneLeftEdge(page: Page, selectors: string[]): Promise<void> {
  // Some parts appear once the dropped file is read ("Advanced"), so the measurement starts when all of them are there.
  for (const selector of selectors) {
    await expect.poll(async () => (await boxes(page, selector)).length, { message: `${selector} is on the page` }).toBeGreaterThan(0);
  }
  const { column } = await tokens(page);
  for (const selector of selectors) {
    const found = await boxes(page, selector);
    expect(found.length, `${selector} is on the page`).toBeGreaterThan(0);
    for (const b of found) {
      expect(Math.abs(b.left - column.left), `${selector} starts on the column's left edge (${b.left} vs ${column.left})`).toBeLessThanOrEqual(TOLERANCE);
    }
  }
}

/**
 * The visible boxes the layout of `parent` places: its children, and in the
 * place of a child with `display: contents` (the lock around the fields), which
 * has no box of its own, that child's children.
 */
async function sectionBoxes(page: Page, parent: string): Promise<Box[]> {
  return page.locator(parent).evaluateAll((els, sel) => {
    const placed = (e: Element): Element[] => Array.from(e.children).flatMap((k) => getComputedStyle(k).display === 'contents' ? placed(k) : [k]);
    return els
      .flatMap(placed)
      .map((e) => e.getBoundingClientRect())
      .filter((r) => r.width > 0 && r.height > 0)
      .map((r) => ({ what: sel, left: r.left, top: r.top, bottom: r.bottom }));
  }, parent);
}

/** The sections of the column and of the form sit exactly one large gap apart. */
async function expectSectionGaps(page: Page): Promise<void> {
  const { gap } = await tokens(page);
  expect(gap).toBeGreaterThan(0);
  for (const parent of ['.mint-column', '.mint-form']) {
    const kids = await sectionBoxes(page, parent);
    expect(kids.length, `${parent} has sections`).toBeGreaterThan(1);
    for (let i = 1; i < kids.length; i++) {
      const between = kids[i].top - kids[i - 1].bottom;
      expect(Math.abs(between - gap), `${parent}: gap ${i} is the section token (${between} vs ${gap})`).toBeLessThanOrEqual(TOLERANCE);
    }
  }
}

/**
 * Inside every section (and an open Details) the parts start at the section's
 * top and sit exactly one small gap apart, so a part pushed down inside its
 * section fails even though the section's own box has not moved.
 */
async function expectInnerGaps(page: Page): Promise<void> {
  await expectPartGaps(page, '--mint-gap-inner', '.mint-column .mint-section, .mint-column .mint-details[open], .mint-column .mint-details-body:not(.mint-advanced > *)');
  // "Advanced" holds fields, which sit one large gap apart like sections.
  await expectPartGaps(page, '--mint-gap', '.mint-column .mint-advanced > .mint-details-body');
}

async function expectPartGaps(page: Page, token: string, selector: string): Promise<void> {
  const inner = await page.locator('.mint-column').first().evaluate((el, t) => {
    const probe = document.createElement('div');
    probe.style.height = getComputedStyle(el).getPropertyValue(t);
    el.appendChild(probe);
    const h = probe.getBoundingClientRect().height;
    probe.remove();
    return h;
  }, token);
  expect(inner).toBeGreaterThan(0);
  const sections = await page.locator(selector).evaluateAll((els) => {
    // A child with `display: contents` has no box: its children stand in its place.
    const placed = (e: Element): Element[] => Array.from(e.children).flatMap((k) => getComputedStyle(k).display === 'contents' ? placed(k) : [k]);
    return els
      .map((e) => ({
        what: (e.getAttribute('data-form-section') ?? e.getAttribute('data-testid') ?? e.className).toString(),
        top: e.getBoundingClientRect().top,
        height: e.getBoundingClientRect().height,
        kids: placed(e).map((k) => k.getBoundingClientRect()).filter((r) => r.width > 0 && r.height > 0).map((r) => ({ top: r.top, bottom: r.bottom })),
      }))
      .filter((s) => s.height > 0 && s.kids.length > 0);
  });
  for (const sec of sections) {
    expect(Math.abs(sec.kids[0].top - sec.top), `${sec.what}: its first part starts at its top`).toBeLessThanOrEqual(TOLERANCE);
    for (let i = 1; i < sec.kids.length; i++) {
      const between = sec.kids[i].top - sec.kids[i - 1].bottom;
      expect(Math.abs(between - inner), `${sec.what}: part ${i} is ${token} below the last (${between} vs ${inner})`).toBeLessThanOrEqual(TOLERANCE);
    }
  }
}

/**
 * A number never breaks away from its unit or word ("1 049 sat", "153 vB",
 * "400 000 weight units", a fee rate): each such pair renders as one line box.
 */
async function expectNumbersWhole(page: Page): Promise<void> {
  const split = await page.locator('.mint-column .mint-nw, .mint-column .mint-num, .mint-column .mint-fee-rate').evaluateAll((els) => els
    .filter((e) => e.getClientRects().length > 0)
    .filter((e) => new Set(Array.from(e.getClientRects()).filter((r) => r.width > 0).map((r) => Math.round(r.top))).size > 1)
    .map((e) => (e.textContent ?? '').trim()));
  expect(split, 'numbers broken away from their unit').toEqual([]);
}

/**
 * The ledger's rows (HQ FORM-CONCEPT.md): one line where the column holds
 * them, which it does at 390 and up. Below, a label may break between words,
 * while every amount stays one line and stands on its label's first line.
 * Lines are counted on the TEXT with a Range: a grid cell is one box however
 * many lines its text takes. No cell's text runs past its own box.
 */
async function expectLedgerOneLine(page: Page, width: number): Promise<void> {
  const rows = await page.locator('.mint-ledger-row, .mint-ledger-full').evaluateAll((els) => els.map((row) => {
    const range = document.createRange();
    const cells = Array.from(row.children).filter((c) => c.getBoundingClientRect().width > 0 && (c.textContent ?? '').trim());
    return cells.map((c) => {
      range.selectNodeContents(c);
      const rects = Array.from(range.getClientRects()).filter((r) => r.width > 0);
      // One line = rects whose vertical middles fall inside each other's band
      // (a button and monospace text on one line have different tops).
      const bands: { top: number; bottom: number }[] = [];
      for (const r of [...rects].sort((a, b) => a.top - b.top)) {
        const mid = (r.top + r.bottom) / 2;
        const band = bands.find((b) => mid >= b.top && mid <= b.bottom);
        if (band) { band.top = Math.min(band.top, r.top); band.bottom = Math.max(band.bottom, r.bottom); } else { bands.push({ top: r.top, bottom: r.bottom }); }
      }
      const box = c.getBoundingClientRect();
      return { fiat: c.classList.contains('mint-fiat'), right: Math.max(...rects.map((r) => r.right)), full: row.classList.contains('mint-ledger-full'), text: (c.textContent ?? '').trim(), lines: bands.length, firstTop: bands.length ? (bands[0].top + bands[0].bottom) / 2 : 0, overflow: Math.max(...rects.map((r) => r.right)) > box.right + 0.5 || Math.min(...rects.map((r) => r.left)) < box.left - 0.5 };
    });
  }));
  const bad: string[] = [];
  for (const cells of rows) {
    const [label, ...values] = cells;
    if (!label) { continue; }
    for (const c of cells) { if (c.overflow) { bad.push(`${c.text}: runs past its cell`); } }
    if (width >= 390 && label.lines > 1) { bad.push(`${label.text}: ${label.lines} lines`); }
    const sat = values.find((v) => !v.fiat);
    for (const v of values) {
      if (v.lines > 1) { bad.push(`${v.text}: ${v.lines} lines`); }
      // Below 576 px the fiat amount stands under the sat amount, same right
      // edge (FORM-CONCEPT cb61a73); every other amount on the label's first line.
      if (v.fiat && width < 576 && sat) {
        if (v.firstTop <= sat.firstTop + 3) { bad.push(`${v.text}: not under ${sat.text}`); }
        if (Math.abs(v.right - sat.right) > 0.5) { bad.push(`${v.text}: not right-aligned under ${sat.text}`); }
      } else if (!label.full && Math.abs(v.firstTop - label.firstTop) > 3) { bad.push(`${v.text}: not on the first line of ${label.text}`); }
    }
  }
  expect(bad, 'ledger cells that wrap, overflow or leave their label\'s first line').toEqual([]);
}

/**
 * The fee bar holds at every width (HQ FORM-CONCEPT.md): one row of four from
 * 390 px, below that 2 x 2 (No priority | Low, Medium | High). No segment
 * name and no rate is cut (scrollWidth within clientWidth), no rate's glyphs
 * run past their segment, and the last tile of each row ends inside the bar.
 */
async function expectFeeBarFits(page: Page, width: number): Promise<void> {
  await expect(page.getByTestId('fee-tile'), 'the fee bar shows its four segments').toHaveCount(4);
  const m = await page.getByTestId('fee-bar').evaluate((bar) => {
    const barBox = bar.getBoundingClientRect();
    const segs = Array.from(bar.querySelectorAll('[data-testid="fee-tile"]'));
    const out: string[] = [];
    for (const seg of segs) {
      const box = seg.getBoundingClientRect();
      for (const el of Array.from(seg.querySelectorAll('.mint-fee-strip, .mint-fee-rate')) as HTMLElement[]) {
        if (el.scrollWidth > el.clientWidth) { out.push(`"${el.textContent?.trim()}" is cut (${el.scrollWidth} > ${el.clientWidth})`); }
      }
      // The glyphs only: a Range over the element would also return the boxes
      // of the elements inside it (app-fee-rate's host).
      const rects: DOMRect[] = [];
      const walker = document.createTreeWalker(seg.querySelector('.mint-fee-rate') as Node, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        if (!(n.textContent ?? '').trim()) { continue; }
        const range = document.createRange();
        range.selectNodeContents(n);
        rects.push(...Array.from(range.getClientRects()).filter((r) => r.width > 0));
      }
      const past = Math.max(...rects.map((r) => Math.max(r.right - box.right, box.left - r.left)));
      if (past > 0.5) { out.push(`rate "${seg.querySelector('.mint-fee-rate')?.textContent?.trim()}" runs ${past.toFixed(1)} px past its segment`); }
    }
    const rows = new Map<number, DOMRect[]>();
    for (const seg of segs) {
      const r = seg.getBoundingClientRect();
      const key = Math.round(r.top);
      rows.set(key, [...(rows.get(key) ?? []), r]);
    }
    for (const row of rows.values()) {
      const last = Math.max(...row.map((r) => r.right));
      if (last > barBox.right + 0.5) { out.push(`a row's last tile ends ${(last - barBox.right).toFixed(1)} px past the bar`); }
    }
    // The rates of one row stand on one baseline (FORM-CONCEPT c9f8dce): the
    // bottom of each rate's number glyphs, within 1 px across the row.
    const baselines = new Map<number, number[]>();
    for (const seg of segs) {
      const walker = document.createTreeWalker(seg.querySelector('.mint-fee-rate') as Node, NodeFilter.SHOW_TEXT);
      const first = walker.nextNode();
      if (!first) { out.push('a segment shows no rate'); continue; }
      const range = document.createRange();
      range.selectNodeContents(first);
      const glyphs = Array.from(range.getClientRects()).filter((r) => r.width > 0);
      const key = Math.round(seg.getBoundingClientRect().top);
      baselines.set(key, [...(baselines.get(key) ?? []), Math.max(...glyphs.map((r) => r.bottom))]);
    }
    for (const row of baselines.values()) {
      const spread = Math.max(...row) - Math.min(...row);
      if (spread > 1) { out.push(`the rates of a row stand ${spread.toFixed(1)} px apart`); }
    }
    // Headroom per segment (FORM-CONCEPT 08bec19): the segment's width minus
    // its widest unbreakable content, the strip's text plus its padding or
    // the rate's text, measured on the glyphs.
    const textWidth = (el: Element): number => {
      let left = Infinity;
      let right = -Infinity;
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        if (!(n.textContent ?? '').trim()) { continue; }
        const range = document.createRange();
        range.selectNodeContents(n);
        for (const r of Array.from(range.getClientRects()).filter((x) => x.width > 0)) { left = Math.min(left, r.left); right = Math.max(right, r.right); }
      }
      return right - left;
    };
    const slack = segs.map((seg) => {
      const strip = seg.querySelector('.mint-fee-strip') as HTMLElement;
      const cs = getComputedStyle(strip);
      const need = Math.max(textWidth(strip) + parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight), textWidth(seg.querySelector('.mint-fee-rate') as Element));
      return Math.round((seg.getBoundingClientRect().width - need) * 10) / 10;
    });
    return { out, slack, rows: Array.from(rows.values()).map((r) => r.length) };
  });
  console.log(`fee bar headroom at ${width} px: ${m.slack.join(' | ')}`);
  expect(m.out, 'fee bar').toEqual([]);
  expect(Math.min(...m.slack), `fee bar headroom per segment at ${width} px (${m.slack.join(', ')})`).toBeGreaterThanOrEqual(4);
  expect(m.rows, 'fee bar rows').toEqual(width >= 390 ? [4] : [2, 2]);
}

/** The ledger stays inside the column: its box and its content end at or before the column's right edge. */
async function expectLedgerInColumn(page: Page): Promise<void> {
  const over = await page.locator('.mint-column').first().evaluate((col) => {
    const ledger = col.querySelector('.mint-ledger');
    if (!ledger) { return 'no ledger'; }
    const right = col.getBoundingClientRect().right;
    const box = ledger.getBoundingClientRect();
    const content = Math.max(box.right, box.left + ledger.scrollWidth,
      ...Array.from(ledger.querySelectorAll('span')).map((e) => e.getBoundingClientRect().right));
    return Math.round((content - right) * 10) / 10;
  });
  expect(over, 'px the ledger runs past the column').toBeLessThanOrEqual(TOLERANCE);
}

/**
 * "Paid from" (HQ FORM-CONCEPT.md): one line where the column holds it, which
 * it does at 390 and up. Otherwise the value (outpoint plus "Change") moves to
 * a second line, starting below the label. The label stays one line.
 */
async function expectPaidFromLayout(page: Page, width: number): Promise<void> {
  const m = await page.locator('[data-testid="paid-from"]').evaluate((el) => {
    const lines = (e: Element): number => new Set(Array.from(e.getClientRects()).filter((r) => r.width > 0).map((r) => Math.round(r.top))).size;
    const label = el.firstElementChild as HTMLElement;
    const value = el.querySelector('.mint-ledger-wide') as HTMLElement;
    const l = label.getBoundingClientRect();
    const v = value.getBoundingClientRect();
    return { labelLines: lines(label), sameLine: Math.abs(v.top - l.top) < l.height / 2, below: v.top >= l.bottom - 1 };
  });
  expect(m.labelLines, '"Paid from" label is one line').toBe(1);
  if (width >= 390) {
    expect(m.sameLine, 'Paid from is one line').toBe(true);
  } else {
    expect(m.sameLine || m.below, 'the value sits on the label\'s line or wholly below it').toBe(true);
  }
}

/**
 * The open coin list's cards: every word of a card line (what an ordinary
 * space separates: an identifier, a rune name, a number joined to its unit
 * by a no-break space) stands whole on one line and inside its card. A line
 * may break between words, never inside one.
 */
async function expectWordsWhole(page: Page, boxes: string, lineSelector: string, what: string): Promise<void> {
  await expect(page.locator(boxes).first()).toBeVisible();
  const bad = await page.locator(boxes).evaluateAll((cards, sel) => cards.flatMap((card) => {
    const out: string[] = [];
    const cardBox = card.getBoundingClientRect();
    const lines = Array.from(card.querySelectorAll(sel));
    for (const line of lines) {
      const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        const text = n.textContent ?? '';
        const re = /[^ \n\t]+/g;
        for (let m = re.exec(text); m; m = re.exec(text)) {
          const range = document.createRange();
          range.setStart(n, m.index);
          range.setEnd(n, m.index + m[0].length);
          const rects = Array.from(range.getClientRects()).filter((r) => r.width > 0);
          const tops = new Set(rects.map((r) => Math.round((r.top + r.bottom) / 2)));
          // A word breaks only when it is wider than its line (overflow-wrap:
          // anywhere, FORM-CONCEPT 8e5971a), never when it would fit whole.
          const lineBox = (n.parentElement as HTMLElement).closest(sel)?.getBoundingClientRect().width ?? cardBox.width;
          const wordWidth = rects.reduce((sum, r) => sum + r.width, 0);
          if (tops.size > 1 && wordWidth <= lineBox) { out.push(`"${m[0]}" breaks across ${tops.size} lines though it fits`); }
          if (rects.some((r) => r.right > cardBox.right + 0.5)) { out.push(`"${m[0]}" runs past its card`); }
        }
      }
    }
    return out;
  }), lineSelector);
  expect(bad, `${what} words`).toEqual([]);
}

async function expectCoinCardsWhole(page: Page): Promise<void> {
  await expectWordsWhole(page, '[data-testid="utxo-row"]', '.mint-coin-line', 'coin card');
}

/**
 * The cost line (HQ FORM-CONCEPT, point 4): where the column cannot hold it,
 * it breaks only between its units. "You pay N sat" stays whole, "($x)"
 * stays whole, "M vB" stays whole and ends on the column's right edge.
 * Measured on the text with a Range, line bands by vertical overlap.
 */
async function expectCostLineUnits(page: Page): Promise<void> {
  const bad = await page.locator('.mint-column').first().evaluate((col) => {
    const out: string[] = [];
    const edge = col.getBoundingClientRect().right;
    const price = col.querySelector('[data-testid="cost-price"]') as HTMLElement;
    const size = col.querySelector('[data-testid="cost-size"]') as HTMLElement;
    const lines = (rects: DOMRect[]): number => {
      const bands: { top: number; bottom: number }[] = [];
      for (const r of [...rects].sort((a, b) => a.top - b.top)) {
        const mid = (r.top + r.bottom) / 2;
        const band = bands.find((b) => mid >= b.top && mid <= b.bottom);
        if (band) { band.top = Math.min(band.top, r.top); band.bottom = Math.max(band.bottom, r.bottom); } else { bands.push({ top: r.top, bottom: r.bottom }); }
      }
      return bands.length;
    };
    const unit = (name: string, range: Range): void => {
      const rects = Array.from(range.getClientRects()).filter((r) => r.width > 0);
      if (lines(rects) > 1) { out.push(`"${range.toString().trim()}" (${name}) breaks`); }
      if (rects.some((r) => r.right > edge + 0.5)) { out.push(`"${range.toString().trim()}" (${name}) runs past the column`); }
    };
    const pay = document.createRange();
    pay.setStart(price, 0);
    pay.setEndAfter(price.querySelector('strong') as Node);
    unit('price', pay);
    const walker = document.createTreeWalker(price, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const i = (n.textContent ?? '').indexOf('(');
      if (i < 0) { continue; }
      const fiat = document.createRange();
      fiat.setStart(n, i);
      fiat.setEnd(n, (n.textContent ?? '').indexOf(')') + 1);
      unit('fiat', fiat);
    }
    const vb = document.createRange();
    vb.selectNodeContents(size);
    unit('size', vb);
    const sizeRight = Math.max(...Array.from(vb.getClientRects()).map((r) => r.right));
    if (Math.abs(sizeRight - edge) > 0.5) { out.push(`"${size.textContent?.trim()}" ends ${(edge - sizeRight).toFixed(1)} px before the column's right edge`); }
    return out;
  });
  expect(bad, 'cost line units').toEqual([]);
}

/** No horizontal scroll: the page, header included, fits the viewport. */
async function expectNoSideScroll(page: Page): Promise<void> {
  const [scroll, client] = await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
  expect(scroll, 'page width fits the viewport').toBeLessThanOrEqual(client);
}

/** What every form shows with a clean coin and Details open: the left-edge elements of the anatomy. */
const CONNECTED_EDGES = [
  '.mint-title', '.mint-lede', 'app-ordpool-fees-box-clickable', '.mint-form .input-group-lg',
  '.mint-cost', '.mint-details > summary', '.mint-ledger-row:not(.mint-ledger-part) > span:first-child',
  '[data-testid="paid-from"] > span:first-child', '.mint-button',
];

/** What ends on the column's right edge: the fields, the button and the "Paid from" value. */
const RIGHT_EDGES = ['.mint-form .input-group-lg', '.mint-button', '[data-testid="paid-from"] > .mint-ledger-wide'];

async function expectOneRightEdge(page: Page, selectors: string[]): Promise<void> {
  const right = await page.locator('.mint-column').first().evaluate((el) => el.getBoundingClientRect().right);
  for (const selector of selectors) {
    const found = await page.locator(selector).evaluateAll((els) => els.map((e) => e.getBoundingClientRect()).filter((r) => r.width > 0).map((r) => r.right));
    expect(found.length, `${selector} is on the page`).toBeGreaterThan(0);
    for (const r of found) {
      expect(Math.abs(r - right), `${selector} ends on the column's right edge (${r} vs ${right})`).toBeLessThanOrEqual(TOLERANCE);
    }
  }
}

/**
 * The ledger's numbers end on its right edge (HQ FORM-CONCEPT.md, "Cost
 * line"): the rightmost glyph of the value columns, measured with a Range on
 * the text, not the cell box, stands where the ledger's box ends. An empty
 * column left in the grid (the fiat column without a rate) keeps its gap and
 * holds the numbers off the edge while every box still lines up, so the box
 * checks cannot see it. The "Paid from" row is left out: its "Change" link
 * ends on the edge either way.
 */
async function ledgerTextEdgeViolations(page: Page): Promise<string[]> {
  return page.locator('.mint-ledger').first().evaluate((el) => {
    const edge = el.getBoundingClientRect().right;
    const range = document.createRange();
    let right = -Infinity;
    for (const cell of Array.from(el.querySelectorAll('.mint-ledger-row > span:not(:first-child)'))) {
      if (!(cell.textContent ?? '').trim()) { continue; }
      range.selectNodeContents(cell);
      const rects = Array.from(range.getClientRects()).filter((r) => r.width > 0);
      if (rects.length) { right = Math.max(right, ...rects.map((r) => r.right)); }
    }
    if (right === -Infinity) { return ['the ledger shows no number']; }
    const off = edge - right;
    return Math.abs(off) > 0.5 ? [`the ledger's numbers end ${off.toFixed(1)} px before its right edge`] : [];
  });
}

/** The ledger check turns red when the numbers stop 4 px short of the edge. */
async function expectLedgerTextEdge(page: Page, what: string): Promise<void> {
  expect(await ledgerTextEdgeViolations(page), `ledger numbers, ${what}`).toEqual([]);
  await page.locator('.mint-ledger').first().evaluate((el: HTMLElement) => { el.style.paddingRight = '4px'; });
  expect(await ledgerTextEdgeViolations(page)).toContainEqual(expect.stringContaining('end 4.0 px before its right edge'));
  await page.locator('.mint-ledger').first().evaluate((el: HTMLElement) => { el.style.paddingRight = ''; });
}

interface PaidFromValue {
  fits: boolean; sameLine: boolean; below: boolean;
  outpointRight: number; changeRight: number; rowRight: number;
  outpointLines: number; outpointText: string; outpointSize: string; changeSize: string; labelSize: string;
}

/** The "Paid from" value as laid out: whether outpoint and "Change" fit side by side in the row, and where each sits. */
async function paidFromValue(page: Page): Promise<PaidFromValue> {
  return page.locator('[data-testid="paid-from"]').evaluate((row) => {
    const outpoint = row.querySelector('[data-testid="paid-from-outpoint"]') as HTMLElement;
    const change = row.querySelector('[data-testid="coin-list-toggle"]') as HTMLElement;
    const value = row.querySelector('.mint-ledger-wide') as HTMLElement;
    const label = row.firstElementChild as HTMLElement;
    const o = outpoint.getBoundingClientRect();
    const c = change.getBoundingClientRect();
    const gap = parseFloat(getComputedStyle(value).columnGap) || 0;
    const oMid = (o.top + o.bottom) / 2;
    const cMid = (c.top + c.bottom) / 2;
    return {
      fits: o.width + gap + c.width <= row.getBoundingClientRect().width + 0.5,
      sameLine: cMid > o.top && cMid < o.bottom && oMid > c.top && oMid < c.bottom,
      below: c.top >= o.bottom - 1,
      outpointRight: o.right, changeRight: c.right, rowRight: row.getBoundingClientRect().right,
      outpointLines: new Set(Array.from(outpoint.getClientRects()).filter((r) => r.width > 0).map((r) => Math.round(r.top))).size,
      outpointText: outpoint.textContent ?? '',
      outpointSize: getComputedStyle(outpoint).fontSize, changeSize: getComputedStyle(change).fontSize, labelSize: getComputedStyle(label).fontSize,
    };
  });
}

/**
 * "Change" never breaks alone (HQ FORM-CONCEPT.md, c91a8e4): it stands on the
 * line of the outpoint it changes wherever the two fit side by side, and only
 * where they do not, it moves under the outpoint, both flush with the right
 * edge. The decision follows the fit, not the viewport, so the row is also
 * narrowed by hand to just the outpoint: the wrapped layout is measured at
 * every width. The outpoint keeps its full 8…8 form on one line, and the
 * outpoint and "Change" keep the size of the row's label.
 */
async function expectChangeBesideOutpoint(page: Page): Promise<void> {
  const check = (v: PaidFromValue, what: string): void => {
    expect(v.outpointLines, `${what}: the outpoint is one line`).toBe(1);
    expect(v.outpointText, `${what}: the outpoint keeps its 8…8 form`).toMatch(/^[0-9a-f]{8}\u2026[0-9a-f]{8}:\d+$/);
    expect(v.outpointSize, `${what}: the outpoint has the row's size`).toBe(v.labelSize);
    expect(v.changeSize, `${what}: "Change" has the row's size`).toBe(v.labelSize);
    expect(Math.abs(v.changeRight - v.rowRight), `${what}: "Change" ends on the right edge`).toBeLessThanOrEqual(TOLERANCE);
    if (v.fits) {
      expect(v.sameLine, `${what}: "Change" on the line of the outpoint (${JSON.stringify(v)})`).toBe(true);
    } else {
      expect(v.below, `${what}: "Change" under the outpoint (${JSON.stringify(v)})`).toBe(true);
      expect(Math.abs(v.outpointRight - v.rowRight), `${what}: the outpoint ends on the right edge`).toBeLessThanOrEqual(TOLERANCE);
    }
  };
  check(await paidFromValue(page), 'as laid out');
  const row = page.locator('[data-testid="paid-from"]');
  await row.evaluate((el: HTMLElement) => {
    const o = (el.querySelector('[data-testid="paid-from-outpoint"]') as HTMLElement).getBoundingClientRect();
    const label = (el.firstElementChild as HTMLElement).getBoundingClientRect();
    el.style.width = `${Math.ceil(Math.max(o.width, label.width)) + 1}px`;
    el.style.justifySelf = 'end';
  });
  const narrowed = await paidFromValue(page);
  expect(narrowed.fits, 'the narrowed row cannot hold outpoint and "Change" side by side').toBe(false);
  check(narrowed, 'row narrowed to the outpoint');
  await row.evaluate((el: HTMLElement) => { el.style.width = ''; el.style.justifySelf = ''; });
}

/**
 * HQ FORM-CONCEPT.md, "Identifiers": an identifier inside a sentence keeps the
 * sentence's face (a face change mid-sentence breaks the line), with the full
 * value in its `title`; the "Paid from" outpoint, an identifier in a row of
 * its own, is monospace.
 */
async function expectSentenceIdentifier(page: Page, testId: string): Promise<void> {
  const f = await page.getByTestId(testId).first().evaluate((id) => {
    const sentence = id.parentElement as HTMLElement;
    return { id: getComputedStyle(id).fontFamily, sentence: getComputedStyle(sentence).fontFamily, idSize: getComputedStyle(id).fontSize, sentenceSize: getComputedStyle(sentence).fontSize, title: id.getAttribute('title') ?? '', text: id.textContent ?? '' };
  });
  expect(f.id, `${testId} is in the sentence's face`).toBe(f.sentence);
  expect(f.id, `${testId} is not monospace`).not.toMatch(/monospace/);
  expect(f.idSize, `${testId} has the sentence's size`).toBe(f.sentenceSize);
  expect(f.title.length, `${testId} carries the full value in its title`).toBeGreaterThan(f.text.length);
}

async function expectRowIdentifierMonospace(page: Page): Promise<void> {
  const face = await page.getByTestId('paid-from-outpoint').evaluate((el) => getComputedStyle(el).fontFamily);
  expect(face, 'the "Paid from" outpoint is monospace').toMatch(/monospace/);
}

/**
 * HQ FORM-CONCEPT.md, "Identifiers": in an asset line of `scope` the
 * identifier is in the monospace face at the size of the line around it, the
 * words before it in the line's own text face, and the line's `title` holds
 * the full id the identifier shortens.
 */
async function expectIdentifierFace(page: Page, scope: string): Promise<void> {
  const ids = page.locator(`${scope} [data-testid="asset-line-id"]`);
  expect(await ids.count(), `${scope} names an identifier`).toBeGreaterThan(0);
  const faces = await ids.evaluateAll((els) => els.map((id) => {
    const line = id.parentElement;
    const label = line?.querySelector('[data-testid="asset-line-label"]');
    const style = (e: Element | null | undefined) => (e ? getComputedStyle(e) : null);
    return {
      text: id.textContent,
      title: line?.getAttribute('title') ?? null,
      idFace: style(id)?.fontFamily, idSize: style(id)?.fontSize,
      labelFace: style(label)?.fontFamily, labelSize: style(label)?.fontSize,
      lineFace: style(line)?.fontFamily, lineSize: style(line)?.fontSize,
    };
  }));
  for (const f of faces) {
    const what = `${scope}, "${f.text}"`;
    expect(f.idFace, `${what}: the identifier is monospace`).toMatch(/monospace/);
    expect(f.labelFace, `${what}: the label is in the text face`).not.toMatch(/monospace/);
    expect(f.labelFace, `${what}: the label is in the line's face`).toBe(f.lineFace);
    expect(f.idSize, `${what}: the identifier has the line's size`).toBe(f.lineSize);
    expect(f.labelSize, `${what}: the label has the line's size`).toBe(f.lineSize);
    expect(f.title, `${what}: the title holds the full id`).toBe(INSCRIBED_COIN_INSCRIPTION);
    expect(f.text, `${what}: the shortened id`).toBe(`${INSCRIBED_COIN_INSCRIPTION.slice(0, 8)}\u2026${INSCRIBED_COIN_INSCRIPTION.slice(-8)}`);
  }
}

async function openDetails(page: Page, costTestId: string): Promise<void> {
  await expect(page.getByTestId(costTestId)).toBeVisible();
  await page.locator('details[data-testid$="cost-details"] > summary').click();
  await expect(page.getByTestId('paid-from-outpoint')).toBeVisible();
}

const FORMS: { name: string; path: string; cost: string; edges: string[]; prepare: (page: Page) => Promise<void> }[] = [
  { name: 'CAT-21 mint', path: '/cat21-mint', cost: 'mint-total-cost', edges: [], prepare: async () => undefined },
  {
    name: 'inscribe, single file', path: '/inscribe', cost: 'inscribe-total-cost', edges: ['[data-testid="inscribe-mode"]', '.mint-dropzone', '[data-testid="inscribe-advanced"] > summary'],
    prepare: async (page) => { await page.getByTestId('inscribe-file-input').setInputFiles(textFile('one.txt')); },
  },
  {
    name: 'inscribe, batch', path: '/inscribe', cost: 'inscribe-total-cost', edges: ['[data-testid="inscribe-mode"]', '.mint-dropzone', '[data-testid="inscribe-batch-list"]'],
    prepare: async (page) => {
      await page.getByTestId('inscribe-mode-batch').click();
      await page.getByTestId('inscribe-batch-input').setInputFiles([textFile('one.txt'), textFile('two.txt'), textFile('three.txt')]);
    },
  },
  {
    name: 'inscribe, delegate', path: '/inscribe', cost: 'inscribe-total-cost', edges: ['[data-testid="inscribe-mode"]', '[data-testid="inscribe-delegate-id"]', '[data-testid="inscribe-advanced"] > summary'],
    prepare: async (page) => {
      await page.getByTestId('inscribe-mode-delegate').click();
      await page.getByTestId('inscribe-delegate-id').fill(DELEGATE_TARGET);
    },
  },
];

for (const width of WIDTHS) {
  test.describe(`form alignment at ${width} px`, () => {
    test.beforeEach(async ({ page }) => { await page.setViewportSize({ width, height: 900 }); });

    for (const form of FORMS) {
      test(`${form.name}: one left edge and the section gap, wallet connected, Details open`, async ({ page }) => {
        await visit(page, form.path, { wallet: true });
        await form.prepare(page);
        await openDetails(page, form.cost);
        await expectOneLeftEdge(page, [...CONNECTED_EDGES, ...form.edges]);
        await expectOneRightEdge(page, RIGHT_EDGES);
        await expectPaidFromLayout(page, width);
        await expectSectionGaps(page);
        await expectInnerGaps(page);
        await expectNumbersWhole(page);
        await expectLedgerOneLine(page, width);
        await expectLedgerInColumn(page);
        await expectLedgerTextEdge(page, 'with a fiat rate');
        await expectChangeBesideOutpoint(page);
        await expectFeeBarFits(page, width);
        await expectNoSideScroll(page);
        // Connected, the header button shows the wallet's logo and its name.
        await expect(page.getByTestId('connected-wallet-name').filter({ visible: true }).first()).toHaveText('Leather');

        // The coin list, opened from "Change", is a section of its own: one
        // large gap under the cost block, its cards on the left edge.
        await page.getByTestId('coin-list-toggle').click();
        await expect(page.getByTestId('coin-list')).toBeVisible();
        await expectOneLeftEdge(page, ['[data-testid="coin-list"]', '[data-testid="utxo-row"]', '[data-testid="coin-list-title"]']);
        await expectSectionGaps(page);
        await expectInnerGaps(page);
        await expectFeeBarFits(page, width);
        await expectNoSideScroll(page);
      });

      test(`${form.name}: without a fiat rate the ledger's numbers still end on the right edge`, async ({ page }) => {
        await visit(page, form.path, { wallet: true, rate: false });
        await form.prepare(page);
        await openDetails(page, form.cost);
        // No rate: the cost line names sats alone and every fiat cell is empty.
        await expect(page.getByTestId('cost-price')).toContainText('You pay');
        expect(await page.getByTestId('cost-price').textContent()).not.toContain('(');
        expect((await page.locator('.mint-ledger .mint-fiat').allTextContents()).map((t) => t.trim()).filter(Boolean)).toEqual([]);
        await expectLedgerInColumn(page);
        await expectLedgerTextEdge(page, 'without a fiat rate');
        await expectOneRightEdge(page, RIGHT_EDGES);
        await expectLedgerOneLine(page, width);
        await expectPaidFromLayout(page, width);
        await expectChangeBesideOutpoint(page);
        await expectFeeBarFits(page, width);
        await expectNoSideScroll(page);
      });

      for (const coins of ['both', 'rune'] as const) {
        test(`${form.name}: the open coin list fits, every identifier whole (${coins === 'both' ? 'an inscription' : 'a long rune name'})`, async ({ page }) => {
          await visit(page, form.path, { wallet: true, coins });
          await form.prepare(page);
          await openDetails(page, form.cost);
          await page.getByTestId('coin-list-toggle').click();
          await expect(page.getByTestId('utxo-row')).toHaveCount(2);
          await expect(page.getByTestId('utxo-row-assets')).toBeVisible();
          if (coins === 'rune') { await expect(page.getByTestId('utxo-row-assets')).toContainText(LONG_RUNE_NAME); }
          if (coins === 'both') { await expectIdentifierFace(page, '[data-testid="utxo-row-assets"]'); }
          await expectCoinCardsWhole(page);
          await expectOneLeftEdge(page, ['[data-testid="coin-list"]', '[data-testid="utxo-row"]']);
          await expectNoSideScroll(page);
        });
      }

      test(`${form.name}: a large change at a high rate fits the column`, async ({ page }) => {
        await visit(page, form.path, { wallet: true, coins: 'large', rate: 'high' });
        await form.prepare(page);
        await openDetails(page, form.cost);
        await expect(page.getByTestId('cost-price')).toContainText('(');
        await expectLedgerInColumn(page);
        await expectLedgerOneLine(page, width);
        await expectLedgerTextEdge(page, 'large change, high rate');
        await expectNoSideScroll(page);
      });

      test(`${form.name}: a large amount at a high rate keeps the cost line's units whole`, async ({ page }) => {
        await visit(page, form.path, { wallet: true, coins: 'large', rate: 'high' });
        await form.prepare(page);
        // The single-file form inscribes 40 kB: an eight-digit sat amount and a five-digit fiat one.
        if (form.name === 'inscribe, single file') { await page.getByTestId('inscribe-file-input').setInputFiles(largeTextFile('large.txt')); }
        const fee = page.locator('[data-testid="cat21-fee-rate"], [data-testid="inscribe-fee-rate"]').first();
        await fee.fill('999');
        await fee.blur();
        await expect(page.getByTestId('cost-price')).toContainText('(');
        console.log(`cost line at ${width} px (${form.name}): ${(await page.getByTestId('cost-price').textContent())?.replace(/\s+/g, ' ').trim()} | ${(await page.getByTestId('cost-size').textContent())?.trim()}`);
        await expectCostLineUnits(page);
        await expectNoSideScroll(page);
      });

      test(`${form.name}: the notice names a long rune name inside its box`, async ({ page }) => {
        await visit(page, form.path, { wallet: true, coins: 'rune-only' });
        await form.prepare(page);
        await expect(page.getByTestId('funding-asset-notice')).toBeVisible();
        await expect(page.getByTestId('funding-notice-assets')).toContainText(LONG_RUNE_NAME);
        await expectWordsWhole(page, '[data-testid="funding-asset-notice"]', '.mint-notice-assets > li', 'notice');
        await expectNoSideScroll(page);
      });

      test(`${form.name}: the notice sets the inscription id in the monospace face`, async ({ page }) => {
        await visit(page, form.path, { wallet: true, coins: 'inscribed-only' });
        await form.prepare(page);
        await expect(page.getByTestId('funding-asset-notice')).toBeVisible();
        await expectIdentifierFace(page, '[data-testid="funding-notice-assets"]');
        await expectNoSideScroll(page);
      });

      test(`${form.name}: an identifier inside a sentence keeps the sentence's face`, async ({ page }) => {
        await visit(page, form.path, { wallet: true, coins: 'clean' });
        await form.prepare(page);
        await openDetails(page, form.cost);
        await expectRowIdentifierMonospace(page);
        if (form.name === 'inscribe, delegate') { await expectSentenceIdentifier(page, 'inscribe-delegate-preview-id'); }
        // Pick the one coin, then raise the rate until it no longer covers: the
        // dropped-pick sentence names the coin.
        await page.getByTestId('coin-list-toggle').first().click();
        await page.getByTestId('utxo-row').first().click();
        const fee = page.locator('[data-testid="cat21-fee-rate"], [data-testid="inscribe-fee-rate"]').first();
        await fee.fill('999');
        await fee.blur();
        await expect(page.getByTestId('funding-dropped-outpoint')).toBeVisible();
        await expectSentenceIdentifier(page, 'funding-dropped-outpoint');
        await expectNoSideScroll(page);
      });

      test(`${form.name}: one left edge and the section gap, no wallet`, async ({ page }) => {
        await visit(page, form.path, { wallet: false });
        await form.prepare(page);
        await expect(page.getByTestId('connect-wallet-trigger')).toHaveText('Connect a wallet');
        await expectOneLeftEdge(page, ['.mint-title', '.mint-lede', 'app-ordpool-fees-box-clickable', '.mint-form .input-group-lg', '[data-testid="connect-wallet-trigger"]', ...form.edges]);
        await expectSectionGaps(page);
        await expectInnerGaps(page);
        await expectFeeBarFits(page, width);
        await expectNoSideScroll(page);
      });
    }

    test('connect dialog: one row height, one button width, the buttons right-aligned', async ({ page }) => {
      await visit(page, '/cat21-mint', { wallet: false });
      await page.getByTestId('connect-wallet-trigger').click();
      const rows = page.locator('[data-testid="wallet-picker-list"] > .wallet-row');
      await expect(rows.first()).toBeVisible();
      const measured = await rows.evaluateAll((els) => els.map((row) => {
        const action = row.querySelector('.action');
        const a = action?.getBoundingClientRect();
        return { height: row.getBoundingClientRect().height, width: a?.width ?? 0, right: a?.right ?? 0 };
      }));
      expect(measured.length).toBeGreaterThan(1);
      for (const m of measured) {
        expect(Math.abs(m.height - measured[0].height), 'one row height').toBeLessThanOrEqual(TOLERANCE);
        expect(m.width, 'every row has a button').toBeGreaterThan(0);
        expect(Math.abs(m.width - measured[0].width), 'one button width').toBeLessThanOrEqual(TOLERANCE);
        expect(Math.abs(m.right - measured[0].right), 'one right edge').toBeLessThanOrEqual(TOLERANCE);
      }
    });
  });
}
