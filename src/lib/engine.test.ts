import { describe, expect, it } from 'vitest';
import { classifyRows, runAudit } from './engine';

const source = (kind: 'support' | 'roster', values: Record<string, unknown>) => ({ kind, fileName: kind, sheetName: kind, headers: [], warnings: [], rows: [{ fileName: kind, rowNumber: 2, values }] });

describe('A code audit engine', () => {
  it('classifies by headers', () => {
    expect(classifyRows('x.xlsx', 'sheet', [{ '服務日期': '1151019', '服務項目代碼': 'BA02', '身分證字號': 'A' }])).toBe('support');
    expect(classifyRows('x.xlsx', 'A碼項目清冊', [{ '服務代碼': 'AA09', '身分證號': 'A' }])).toBe('acode');
  });

  it('does not match name only', () => {
    const result = runAudit([
      source('support', { '身分證字號': 'A123', '個案姓名': '同名', '服務日期': '1151019', '服務項目代碼': 'BA02', '服務類別': '1', '數量': '1' }),
      source('roster', { '身分證號': 'B999', '個案姓名': '同名', '服務日期': '1151019', '服務項目類別': '居家服務', '次數': '1' }),
    ]);
    expect(result[0].status).toBe('支審有補助，但政府清冊未見紀錄');
  });

  it('matches roster by person and date because the roster has no service-code column', () => {
    const result = runAudit([
      source('support', { '身分證字號': 'A123', '個案姓名': '測試', '服務日期': '1151019', '服務項目代碼': 'BA02', '服務類別': '1', '數量': '1' }),
      source('roster', { '身分證號': 'A123', '個案姓名': '測試', '服務日期': '1151019', '服務項目類別': '居家服務', '次數': '1' }),
    ]);
    expect(result[0].status).toBe('有補助服務，但當日未見 A 碼紀錄');
    expect(result[0].rosterCount).toBe(1);
  });

  it('normalizes Excel serial dates from XLSX sources', () => {
    const result = runAudit([
      source('support', { '身分證字號': 'A123', '個案姓名': '測試', '服務日期': '1151019', '服務項目代碼': 'BA02', '服務類別': '1', '數量': '1' }),
      source('roster', { '身分證號': 'A123', '個案姓名': '測試', '服務日期': 46314, '服務項目類別': '居家服務', '次數': '1' }),
    ]);
    expect(result[0].status).toBe('有補助服務，但當日未見 A 碼紀錄');
  });

  it('splits comma-separated roster service dates', () => {
    const result = runAudit([
      source('support', { '身分證字號': 'A123', '個案姓名': '測試', '服務日期': '1151019', '服務項目代碼': 'BA02', '服務類別': '1', '數量': '1' }),
      source('roster', { '身分證號': 'A123', '個案姓名': '測試', '服務日期': '115/10/01,115/10/19', '服務項目類別': '居家服務', '次數': '2' }),
    ]);
    expect(result[0].status).toBe('有補助服務，但當日未見 A 碼紀錄');
  });
});
