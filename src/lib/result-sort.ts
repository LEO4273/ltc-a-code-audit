export type ResultSortKey = 'caseName' | 'caregiver';
export type ResultSortDirection = 'asc' | 'desc';
export type ResultSortState = { key: ResultSortKey; direction: ResultSortDirection } | null;

type SortableResult = { shift: { caseName?: string; caregiver?: string } };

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
      if (!left && !right) return a.index - b.index;
      if (!left) return 1;
      if (!right) return -1;
      const comparison = collator.compare(left, right);
      return (state.direction === 'desc' ? -comparison : comparison) || a.index - b.index;
    })
    .map(({ result }) => result);
}
