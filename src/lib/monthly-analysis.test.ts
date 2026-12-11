import { describe, expect, it } from 'vitest';
import { runAuditBundle, type ParsedSource, type SourceKind } from './engine';
import { officialHolidayDatesForMonth, runMonthlyAcodeGapAnalysis, validateMonthlySources } from './monthly-analysis';

const source = (kind: SourceKind, rows: Record<string, unknown>[], fileName: string = kind): ParsedSource => ({ kind, fileName, sheetName: 'sheet', headers: Object.keys(rows[0] ?? {}), warnings: [], rows: rows.map((values, i) => ({ fileName, rowNumber: i + 2, values })) });
const baseSupport = (date: string, start = '09:00', end = '10:00', caregiver = '照服員甲') => ({ '身分證字號': 'A123', '個案姓名': '測試個案', '服務日期': date, '服務人員': caregiver, '服務人員編號': 'C1', '服務開始': start, '服務結束': end, '服務項目代碼': 'BA02', '數量': 1, '服務類別': '補助' });
const monthlyBundle = (supportDates: { date: string; start?: string; end?: string; caregiver?: string }[], acodeDates: { date: string; code: string; caregiver?: string }[]) => runAuditBundle([source('support', supportDates.map(row => baseSupport(row.date, row.start, row.end, row.caregiver))), source('roster', supportDates.map(row => ({ '身分證號': 'A123', '服務日期': row.date, '次數': 1 }))), source('acode', acodeDates.map(row => ({ '身分證號': 'A123', '服務日期': row.date, 'A碼項目': row.code, '服務人員': row.caregiver ?? '照服員甲', '數量': 1 }))) ]);
const monthlyBundleWithItems = (items: string, dates: string[], acodeDates: { date: string; code: string }[], start = '09:00', end = '10:00') => runAuditBundle([source('support', dates.map(date => ({ ...baseSupport(date, start, end), '服務項目代碼': items }))), source('roster', dates.map(服務日期 => ({ '身分證號': 'A123', 服務日期, '次數': 1 }))), source('acode', acodeDates.map(row => ({ '身分證號': 'A123', '服務日期': row.date, 'A碼項目': row.code, '服務人員': '照服員甲', '數量': 1 }))) ]);

