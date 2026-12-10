import { describe, expect, it } from 'vitest';
import { cycleResultSort, sortResults, type ResultSortState } from './result-sort';

const rows = (values: Array<[string, string]>) => values.map(([caseName, caregiver], index) => ({ shift: { caseName, caregiver }, id: index }));

describe('服務班次表格姓名排序', () => {
  it('cycles none -> descending -> ascending -> none', () => {
    let state: ResultSortState = null;
    state = cycleResultSort(state, 'caseName');
    expect(state).toEqual({ key: 'caseName', direction: 'desc' });
    state = cycleResultSort(state, 'caseName');
    expect(state).toEqual({ key: 'caseName', direction: 'asc' });
    expect(cycleResultSort(state, 'caseName')).toBeNull();
  });

  it('sorts Chinese names and keeps missing names last', () => {
    const input = rows([['陳乙', '乙'], ['', '甲'], ['陳甲', '丙'], ['陳甲', '丁']]);
    const collator = new Intl.Collator('zh-TW', { numeric: true, sensitivity: 'base' });
    const expected = input.filter(x => x.shift.caseName).map(x => x.shift.caseName).sort(collator.compare);
    expect(sortResults(input, { key: 'caseName', direction: 'asc' }).map(x => x.shift.caseName)).toEqual([...expected, '']);
    expect(sortResults(input, { key: 'caseName', direction: 'desc' }).map(x => x.shift.caseName)).toEqual([...expected].reverse().concat(''));
  });

  it('uses caregiver names, is stable, and keeps the two keys independent', () => {
    const input = rows([['甲', '林乙'], ['乙', '林甲'], ['丙', '林甲']]);
    const sorted = sortResults(input, { key: 'caregiver', direction: 'asc' });
    expect(sorted.map(x => x.shift.caregiver)).toEqual(['林乙', '林甲', '林甲']);
    expect(sorted.slice(1).map(x => x.id)).toEqual([1, 2]);
    expect(cycleResultSort({ key: 'caseName', direction: 'desc' }, 'caregiver')).toEqual({ key: 'caregiver', direction: 'desc' });
  });

  it('sorts normalized Gregorian and ROC service dates with invalid values last', () => {
    const input = rows([['甲', '林甲'], ['乙', '林乙'], ['丙', '林丙'], ['丁', '林丁']]).map((row, index) => ({
      ...row,
      shift: { ...row.shift, serviceDate: ['2026-10-02', '1151001', '無法辨識', '2026-10-02'][index] },
      id: index,
    }));
    const desc = sortResults(input, { key: 'serviceDate', direction: 'desc' });
    expect(desc.map(x => x.shift.serviceDate)).toEqual(['2026-10-02', '2026-10-02', '1151001', '無法辨識']);
    expect(desc.slice(0, 2).map(x => x.id)).toEqual([0, 3]);
    const asc = sortResults(input, { key: 'serviceDate', direction: 'asc' });
    expect(asc.map(x => x.shift.serviceDate)).toEqual(['1151001', '2026-10-02', '2026-10-02', '無法辨識']);
  });

  it('cycles service date mutually with the existing name keys', () => {
    expect(cycleResultSort({ key: 'caregiver', direction: 'desc' }, 'serviceDate')).toEqual({ key: 'serviceDate', direction: 'desc' });
    expect(cycleResultSort({ key: 'serviceDate', direction: 'asc' }, 'caseName')).toEqual({ key: 'caseName', direction: 'desc' });
  });
});
