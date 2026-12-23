/** The rulebook as a page: every rule of src/data/rulebook.ts with its source. The pause menu shows the same list (hud/controls.ts). */
import { RULE_GROUPS, SOURCE_LABEL, rulesOf } from '../../../data/rulebook';
import { h } from '../dom';
import { Screen, type Host } from '../screen';
import { button, heading, panel, scrollRegion } from '../widgets';

export class RulesScreen extends Screen {
  readonly title = '比賽規則';
  private readonly list: HTMLElement;

  constructor(host: Host) {
    super(host, { layout: 'panel', className: 'nvm-rules' });
    this.list = scrollRegion(
      h(
        'div',
        { class: 'nvm-rules__groups' },
        RULE_GROUPS.map((group) =>
          panel(
            group.title,
            rulesOf(group.id).map((rule) =>
              h(
                'div',
                { class: 'nvm-rule' },
                h('b', { class: 'nvm-rule__title', text: rule.title }),
                h('span', { class: 'nvm-rule__source', attrs: { 'data-source': rule.source }, text: SOURCE_LABEL[rule.source] }),
                h('p', { class: 'nvm-rule__text', text: rule.text }),
              ),
            ),
          ),
        ),
      ),
    );
    this.el.append(
      h(
        'div',
        { class: 'nvm-wide' },
        heading('比賽規則', '規則與出處'),
        h('p', { class: 'nvm-note', text: '「電影」是電影《F1》裡出現的規則，「2023 規則」是 2023 年的國際汽車聯合會運動規則，「本作」是遊戲自己的決定或簡化。' }),
        this.list,
        h('div', { class: 'nvm-actions nvm-actions--bar' }, button({ label: '返回', back: true, onClick: () => this.host.pop() })),
      ),
    );
  }

  override initialFocus(): HTMLElement {
    return this.list;
  }
}
