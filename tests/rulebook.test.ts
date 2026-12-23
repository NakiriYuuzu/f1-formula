/**
 * The rulebook's three readers list the same rules: docs/SPEC.md 3.1, the rules screen of the menus and the rules page
 * of the pause menu.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { RULEBOOK, RULE_GROUPS, SOURCE_LABEL, rulesOf, type RuleGroup } from '../src/data/rulebook';
import { rulesPage } from '../src/ui/hud/controls';
import type { Host } from '../src/ui/menus/screen';
import { RulesScreen } from '../src/ui/menus/screens/rules';

const rows = RULE_GROUPS.flatMap((group) => rulesOf(group.id).map((rule) => ({ group: group.title, source: SOURCE_LABEL[rule.source], title: rule.title, text: rule.text })));

class FakeEl {
  className = '';
  textContent = '';
  readonly children: FakeEl[] = [];
  setAttribute(): void {}
  addEventListener(): void {}
  append(...nodes: FakeEl[]): void {
    this.children.push(...nodes);
  }
  find(cls: string): string[] {
    return this.children.flatMap((c) => [...(c.className === cls ? [c.textContent] : []), ...c.find(cls)]);
  }
}

const g = globalThis as unknown as { document?: unknown };
let saved: unknown;
beforeAll(() => {
  saved = g.document;
  g.document = { createElement: () => new FakeEl() };
});
afterAll(() => {
  g.document = saved;
});

describe('rulebook', () => {
  test('every group is listed, every rule has a source, a title of its own and a text', () => {
    expect(RULE_GROUPS.map((group) => group.id).toSorted()).toEqual((Object.keys(RULEBOOK) as RuleGroup[]).toSorted());
    expect(new Set(rows.map((r) => r.title)).size).toBe(rows.length);
    for (const r of rows) {
      expect(r.source).toBeTruthy();
      expect(r.text).toMatch(/。$/);
      expect(r.text).not.toMatch(/undefined|NaN|\|/);
    }
  });

  test('docs/SPEC.md 3.1 is the same table', async () => {
    const spec = await Bun.file(new URL('../docs/SPEC.md', import.meta.url)).text();
    const table = spec.slice(spec.indexOf('### 3.1 '), spec.indexOf('## 4. ')).split('\n').filter((line) => line.startsWith('| ')).slice(1);
    expect(table).toEqual(rows.map((r) => `| ${r.group} | ${r.title} | ${r.source} | ${r.text} |`));
  });

  test('the rules screen and the pause menu page show them all', () => {
    const screen = new RulesScreen({} as Host).el as unknown as FakeEl;
    expect(screen.find('nvm-rule__title')).toEqual(rows.map((r) => r.title));
    expect(screen.find('nvm-rule__source')).toEqual(rows.map((r) => r.source));
    expect(screen.find('nvm-rule__text')).toEqual(rows.map((r) => r.text));
    const page = rulesPage().sections.flatMap((s) => s.rows.map((r) => [s.title, r.label, r.text]));
    expect(page).toEqual(rows.map((r) => [r.group, `${r.title}（${r.source}）`, r.text]));
  });
});
