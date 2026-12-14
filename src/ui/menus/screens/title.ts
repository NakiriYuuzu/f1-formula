/**
 * Title screen: game logo over the showroom car, "press any key" to enter the main menu.
 */
import { GAME_TITLE_ZH } from '../../../core/defaults';
import { isSupernova2025 } from '../../../data/championship2025';
import { needsOnboarding } from '../../../meta/prefs';
import { loadProfile } from '../../../meta/save';
import { h } from '../dom';
import { Screen, type Host, type StageRequest } from '../screen';
import { MainMenuScreen } from './mainMenu';
import { ExperienceScreen } from './onboarding';

// Esc / pad B is back, and the title has nowhere to go back to: it does nothing here
const IGNORED = new Set(['Shift', 'Control', 'Alt', 'Meta', 'CapsLock', 'Tab', 'Escape', 'F5', 'F11', 'F12']);

export class TitleScreen extends Screen {
  readonly title = '';
  private done = false;

  constructor(host: Host) {
    super(host, { layout: 'showroom', className: 'nvm-title' });
    const press = h(
      'button',
      { class: 'nvm-title__press', attrs: { type: 'button', 'data-sound': 'confirm' }, on: { click: () => this.advance() } },
      h('span', { attrs: { 'data-show-for': 'keyboard gamepad' }, text: '按任意鍵開始' }),
      h('span', { attrs: { 'data-show-for': 'touch' }, text: '點一下開始' }),
    );
    this.el.append(
      h(
        'div',
        { class: 'nvm-title__block' },
        h('h1', { class: 'nvm-title__logo' }, h('span', { text: isSupernova2025() ? 'SUPER' : 'FORMULA' }), h('span', { class: 'nvm-title__nova', text: 'NOVA' }), h('span', { class: 'nvm-title__year', text: '25' })),
        h('div', { class: 'nvm-title__zh', text: isSupernova2025() ? '2025 賽季・24 站大獎賽' : GAME_TITLE_ZH }),
        press,
      ),
      h('p', { class: 'nvm-title__note', text: '原創同人作品・與任何真實賽事、車隊或發行商無關' }),
    );
    this.el.addEventListener('pointerdown', (e) => {
      if (e.button === 0 && e.target === this.el) this.advance();
    });
  }

  override stage(): StageRequest {
    return { kind: 'car', car: this.host.featuredCar() };
  }

  override hints(): string[] {
    return ['任意鍵 開始', 'F 全螢幕'];
  }

  override onKey(e: KeyboardEvent): boolean {
    if (IGNORED.has(e.key) || e.repeat) return false;
    if (e.code === 'KeyF') return false;
    this.host.sound('confirm');
    this.advance();
    return true;
  }

  override onBack(): boolean {
    return true;
  }

  private advance(): void {
    if (this.done) return;
    this.done = true;
    this.host.replace(needsOnboarding(loadProfile()) ? new ExperienceScreen(this.host, true) : new MainMenuScreen(this.host));
  }
}
