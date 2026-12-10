export type ResultSortKey = 'caseName' | 'serviceDate' | 'caregiver';
export type ResultSortDirection = 'asc' | 'desc';
export type ResultSortState = { key: ResultSortKey; direction: ResultSortDirection } | null;

type SortableResult = { shift: { caseName?: string; serviceDate?: string; caregiver?: string } };

const collator = new Intl.Collator('zh-TW', { numeric: true, sensitivity: 'base' });

export function cycleResultSort(state: ResultSortState, key: ResultSortKey): ResultSortState {
  if (!state || state.key !== key) return { key, direction: 'desc' };
  if (state.direction === 'desc') return { key, direction: 'asc' };
  return null;
}

export function sortResults<T extends SortableResult>(results: T[], state: ResultSortState): T[] {
  if (!state) return results;
  return results
    .map((result, index) => ({ result, index }))
    .sort((a, b) => {
      const left = (a.result.shift[state.key] ?? '').trim();
      const right = (b.result.shift[state.key] ?? '').trim();
      if (state.key === 'serviceDate') {
        const leftTime = parseDate(left);
        const rightTime = parseDate(right);
        if (leftTime === null && rightTime === null) return a.index - b.index;
        if (leftTime === null) return 1;
        if (rightTime === null) return -1;
        return (state.direction === 'desc' ? rightTime - leftTime : leftTime - rightTime) || a.index - b.index;
      }
      if (!left && !right) return a.index - b.index;
      if (!left) return 1;
      if (!right) return -1;
      const comparison = collator.compare(left, right);
      return (state.direction === 'desc' ? -comparison : comparison) || a.index - b.index;
    })
    .map(({ result }) => result);
}

function parseDate(value: string): number | null {
  const normalized = value.trim().replace(/[年月日]/g, '/');
  const match = normalized.match(/^(\d{3})(\d{2})(\d{2})$/) ?? normalized.match(/^(\d{3}|\d{4})[\/-](\d{1,2})[\/-](\d{1,2})$/);
  if (!match) return null;
  const year = match[1].length === 3 ? Number(match[1]) + 1911 : Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day ? date.getTime() : null;
}