describe('V0.3 當月 A 碼核給差異分析', () => {
  it('finds a middle AA06 gap from comparable dates before and after', () => {
    const bundle = monthlyBundle(['1151001', '1151008', '1151015', '1151022'].map(date => ({ date })), [{ date: '1151001', code: 'AA06' }, { date: '1151008', code: 'AA06' }, { date: '1151022', code: 'AA06' }]);
    const analysis = runMonthlyAcodeGapAnalysis(bundle, '2026-10');
    const finding = analysis.findings.find(item => item.serviceDate === '2026-10-15' && item.missingAcode === 'AA06');
    expect(finding?.severity).toBe('優先人工查核');
    expect(finding?.priorDates).toEqual(['2026-10-01', '2026-10-08']);
    expect(finding?.nextDates).toEqual(['2026-10-22']);
  });

  it('counts one anomaly per case-day-code even when two shifts share it', () => {
    const supportRows = [baseSupport('1151015', '09:00', '10:00'), { ...baseSupport('1151015', '13:00', '14:00'), '服務項目代碼': 'BA07' }];
    const bundle = runAuditBundle([source('support', [...supportRows, baseSupport('1151001'), baseSupport('1151008'), baseSupport('1151022')]), source('roster', ['1151001', '1151008', '1151015', '1151022'].map(服務日期 => ({ '身分證號': 'A123', 服務日期, '次數': 1 }))), source('acode', ['1151001', '1151008', '1151022'].map(服務日期 => ({ '身分證號': 'A123', 服務日期, 'A碼項目': 'AA06', '服務人員': '照服員甲', '數量': 1 }))) ]);
    const analysis = runMonthlyAcodeGapAnalysis(bundle, '2026-10');
    const findings = analysis.findings.filter(item => item.serviceDate === '2026-10-15' && item.missingAcode === 'AA06');
    expect(findings).toHaveLength(1);
    expect(findings[0].shiftIds).toHaveLength(2);
  });

  it('does not apply daily-gap logic to monthly AA07 or unknown codes', () => {
    const bundle = monthlyBundle(['1151001', '1151008', '1151015'].map(date => ({ date })), [{ date: '1151001', code: 'AA07' }, { date: '1151008', code: 'ZZ99' }]);
    const analysis = runMonthlyAcodeGapAnalysis(bundle, '2026-10');
    expect(analysis.codes).toEqual(['AA07', 'ZZ99']);
    expect(analysis.findings).toHaveLength(0);
  });

  it('keeps AA11 comparison within the same caregiver', () => {
    const bundle = monthlyBundle([{ date: '1151001', caregiver: '照服員甲' }, { date: '1151008', caregiver: '照服員乙' }, { date: '1151015', caregiver: '照服員甲' }], [{ date: '1151001', code: 'AA11', caregiver: '照服員甲' }, { date: '1151015', code: 'AA11', caregiver: '照服員甲' }]);
    const analysis = runMonthlyAcodeGapAnalysis(bundle, '2026-10');
    expect(analysis.findings.some(item => item.serviceDate === '2026-10-08' && item.missingAcode === 'AA11')).toBe(false);
  });

  it('keeps AA09 as a weekend observation and does not invent a month-wide rule', () => {
    const bundle = monthlyBundle(['1151003', '1151010', '1151017', '1151024'].map(date => ({ date })), [{ date: '1151003', code: 'AA09' }, { date: '1151010', code: 'AA09' }, { date: '1151024', code: 'AA09' }]);
    const analysis = runMonthlyAcodeGapAnalysis(bundle, '2026-10');
    const finding = analysis.findings.find(item => item.serviceDate === '2026-10-17' && item.missingAcode === 'AA09');
    expect(finding?.severity).toBe('優先人工查核');
    expect(finding?.ruleStatus).toBe('週末／公告日期規則需確認');
    expect(finding?.uncertainty).toContain('公告');
  });

  it('does not treat a weekday as an AA09 interruption without an official-day source', () => {
    const bundle = monthlyBundle(['1151001', '1151008', '1151015', '1151022'].map(date => ({ date })), [{ date: '1151001', code: 'AA09' }, { date: '1151008', code: 'AA09' }, { date: '1151022', code: 'AA09' }]);
    const analysis = runMonthlyAcodeGapAnalysis(bundle, '2026-10');
    expect(analysis.findings.some(item => item.missingAcode === 'AA09')).toBe(false);
  });

  it('can use an explicitly configured official holiday date for AA09 comparison', () => {
    const bundle = monthlyBundle(['1151009', '1151016', '1151023'].map(date => ({ date })), [{ date: '1151009', code: 'AA09' }, { date: '1151023', code: 'AA09' }]);
    const analysis = runMonthlyAcodeGapAnalysis(bundle, '2026-10', { officialHolidayDates: ['2026-10-09', '2026-10-16', '2026-10-23'] });
    expect(analysis.findings.find(item => item.serviceDate === '2026-10-16' && item.missingAcode === 'AA09')?.severity).toBe('優先人工查核');
    expect(officialHolidayDatesForMonth('2026-10')).toContain('2026-10-09');
  });

  it('excludes AA08 gaps when the same case-day has AA09 evidence', () => {
    const bundle = monthlyBundle([
      { date: '1151003', start: '20:00', end: '21:00' },
      { date: '1151010', start: '20:00', end: '21:00' },
      { date: '1151017', start: '20:00', end: '21:00' },
      { date: '1151024', start: '20:00', end: '21:00' },
    ], [{ date: '1151003', code: 'AA08' }, { date: '1151010', code: 'AA09' }, { date: '1151024', code: 'AA08' }]);
    const analysis = runMonthlyAcodeGapAnalysis(bundle, '2026-10');
    expect(analysis.findings.some(item => item.serviceDate === '2026-10-10' && item.missingAcode === 'AA08')).toBe(false);
  });

  it('excludes AA09 gaps when the same case-day has AA08 evidence', () => {
    const bundle = monthlyBundle([
      { date: '1151003', start: '20:00', end: '21:00' },
      { date: '1151010', start: '20:00', end: '21:00' },
      { date: '1151017', start: '20:00', end: '21:00' },
      { date: '1151024', start: '20:00', end: '21:00' },
    ], [{ date: '1151003', code: 'AA09' }, { date: '1151010', code: 'AA08' }, { date: '1151024', code: 'AA09' }]);
    const analysis = runMonthlyAcodeGapAnalysis(bundle, '2026-10');
    expect(analysis.findings.some(item => item.serviceDate === '2026-10-10' && item.missingAcode === 'AA09')).toBe(false);
  });

  it('does not compare AA06 on non-qualifying BA13 service days', () => {
    const nonQualifying = runAuditBundle([source('support', ['1151001', '1151008', '1151015'].map(date => ({ ...baseSupport(date), '服務項目代碼': date === '1151015' ? 'BA13' : 'BA07' }))), source('roster', ['1151001', '1151008', '1151015'].map(服務日期 => ({ '身分證號': 'A123', 服務日期, '次數': 1 }))), source('acode', [{ '身分證號': 'A123', '服務日期': '1151001', 'A碼項目': 'AA06', '服務人員': '照服員甲', '數量': 1 }])]);
    const analysis = runMonthlyAcodeGapAnalysis(nonQualifying, '2026-10');
    expect(analysis.findings.some(item => item.serviceDate === '2026-10-15' && item.missingAcode === 'AA06')).toBe(false);
  });

  it('keeps a reasonable AA06 interruption candidate for BA07', () => {
    const bundle = monthlyBundleWithItems('BA07', ['1151001', '1151008', '1151015', '1151022'], [{ date: '1151001', code: 'AA06' }, { date: '1151008', code: 'AA06' }, { date: '1151022', code: 'AA06' }]);
    const analysis = runMonthlyAcodeGapAnalysis(bundle, '2026-10');
    expect(analysis.findings.find(item => item.serviceDate === '2026-10-15' && item.missingAcode === 'AA06')?.severity).toBe('優先人工查核');
  });

  it('requires one consistent month and accepts a valid empty A-code source', () => {
    const support = source('support', [{ '身分證字號': 'A123', '服務日期': '1151001' }], '支審.xls');
    const roster = source('roster', [{ '身分證號': 'A123', '服務日期': '1151001' }], '清冊.xlsx');
    const emptyAcode = source('acode', [{ '身分證號': 'A123', '備註': '無 A 碼加成紀錄' }], 'A碼.xlsx');
    expect(validateMonthlySources([support, roster, emptyAcode]).month).toBe('2026-10');
    const mixed = source('acode', [{ '服務日期': '1151001' }, { '服務日期': '1151101' }], '混合A碼.xlsx');
    expect(validateMonthlySources([support, roster, mixed]).ready).toBe(false);
  });
});
