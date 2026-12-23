/** The tables of the bench: one row a number of merit, one column a speed, a device or a case. */
export interface Row {
  id: string;
  title: string;
  unit: string;
  digits: number;
  columns: string[];
  values: (number | string | null)[];
  /** which way is better for the player */
  good?: 'low' | 'high';
}
export interface Report {
  root: string;
  commit: string;
  quick: boolean;
  seconds: number;
  rows: Row[];
}

const show = (v: number | string | null, digits: number): string => (v === null ? '-' : typeof v === 'string' ? v : v.toFixed(digits));

export function print(report: Report): string {
  const out = [`${report.commit}  ${report.root}  (${report.quick ? 'quick' : 'full'}, ${report.seconds.toFixed(0)} s)`];
  let heads = '';
  const wide = Math.max(...report.rows.map((r) => r.title.length + r.unit.length + 3));
  for (const r of report.rows) {
    const cells = r.columns.map((c, i) => Math.max(c.length, show(r.values[i], r.digits).length, 6));
    const head = r.columns.map((c, i) => c.padStart(cells[i])).join(' ');
    if (r.columns.join() !== heads) out.push('', ' '.repeat(wide) + head);
    heads = r.columns.join();
    out.push(`${r.title}${r.unit ? ` (${r.unit})` : ''}`.padEnd(wide) + r.values.map((v, i) => show(v, r.digits).padStart(cells[i])).join(' '));
  }
  return out.join('\n');
}

/** The same rows of several trees under each other. */
export function compare(reports: readonly Report[]): string {
  const out: string[] = [];
  const names = reports.map((r) => r.commit), pad = Math.max(...names.map((n) => n.length)) + 2;
  let heads = '';
  for (const first of reports[0].rows) {
    const rows = reports.map((r) => r.rows.find((x) => x.id === first.id));
    const { columns, digits } = first;
    const cell = (row: Row | undefined, c: string) => { const i = row?.columns.indexOf(c) ?? -1; return i < 0 ? '' : show(row!.values[i], digits); };
    const cells = columns.map((c) => Math.max(6, c.length, ...rows.map((r) => cell(r, c).length)));
    if (columns.join() !== heads) out.push('', ' '.repeat(pad + 2) + columns.map((c, i) => c.padStart(cells[i])).join(' '));
    heads = columns.join();
    out.push(`${first.title}${first.unit ? ` (${first.unit})` : ''}${first.good ? `, ${first.good} is good` : ''}`);
    rows.forEach((row, j) => out.push('  ' + names[j].padEnd(pad) + columns.map((c, i) => cell(row, c).padStart(cells[i])).join(' ')));
  }
  return out.join('\n');
}
