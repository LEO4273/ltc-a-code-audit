import { readFirstSheet, sheetToObjects, cellToString } from 'xls-reader';
import { readXlsx, writeXlsx } from './xlsx-lite';

export type SourceKind = 'support' | 'roster' | 'acode' | 'unknown';
export type Row = Record<string, unknown>;
export type SourceRow = { fileName: string; rowNumber: number; values: Row };
export type ParsedSource = { kind: SourceKind; fileName: string; sheetName: string; headers: string[]; rows: SourceRow[]; warnings: string[] };
export type AuditStatus = '疑似未核給 A 碼' | '有補助服務，但當日未見 A 碼紀錄' | '支審有補助，但政府清冊未見紀錄' | '已有 A 碼紀錄' | '資料待確認';
export type AuditResult = { id: string; status: AuditStatus; caseId: string; caseName: string; serviceDate: string; serviceCode: string; caregiver: string; supportCount: number; rosterCount: number; aCodeCount: number; note: string; trace: { support?: SourceRow; roster?: SourceRow; acode?: SourceRow } };

const clean = (v: unknown) => String(v ?? '').replace(/[\s\u3000]+/g, '').trim();
const hk = (v: unknown) => clean(v).replace(/[()（）:：.、/\\]/g, '');
const first = (row: Row, patterns: string[]) => Object.entries(row).find(([k]) => patterns.some(p => hk(k).includes(p)))?.[1];
const rowValue = (row: Row, patterns: string[]) => clean(first(row, patterns));
const dateFrom = (value: unknown) => { const s = clean(value).replace(/[年月日]/g, '/'); const serial = Number(s); if (/^\d{4,5}$/.test(s) && serial >= 20000 && serial <= 60000) { const date = new Date(Date.UTC(1899, 11, 30) + serial * 86400000); return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(date.getUTCDate()).padStart(2, '0')}`; } const m = s.match(/^(\d{3}|\d{4})[\/-]?(\d{1,2})[\/-]?(\d{1,2})$/); if (!m) return ''; const y = m[1].length === 3 ? Number(m[1]) + 1911 : Number(m[1]); return `${y}-${String(Number(m[2])).padStart(2, '0')}-${String(Number(m[3])).padStart(2, '0')}`; };
const idOf = (r: Row) => rowValue(r, ['身分證號','身分證字號','個案編號','個案ID','個案識別']);
const nameOf = (r: Row) => rowValue(r, ['個案姓名','姓名']);
const codeOf = (r: Row) => rowValue(r, ['服務項目代碼','服務項目','服務代碼','A碼','A碼項目']);
const rawDateOf = (r: Row) => first(r, ['服務日期','服務日期請輸入7碼','服務提供日期']);
const dateValuesOf = (r: Row) => clean(rawDateOf(r)).split(/[,，;；\n]+/).map(dateFrom).filter(Boolean).filter((value, index, values) => values.indexOf(value) === index);
const dateOf = (r: Row) => dateValuesOf(r)[0] ?? '';
const qtyOf = (r: Row) => Number(rowValue(r, ['數量','次數'])) || 0;
const keyOf = (r: Row) => `${idOf(r)}|${dateOf(r)}|${codeOf(r)}`;
const personDateKeyOf = (r: Row) => `${idOf(r)}|${dateOf(r)}`;
const isSelfPay = (r: Row) => /自費|2/.test(rowValue(r, ['服務類別','補助自費','費用類別']));

export function classifyRows(_fileName: string, sheetName: string, rows: Row[]): SourceKind {
  const text = `${sheetName}|${rows.slice(0, 6).flatMap(r => Object.keys(r)).join('|')}|${rows.slice(0, 2).flatMap(r => Object.values(r)).join('|')}`;
  if (/A碼項目清冊/.test(sheetName) || /A碼項目清冊/.test(text)) return 'acode';
  if (/照顧組合服務費用項目清冊/.test(sheetName) || /照顧組合服務費用項目清冊/.test(text)) return 'roster';
  if (/支審|服務日期請輸入7碼|服務日期|服務項目代碼|督導姓名/.test(text)) return 'support';
  return 'unknown';
}

export async function parseWorkbook(file: File): Promise<ParsedSource> {
  const buffer = await file.arrayBuffer(); let sheetName: string; let matrix: unknown[][];
  if (file.name.toLowerCase().endsWith('.xls')) { const sheet = readFirstSheet(buffer); if (!sheet) throw new Error('找不到 XLS 工作表'); sheetName = sheet.name; matrix = sheet.rows.map(r => r.map(cell => cellToString(cell))); }
  else { const result = readXlsx(buffer); sheetName = result.sheetName; matrix = result.matrix; }
  const headerIndex = matrix.slice(0, 20).map((r, i) => ({ i, score: r.filter(v => /個案姓名|身分證|服務日期|服務項目|服務代碼|A碼|次數|數量|服務人員/.test(String(v))).length })).filter(x => x.score >= 2).sort((a, b) => b.score - a.score || a.i - b.i)[0]?.i ?? -1;
  if (headerIndex < 0) return { kind: 'unknown', fileName: file.name, sheetName, headers: [], rows: [], warnings: ['找不到可辨識的欄位標題'] };
  const headers = (matrix[headerIndex] as unknown[]).map(v => String(v || '').trim()); const rawRows = matrix.slice(headerIndex + 1).filter(r => (r as unknown[]).some(v => clean(v)));
  const rows = rawRows.map((r, i) => Object.fromEntries(headers.map((h, j) => [h || `欄位${j + 1}`, (r as unknown[])[j] ?? ''])));
  const kind = classifyRows(file.name, sheetName, rows); const warnings = rows.some(r => !idOf(r)) ? ['部分資料缺少身分證字號，禁止僅以姓名合併。'] : [];
  return { kind, fileName: file.name, sheetName, headers, rows: rows.map((values, i) => ({ fileName: file.name, rowNumber: headerIndex + i + 2, values })), warnings };
}

export function runAudit(sources: ParsedSource[]): AuditResult[] {
  const supports = sources.filter(s => s.kind === 'support').flatMap(s => s.rows).filter(r => !isSelfPay(r.values));
  const rosters = sources.filter(s => s.kind === 'roster').flatMap(s => s.rows); const acodes = sources.filter(s => s.kind === 'acode').flatMap(s => s.rows).filter(r => codeOf(r.values));
  const supportMap = new Map<string, SourceRow>(); for (const r of supports) if (idOf(r.values) && dateOf(r.values) && codeOf(r.values)) supportMap.set(keyOf(r.values), r);
  const rosterMap = new Map<string, SourceRow[]>(); for (const r of rosters) if (idOf(r.values)) for (const date of dateValuesOf(r.values)) { const rosterKey = `${idOf(r.values)}|${date}`; rosterMap.set(rosterKey, [...(rosterMap.get(rosterKey) ?? []), r]); }
  const acodeMap = new Map<string, SourceRow>(); for (const r of acodes) if (idOf(r.values) && dateOf(r.values) && codeOf(r.values)) acodeMap.set(keyOf(r.values), r);
  const out = new Map<string, AuditResult>();
  for (const [key, support] of supportMap) {
    const [caseId, date, code] = key.split('|'); const rosterRows = rosterMap.get(`${caseId}|${date}`) ?? []; const roster = rosterRows[0]; const acode = acodeMap.get(key); let status: AuditStatus; let note: string;
    if (!caseId || !date || !code) { status = '資料待確認'; note = '身分證、日期或服務代碼無法唯一辨識。'; } else if (!roster) { status = '支審有補助，但政府清冊未見紀錄'; note = '支審補助服務未在政府清冊找到相同身分、日期與服務代碼。'; } else if (!acode) { status = '有補助服務，但當日未見 A 碼紀錄'; note = '清冊有相同服務，但 A 碼資料未找到對應紀錄；僅供人工確認。'; } else { status = '已有 A 碼紀錄'; note = '已找到支審、政府清冊與 A 碼對應資料。'; }
    out.set(key, { id:key, status, caseId, caseName:nameOf(support.values), serviceDate:date, serviceCode:code, caregiver:rowValue(support.values,['服務人員','居服員']), supportCount:qtyOf(support.values), rosterCount:rosterRows.reduce((sum, row) => sum + qtyOf(row.values), 0), aCodeCount:acode ? qtyOf(acode.values) : 0, note, trace:{support, roster, acode} });
  }
  for (const [key, acode] of acodeMap) if (!out.has(key)) { const rosterRows = rosterMap.get(personDateKeyOf(acode.values)) ?? []; out.set(key, { id:key, status:'資料待確認', caseId:idOf(acode.values), caseName:nameOf(acode.values), serviceDate:dateOf(acode.values), serviceCode:codeOf(acode.values), caregiver:rowValue(acode.values,['服務人員','居服員']), supportCount:0, rosterCount:rosterRows.reduce((sum, row) => sum + qtyOf(row.values), 0), aCodeCount:qtyOf(acode.values), note:'A 碼來源缺少可對應的支審補助服務，需人工確認服務範圍。', trace:{roster:rosterRows[0], acode} }); }
  return [...out.values()].sort((a,b)=>a.serviceDate.localeCompare(b.serviceDate)||a.caseName.localeCompare(b.caseName));
}

export function exportAudit(results: AuditResult[]) { const rows=(rs:AuditResult[])=>rs.map(r=>['狀態',r.status,'個案ID',r.caseId,'個案姓名',r.caseName,'服務日期',r.serviceDate,'服務項目',r.serviceCode,'居服員',r.caregiver,'支審筆數',r.supportCount,'清冊筆數',r.rosterCount,'A碼筆數',r.aCodeCount,'備註',r.note]); const make=(rs:AuditResult[])=>[['欄位','值'],...rs.flatMap(r=>rows([r]))]; const trace=(rs:AuditResult[])=>[['個案ID','個案姓名','支審來源列','清冊來源列','A碼來源列'],...rs.map(r=>[r.caseId,r.caseName,r.trace.support?.rowNumber||'',r.trace.roster?.rowNumber||'',r.trace.acode?.rowNumber||''])]; const blob=new Blob([writeXlsx([{name:'查核總覽',rows:make(results)},{name:'疑似未核給A碼',rows:make(results.filter(r=>r.status==='有補助服務，但當日未見 A 碼紀錄'))},{name:'支審清冊差異',rows:make(results.filter(r=>r.status==='支審有補助，但政府清冊未見紀錄'))},{name:'資料待確認',rows:make(results.filter(r=>r.status==='資料待確認'))},{name:'來源追溯',rows:trace(results)}])],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'}); const url=URL.createObjectURL(blob); const a=document.createElement('a'); a.href=url; a.download='長照A碼疑似漏給交叉查核結果.xlsx'; a.click(); URL.revokeObjectURL(url); }
