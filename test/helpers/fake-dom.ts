import type { Page } from 'playwright-core';
import { clickButton } from '../../src/browser/buttons.js';
import type { ButtonPattern } from '../../src/browser/buttons.js';
import { findControl } from '../../src/tools/cart/rows.js';
import type { ControlQuery } from '../../src/tools/cart/rows.js';

// findControl runs in the page; here it runs against a stand-in for the cart's DOM.
export class FakeEl {
  parentElement: FakeEl | null = null;
  clicks = 0;
  disabled = false;
  constructor(
    readonly tag: string,
    readonly attrs: Record<string, string> = {},
    readonly kids: Array<FakeEl | string> = [],
  ) {
    for (const k of kids) if (k instanceof FakeEl) k.parentElement = this;
  }
  get textContent(): string {
    return this.kids.map((k) => (typeof k === 'string' ? k : k.textContent)).join('');
  }
  get value(): string {
    return this.attrs.value ?? '';
  }
  getAttribute(name: string): string | null {
    return this.attrs[name] ?? null;
  }
  click(): void {
    this.clicks++;
  }
  querySelectorAll(selector: string): FakeEl[] {
    const els = this.kids.filter((k) => k instanceof FakeEl);
    const wanted = selector.split(/\s+/).at(-1) ?? selector;
    const matches = (k: FakeEl): boolean =>
      wanted === '*'
        ? true
        : wanted === 'input[type="checkbox"]'
          ? k.tag === 'input' && k.attrs.type === 'checkbox'
          : wanted.startsWith('.')
            ? (k.attrs.class ?? '').split(/\s+/).includes(wanted.slice(1))
            : k.tag === wanted;
    return els.flatMap((k) => [...(matches(k) ? [k] : []), ...k.querySelectorAll(selector)]);
  }
  querySelector(selector: string): FakeEl | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

export function fakeCartRow(href: string, title: string, variant: string, quantity = 1) {
  const box = new FakeEl('input', { type: 'checkbox' });
  const del = new FakeEl('button', {}, ['Hapus']);
  const plus = new FakeEl('button', { 'aria-label': 'Increase' });
  const row = new FakeEl('div', {}, [
    new FakeEl('div', {}, [box]),
    new FakeEl('a', { href }, [new FakeEl('img')]),
    new FakeEl('div', {}, [new FakeEl('a', { href }, [title])]),
    ...(variant
      ? [new FakeEl('div', {}, ['Variations:', new FakeEl('span', {}, [` ${variant}`])])]
      : []),
    new FakeEl('div', {}, [
      new FakeEl('button', { 'aria-label': 'Decrease' }),
      new FakeEl('input', { value: String(quantity) }),
      plus,
    ]),
    del,
  ]);
  return { row, box, del, plus };
}

export function inFakeCart(rows: FakeEl[], query: ControlQuery) {
  const g = globalThis as { document?: unknown };
  // The shop's own checkbox sits above its rows, as on the real page.
  const body = new FakeEl('body', {}, [
    new FakeEl('section', {}, [new FakeEl('input', { type: 'checkbox' }), ...rows]),
  ]);
  g.document = { body, querySelectorAll: (s: string) => body.querySelectorAll(s) };
  try {
    return findControl(query);
  } finally {
    delete g.document;
  }
}

// clickButton's matcher runs in the page; here it runs against a stand-in DOM.
export function fakeButton(text: string, attrs: Record<string, string> = {}, disabled = false) {
  return {
    textContent: text,
    disabled,
    clicks: 0,
    getAttribute: (name: string) => attrs[name] ?? null,
    click() {
      this.clicks++;
    },
  };
}

export async function clickIn(buttons: ReturnType<typeof fakeButton>[], pattern: ButtonPattern) {
  const g = globalThis as { document?: unknown };
  g.document = { querySelectorAll: () => buttons };
  const page = { evaluate: (fn: (arg: unknown) => unknown, arg: unknown) => fn(arg) };
  try {
    return await clickButton(page as unknown as Page, pattern);
  } finally {
    delete g.document;
  }
}

export const DELETE = '^(delete|hapus)$';
