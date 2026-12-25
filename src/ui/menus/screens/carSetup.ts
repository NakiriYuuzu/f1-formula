/**
 * Car setup screen: every SETUP_RANGES slider with its description, start compound, reset to defaults.
 * Edits the given PlayerChoice in place and remembers every change at once, per layout and driver (meta/save.ts): a
 * layout nothing was changed on goes on with the last used setup, and the screen says whose that is.
 */
import type { CarSetup, SessionKind, WeatherKind } from '../../../core/types';
import { COMPOUND_INFO, COMPOUNDS, DEFAULT_SETUP, SETUP_RANGES } from '../../../core/defaults';
import { findLayout } from '../../../meta/options';
import { suitsGrid, type CarOwner, type StartTyre, type TyreSlot } from '../../../meta/prefs';
import { carOwner, loadOnlineSetup, loadSetup, loadStartTyre, saveOnlineSetup, saveSetup, saveStartTyre, setupCarriedFrom } from '../../../meta/save';
import { autoCompound, type PlayerChoice } from '../../../meta/sessionBuilder';
import { h, setText } from '../dom';
import { Screen, type Host } from '../screen';
import { button, cycler, heading, panel, slider, type Control } from '../widgets';

function formatSetup(key: keyof CarSetup, v: number): string {
  if (key === 'brakeBias' || key === 'diffOnThrottle') return `${v}%`;
  return String(v);
}

/** Where the numbers come from on a layout without a setup of its own (null: its own, or nothing set up anywhere yet). */
export function carriedLine(layoutId: string, owner: CarOwner): string | null {
  const from = setupCarriedFrom(layoutId, owner);
  if (!from) return null;
  const whose = from.owner !== owner ? (owner === 'p2' ? ' P1 在' : '單機模式在') : from.last ? '上次在' : '';
  const where = from.layoutId === layoutId ? '這條賽道' : `「${findLayout(from.layoutId)?.displayName ?? from.layoutId}」`;
  return `這條賽道還沒調過，先沿用${whose}${where}的設定。`;
}

export interface CarSetupOptions {
  /** an online room's setup (saved in the online book only) */
  online?: boolean;
  /** after each save (an online guest sends its car to the host) */
  onSave?: () => void;
  /** offer the start compound, remembered for these sessions (absent: an online guest's is not sent to the host, a sprint qualifying prescribes its own) */
  startTyre?: TyreSlot;
}

export class CarSetupScreen extends Screen {
  readonly title: string;
  private readonly sliders = new Map<keyof CarSetup, Control<number>>();
  private readonly online: boolean;
  private readonly onSave: (() => void) | undefined;
  /** where the numbers come from, while they are carried over */
  private readonly carriedEl: HTMLElement | null;

  constructor(
    host: Host,
    private readonly player: PlayerChoice,
    private readonly layoutId: string,
    kind: SessionKind,
    weather: WeatherKind,
    who: string,
    opts: CarSetupOptions = {},
  ) {
    super(host, { layout: 'panel', className: 'nvm-setup' });
    this.online = opts.online === true;
    this.onSave = opts.onSave;
    const owner = carOwner(player.playerIndex, this.online);
    // read again, as the line about them is: another tab may have used another setup since the screen before
    player.setup = this.online ? loadOnlineSetup(layoutId) : loadSetup(layoutId, player.playerIndex);
    const carried = carriedLine(layoutId, owner);
    this.carriedEl = carried === null ? null : h('p', { class: 'nvm-note', text: carried });
    this.title = `賽車設定${who ? `・${who}` : ''}`;
    const rows = SETUP_RANGES.map((range) => {
      const control = slider({
        label: range.label,
        min: range.min,
        max: range.max,
        step: range.step,
        value: player.setup[range.key],
        format: (v) => formatSetup(range.key, v),
        description: range.description,
        onChange: (v) => {
          this.player.setup = { ...this.player.setup, [range.key]: v };
          this.save();
        },
      });
      this.sliders.set(range.key, control);
      return control.el;
    });
    const auto = autoCompound(weather, kind);
    const slot = opts.startTyre;
    // a gamble is for this session only: what was remembered stays, also when the cycler passed other tyres on the way to it
    const remembered = slot ? loadStartTyre(layoutId, slot, owner) : null;
    const compound = cycler<StartTyre>({
      label: '起步輪胎',
      options: [
        { value: 'auto', label: `自動（${COMPOUND_INFO[auto].label}）`, swatch: COMPOUND_INFO[auto].color },
        ...COMPOUNDS.map((c) => ({ value: c, label: `${COMPOUND_INFO[c].label}（${COMPOUND_INFO[c].letter}）`, swatch: COMPOUND_INFO[c].color })),
      ],
      value: player.startCompound ?? 'auto',
      onChange: (v) => {
        this.player.startCompound = v === 'auto' ? null : v;
        if (slot) saveStartTyre(layoutId, slot, owner, suitsGrid(slot, v) ? this.player.startCompound : remembered);
      },
      description: '軟胎最快但磨耗快；硬胎耐用；雨天請使用半雨胎或全雨胎',
    });
    this.el.append(
      h(
        'div',
        { class: 'nvm-wide' },
        heading(this.title, '調校'),
        h(
          'div',
          { class: 'nvm-stack nvm-narrow' },
          this.carriedEl,
          panel('空力與機械', rows),
          ...(slot ? [panel('輪胎', compound.el)] : []),
          h('p', {
            class: 'nvm-note',
            text: this.online
              ? '線上多人的設定依賽道另外保存，只用在線上，不會改到單機模式。還沒在線上調過的賽道先沿用單機在同一條賽道的設定，沒有的話沿用上次線上用的。'
              : '改過的設定會記在這條賽道，下次自動套用。還沒調過的賽道沿用上次的設定。',
          }),
          h(
            'div',
            { class: 'nvm-actions nvm-actions--bar' },
            button({ label: '重設為預設值', variant: 'ghost', onClick: () => this.resetDefaults() }),
            button({ label: '完成', variant: 'primary', back: true, onClick: () => this.host.pop() }),
          ),
        ),
      ),
    );
  }

  /** The layout has a setup of its own from now on. */
  private save(): void {
    if (this.online) saveOnlineSetup(this.layoutId, this.player.setup);
    else saveSetup(this.layoutId, this.player.setup, this.player.playerIndex);
    if (this.carriedEl) setText(this.carriedEl, '已改成這條賽道自己的設定。');
    this.onSave?.();
  }

  private resetDefaults(): void {
    this.player.setup = { ...DEFAULT_SETUP };
    for (const [key, control] of this.sliders) control.set(DEFAULT_SETUP[key]);
    this.save();
    this.host.toast('已還原預設設定');
  }
}
