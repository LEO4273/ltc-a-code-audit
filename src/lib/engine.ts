import { readFirstSheet, cellToString } from 'xls-reader';
import { readXlsx, writeXlsx } from './xlsx-lite';
import type { MonthlyAcodeAnalysis } from './monthly-analysis';

export type SourceKind = 'support' | 'roster' | 'acode' | 'unknown';
export type Row = Record<string, unknown>;
export type SourceRow = { fileName: string; rowNumber: number; values: Row };
export type ParsedSource = { kind: SourceKind; fileName: string; sheetName: string; headers: string[]; rows: SourceRow[]; warnings: string[] };
export type AuditStatus = '當日有 A 碼紀錄' | '當日未見 A 碼紀錄，待人工判斷' | '原始資料明確對應' | '支審班次推定對應' | '多人歸屬待確認' | '人員或日期資料待確認' | 'A 碼人員歸屬待確認' | '政府清冊未見對應服務' | '班次或來源資料待確認';
export type PrimaryCategory = '全部' | '當日有 A 碼' | '當日未見 A 碼' | '清冊／來源異常';
export type ACodePresence = '有' | '無' | '資料待確認';
export type ACodeAttribution = '原始資料明確對應' | '支審班次推定對應' | '多人歸屬待確認' | '人員或日期資料待確認' | '未見當日 A 碼';
export type ServiceItem = { code: string; name: string; quantity: number; source: SourceRow };
export type RosterEvidence = { source: SourceRow; date: string; quantity: number | null; quantityStatus: 'allocated' | 'unallocated' };
export type ACodeEvidence = { source: SourceRow; date: string; code: string; quantity: number | null; rawQuantity: number; recordedPerson: string; recordedPeople: string[]; recordId: string; dateCount: number };
export type ServiceShift = { id: string; caseId: string; caseName: string; serviceDate: string; caregiver: string; caregiverId: string; scheduleStart: string; scheduleEnd: string; actualStart: string; actualEnd: string; sourceRows: SourceRow[]; items: ServiceItem[]; slotConfirmed: boolean };
export type ShiftAuditResult = { shift: ServiceShift; roster: RosterEvidence[]; acodes: ACodeEvidence[]; status: AuditStatus; note: string; acodePresence: ACodePresence; acodeAttribution: ACodeAttribution; recordedPeople: string[]; inferredPeople: string[]; attributionBasis: string; dateAllocationStatus: '可分配' | '日期核給數量待確認' | '無多日數量' };
export type UnmatchedACode = ACodeEvidence & { reason: string };
export type AuditStats = { shiftCount: number; uniqueCaseDayCount: number; supportQuantity: number; classifiedShiftCount: number; acodePresenceCounts: Record<ACodePresence, number>; primaryCounts: Record<Exclude<PrimaryCategory, '全部'>, number>; rosterRecordCount: number; acodeRecordCount: number; acodeUniqueRecordCount: number; sharedAcodeReferenceCount: number; statusCounts: Record<AuditStatus, number>; attributionCounts: Record<ACodeAttribution, number>; selfPayExcludedCount: number; unallocatedRosterCount: number; acodeQuantityTotal: number };
export type AuditBundle = { results: ShiftAuditResult[]; unmatchedAcode: UnmatchedACode[]; stats: AuditStats; sources: ParsedSource[] };

export type SourceValidation = { ready: boolean; message?: string; supportCount: number; rosterCount: number; acodeCount: number; invalidFiles: string[] };

export function validateAuditSources(sources: ParsedSource[]): SourceValidation {
  const supportCount = sources.filter(s => s.kind === 'support').length;
  const rosterCount = sources.filter(s => s.kind === 'roster').length;
  const acodeCount = sources.filter(s => s.kind === 'acode').length;
  const invalidFiles = sources.filter(s => s.kind === 'unknown').map(s => s.fileName);
  if (invalidFiles.length) return { ready: false, supportCount, rosterCount, acodeCount, invalidFiles, message: `有檔案無法辨識或解析：${invalidFiles.join('、')}。請確認工作表與表頭格式後重新上傳。` };
  if (!supportCount) return { ready: false, supportCount, rosterCount, acodeCount, invalidFiles, message: '尚未上傳支審資料，無法建立服務班次。' };
  if (!rosterCount) return { ready: false, supportCount, rosterCount, acodeCount, invalidFiles, message: '尚未上傳政府清冊資料，無法完成三方交叉查核。' };
  if (!acodeCount) return { ready: false, supportCount, rosterCount, acodeCount, invalidFiles, message: '尚未上傳政府 A 碼資料，無法判定是否有 A 碼核給紀錄，請補齊後重新查核。' };
  return { ready: true, supportCount, rosterCount, acodeCount, invalidFiles };
}

export function primaryCategoryOf(result: ShiftAuditResult): PrimaryCategory {
  if (result.status === '班次或來源資料待確認' || result.status === '政府清冊未見對應服務' || !result.roster.length) return '清冊／來源異常';
  return result.acodePresence === '有' ? '當日有 A 碼' : result.acodePresence === '無' ? '當日未見 A 碼' : '清冊／來源異常';
}

const clean = (v: unknown) => String(v ?? '').replace(/[\s\u3000]+/g, '').trim();
const exactRowValue = (row: Row, names: string[]) => { const wanted=new Set(names.map(clean)); const entry=Object.entries(row).find(([key])=>wanted.has(clean(key))); return clean(entry?.[1]); };
const normalizePerson = (value: unknown) => String(value ?? '').normalize('NFKC').replace(/[\s\u3000]+/g,'').trim();
const peopleOf = (value: unknown) => normalizePerson(value).split(/[、,，;；/／|｜＋+及與\n]+/).map(normalizePerson).filter(Boolean);
const hk = (v: unknown) => clean(v).replace(/[()（）:：.、/\\]/g, '');
const first = (row: Row, patterns: string[]) => Object.entries(row).find(([k]) => patterns.some(p => hk(k).includes(p)))?.[1];
const rowValue = (row: Row, patterns: string[]) => clean(first(row, patterns));
const dateFrom = (value: unknown) => { const s = clean(value).replace(/[年月日]/g, '/'); const serial = Number(s); if (/^\d{4,5}$/.test(s) && serial >= 20000 && serial <= 60000) { const d = new Date(Date.UTC(1899, 11, 30) + serial * 86400000); return `${d.getUTCFullYear()}-${String(d.getUTCMonth()+1).padStart(2,'0')}-${String(d.getUTCDate()).padStart(2,'0')}`; } const m = s.match(/^(\d{3}|\d{4})[\/-]?(\d{1,2})[\/-]?(\d{1,2})$/); if (!m) return ''; const y = m[1].length === 3 ? Number(m[1])+1911 : Number(m[1]); return `${y}-${String(Number(m[2])).padStart(2,'0')}-${String(Number(m[3])).padStart(2,'0')}`; };
const rawDateOf = (r: Row) => first(r, ['服務日期請輸入7碼','服務提供日期','服務日期','日期']);
export const dateValuesOf = (r: Row) => clean(rawDateOf(r)).split(/[,，;；、|\n]+/).map(dateFrom).filter(Boolean);
const dateOf = (r: Row) => dateValuesOf(r)[0] ?? '';
const idOf = (r: Row) => rowValue(r, ['身分證號','身分證字號','個案編號','個案ID','個案識別']);
const nameOf = (r: Row) => rowValue(r, ['個案姓名','姓名']);
const codeOf = (r: Row) => rowValue(r, ['服務項目代碼','服務項目','服務代碼','A碼','A碼項目']);
const qtyOf = (r: Row) => { const n = Number(String(first(r, ['數量','次數']) ?? '').replace(/,/g,'')); return Number.isFinite(n) ? n : 0; };
const timeOf = (r: Row, patterns: string[]) => rowValue(r, patterns);
const caregiverOf = (r: Row) => exactRowValue(r, ['服務人員']) || rowValue(r, ['居服員','服務員']);
const caregiverIdOf = (r: Row) => exactRowValue(r, ['服務人員身分證','服務人員編號']) || rowValue(r, ['服務人員身分證','服務人員編號']);
const selfPayOf = (r: Row) => Object.entries(r).some(([k,v]) => /(自費|費用類別)/.test(hk(k)) && (/自費/.test(clean(v)) || clean(v) === '2') || /自費/.test(clean(v)));

export function classifyRows(fileName: string, sheetName: string, rows: Row[]): SourceKind { const text = `${fileName}|${sheetName}|${rows.slice(0,6).flatMap(r=>Object.keys(r)).join('|')}|${rows.slice(0,2).flatMap(r=>Object.values(r)).join('|')}`; if (/A碼|A 碼|A碼項目/.test(fileName)) return 'acode'; if (/支審|照服員工作紀錄|服務日期請輸入7碼/.test(fileName)) return 'support'; if (/清冊/.test(fileName)) return 'roster'; if (/A碼|A 碼|A碼項目/.test(text)) return 'acode'; if (/清冊|補助服務/.test(text) && !/支審/.test(text)) return 'roster'; if (/支審|服務日期請輸入7碼|數量 \(僅整數\)|督導姓名/.test(text)) return 'support'; return 'unknown'; }
export async function parseWorkbook(file: File): Promise<ParsedSource> { const buffer = await file.arrayBuffer(); let sheetName: string; let matrix: unknown[][]; if (file.name.toLowerCase().endsWith('.xls')) { const sheet = readFirstSheet(buffer); if (!sheet) throw new Error('找不到 XLS 工作表'); sheetName = sheet.name; matrix = sheet.rows.map(r=>r.map(cell=>cellToString(cell))); } else { const result = readXlsx(buffer); sheetName=result.sheetName; matrix=result.matrix; } const headerIndex = matrix.slice(0,30).map((r,i)=>({i,score:r.filter(v=>/個案姓名|身分證|服務日期|服務項目|服務代碼|A碼|次數|數量|服務人員/.test(String(v))).length})).filter(x=>x.score>=2).sort((a,b)=>b.score-a.score||a.i-b.i)[0]?.i ?? -1; if (headerIndex<0) return {kind:'unknown',fileName:file.name,sheetName,headers:[],rows:[],warnings:['找不到可辨識的欄位標題']}; const headers=(matrix[headerIndex] as unknown[]).map(v=>String(v??'').trim()); const raw=matrix.slice(headerIndex+1).filter(r=>(r as unknown[]).some(v=>clean(v))); const rows=raw.map((r,i)=>Object.fromEntries(headers.map((h,j)=>[h||`欄位${j+1}`,(r as unknown[])[j]??'']))); const kind=classifyRows(file.name,sheetName,rows); return {kind,fileName:file.name,sheetName,headers,rows:rows.map((values,i)=>({fileName:file.name,rowNumber:headerIndex+i+2,values})),warnings:rows.some(r=>!idOf(r))?['部分資料缺少身分證字號，禁止僅以姓名合併。']:[]}; }
const clockMinutes = (value: string) => { const m=value.match(/^(\d{1,2}):?(\d{2})$/); return m ? Number(m[1])*60+Number(m[2]) : null; };
function intervalKey(r: SourceRow) { const v=r.values; const start=timeOf(v,['排班起始','排班開始','服務開始','開始時間','起始時間']); const end=timeOf(v,['排班結束','排班終止','服務結束','結束時間','終止時間']); const actualStart=timeOf(v,['實際開始','到勤時間']); const actualEnd=timeOf(v,['實際結束','離勤時間']); const startMinute=clockMinutes(start); const endMinute=clockMinutes(end); return {start,end,actualStart,actualEnd,startMinute,endMinute,confirmed:Boolean(startMinute!==null&&endMinute!==null&&endMinute>=startMinute)}; }
function makeShifts(sources: ParsedSource[]) { const all=sources.filter(s=>s.kind==='support').flatMap(s=>s.rows); const rows=all.filter(r=>!selfPayOf(r.values)); const groups=new Map<string,SourceRow[]>(); for(const row of rows){ const v=row.values; const base=[idOf(v),dateOf(v),caregiverIdOf(v)||caregiverOf(v)].join('|'); groups.set(base,[...(groups.get(base)??[]),row]); } const shifts:ServiceShift[]=[]; for(const [base,group] of groups){ const ordered=[...group].sort((a,b)=>(intervalKey(a).startMinute??Number.MAX_SAFE_INTEGER)-(intervalKey(b).startMinute??Number.MAX_SAFE_INTEGER)||a.rowNumber-b.rowNumber); let current: {rows:SourceRow[]; interval:ReturnType<typeof intervalKey>}|null=null; const flush=()=>{ if(!current)return; const firstRow=current.rows[0],v=firstRow.values,interval=current.interval; const items:ServiceItem[]=[]; for(const row of current.rows){const code=codeOf(row.values)||'待確認';const item=items.find(i=>i.code===code);if(item)item.quantity+=qtyOf(row.values);else items.push({code,name:rowValue(row.values,['服務項目名稱','服務名稱'])||code,quantity:qtyOf(row.values),source:row});} shifts.push({id:`${base}|${current.rows.map(r=>r.rowNumber).join(',')}`,caseId:idOf(v),caseName:nameOf(v),serviceDate:dateOf(v),caregiver:caregiverOf(v),caregiverId:caregiverIdOf(v),scheduleStart:interval.start,scheduleEnd:interval.end,actualStart:interval.actualStart,actualEnd:interval.actualEnd,sourceRows:current.rows,items,slotConfirmed:interval.confirmed}); current=null; }; for(const row of ordered){const interval=intervalKey(row); if(!current){current={rows:[row],interval};continue;} const contiguous=current.interval.confirmed&&interval.confirmed&&interval.startMinute!==null&&current.interval.endMinute!==null&&interval.startMinute<=current.interval.endMinute; if(contiguous){current.rows.push(row); current.interval={...current.interval,end:interval.end,endMinute:interval.endMinute};} else {flush();current={rows:[row],interval};}} flush(); } shifts.sort((a,b)=>a.serviceDate.localeCompare(b.serviceDate)||a.caseId.localeCompare(b.caseId)||a.scheduleStart.localeCompare(b.scheduleStart)||a.id.localeCompare(b.id)); return {shifts,selfPayExcludedCount:all.length-rows.length}; }
function evidenceRows(sources: ParsedSource[], kind: SourceKind) { const out:RosterEvidence[]=[]; for(const row of sources.filter(s=>s.kind===kind).flatMap(s=>s.rows)){ const dates=dateValuesOf(row.values); for(const date of dates) out.push({source:row,date,quantity:dates.length===1?qtyOf(row.values):null,quantityStatus:dates.length===1?'allocated':'unallocated'}); } return out; }
function acodeRows(sources: ParsedSource[]) { const out:ACodeEvidence[]=[]; for(const row of sources.filter(s=>s.kind==='acode').flatMap(s=>s.rows)){ const code=codeOf(row.values); if(!code)continue; const dates=dateValuesOf(row.values); const recordedPerson=caregiverOf(row.values); const recordedPeople=peopleOf(recordedPerson); const rawQuantity=qtyOf(row.values); const recordId=`${row.fileName}:${row.rowNumber}:${code}`; for(const date of dates) out.push({source:row,date,code,quantity:dates.length===1?rawQuantity:null,rawQuantity,recordedPerson,recordedPeople,recordId,dateCount:dates.length}); } return out; }
function runAuditBundleLegacy(sources: ParsedSource[]): any { const {shifts,selfPayExcludedCount}=makeShifts(sources); const roster=evidenceRows(sources,'roster'); const acodes=acodeRows(sources); const rosterByDay=new Map<string,RosterEvidence[]>(); for(const x of roster){const k=`${idOf(x.source.values)}|${x.date}`;rosterByDay.set(k,[...(rosterByDay.get(k)??[]),x]);} const acodeByDay=new Map<string,ACodeEvidence[]>(); for(const x of acodes){const k=`${idOf(x.source.values)}|${x.date}`;acodeByDay.set(k,[...(acodeByDay.get(k)??[]),x]);} const used=new Set<string>(); const results=shifts.map(shift=>{const dayKey=`${shift.caseId}|${shift.serviceDate}`,rr=rosterByDay.get(dayKey)??[],aa=acodeByDay.get(dayKey)??[]; aa.forEach(x=>used.add(x.recordId)); const presence:ACodePresence=aa.length?'有':(shift.caseId&&shift.serviceDate?'無':'資料待確認'); const people=[...new Set(aa.flatMap(x=>peopleOf(x.recordedPerson)))]; const caregiver=normalizePerson(shift.caregiver); const matches=people.filter(person=>person===caregiver); const attribution=!aa.length?'資料不足':!people.length?'資料不足':people.length>1?'多人待確認':matches.length===1?'可對應':'不一致待確認'; let status:string,note:string; if(!shift.caseId||!shift.serviceDate||shift.items.some(i=>i.code==='待確認')){status='班次或來源資料待確認';note='班次缺少可唯一辨識的個案、日期或服務項目。';}else if(!rr.length){status='政府清冊未見對應服務';note='同日未找到政府清冊紀錄，保留供人工確認。';}else if(!aa.length){status='當日未見 A 碼紀錄，待人工判斷';note='同日有政府清冊，但未找到同一個案當日的 A 碼紀錄。';}else if(attribution!=='可對應'){status='A 碼人員歸屬待確認';note=attribution==='多人待確認'?'當日有 A 碼紀錄，涉及多位記載人員，仍需人工確認。':attribution==='資料不足'?'當日有 A 碼紀錄，但來源未提供可比對的人員資料。':'當日有 A 碼紀錄，但記載人員與班次居服員不一致。';}else{status='當日有 A 碼紀錄';note='同日服務項目已找到 A 碼證據，記載人員可與班次對應。';}return {shift,roster:rr,acodes:aa,status,note,acodePresence:presence,acodeAttribution:attribution};}); const unmatched=acodes.filter(x=>!used.has(x.recordId)).map(x=>({...x,reason:'政府 A 碼紀錄未能對應支審班次，保留供人工確認。'})); const statuses=['當日有 A 碼紀錄','當日未見 A 碼紀錄，待人工判斷','A 碼人員歸屬待確認','政府清冊未見對應服務','班次或來源資料待確認']; const statusCounts=Object.fromEntries(statuses.map(k=>[k,results.filter(r=>r.status===k).length])); const acodePresenceCounts=Object.fromEntries((['有','無','資料待確認'] as ACodePresence[]).map(k=>[k,results.filter(r=>r.acodePresence===k).length])); const uniqueA=new Set(acodes.map(x=>x.recordId)); return {results,unmatchedAcode:unmatched,stats:{shiftCount:shifts.length,uniqueCaseDayCount:new Set(shifts.map(s=>`${s.caseId}|${s.serviceDate}`)).size,supportQuantity:shifts.flatMap(s=>s.items).reduce((n,i)=>n+i.quantity,0),classifiedShiftCount:acodePresenceCounts['有'],acodePresenceCounts,rosterRecordCount:roster.length,acodeRecordCount:acodes.length,acodeUniqueRecordCount:uniqueA.size,sharedAcodeReferenceCount:results.flatMap(r=>r.acodes).length-uniqueA.size,statusCounts,selfPayExcludedCount,unallocatedRosterCount:roster.filter(x=>x.quantityStatus==='unallocated').length},sources}; }
function samePeople(values: string[]) { return [...new Set(values.map(normalizePerson).filter(Boolean))]; }
function attributionFor(shift: ServiceShift, dayShifts: ServiceShift[], aa: ACodeEvidence[]): { attribution: ACodeAttribution; recordedPeople: string[]; inferredPeople: string[]; basis: string } {
  const recordedPeople = samePeople(aa.flatMap(x => x.recordedPeople));
  const caregiver = normalizePerson(shift.caregiver);
  const dayCaregivers = samePeople(dayShifts.map(x => x.caregiver));
  if (!aa.length) return { attribution: '未見當日 A 碼', recordedPeople, inferredPeople: [], basis: '同一個案及服務日期沒有可用的政府 A 碼紀錄。' };
  if (!recordedPeople.length || !caregiver) return { attribution: '人員或日期資料待確認', recordedPeople, inferredPeople: [], basis: '政府 A 碼或支審班次缺少可精確比對的人員資料。' };
  if (recordedPeople.length === 1) {
    if (recordedPeople[0] === caregiver) return { attribution: '原始資料明確對應', recordedPeople, inferredPeople: [caregiver], basis: '政府 A 碼原始紀錄同時提供可解析日期及單一服務人員，且與本班次相符。' };
    return { attribution: '人員或日期資料待確認', recordedPeople, inferredPeople: [], basis: '政府 A 碼記載人員與本班次居服員不一致，未強制配對。' };
  }
  if (dayCaregivers.length === 1 && recordedPeople.includes(caregiver)) return { attribution: '支審班次推定對應', recordedPeople, inferredPeople: [caregiver], basis: '政府來源記載多位服務人員；本個案同日支審僅見一位實際服務人員，依日期及班次推定對應，未分配核給數量。' };
  return { attribution: '多人歸屬待確認', recordedPeople, inferredPeople: [], basis: '政府來源記載多位服務人員，且同日支審有多位人員或無法形成唯一對應。' };
}

export function runAuditBundle(sources: ParsedSource[]): AuditBundle {
  const { shifts, selfPayExcludedCount } = makeShifts(sources);
  const roster = evidenceRows(sources, 'roster');
  const acodes = acodeRows(sources);
  const rosterByDay = new Map<string, RosterEvidence[]>();
  const acodeByDay = new Map<string, ACodeEvidence[]>();
  for (const x of roster) { const key = `${idOf(x.source.values)}|${x.date}`; rosterByDay.set(key, [...(rosterByDay.get(key) ?? []), x]); }
  for (const x of acodes) { const key = `${idOf(x.source.values)}|${x.date}`; acodeByDay.set(key, [...(acodeByDay.get(key) ?? []), x]); }
  const shiftsByDay = new Map<string, ServiceShift[]>();
  for (const shift of shifts) { const key = `${shift.caseId}|${shift.serviceDate}`; shiftsByDay.set(key, [...(shiftsByDay.get(key) ?? []), shift]); }
  const used = new Set<string>();
  const results = shifts.map(shift => {
    const dayKey = `${shift.caseId}|${shift.serviceDate}`;
    const rr = rosterByDay.get(dayKey) ?? [];
    const aa = acodeByDay.get(dayKey) ?? [];
    aa.forEach(x => used.add(x.recordId));
    const presence: ACodePresence = aa.length ? '有' : (shift.caseId && shift.serviceDate ? '無' : '資料待確認');
    const relation = attributionFor(shift, shiftsByDay.get(dayKey) ?? [], aa);
    const dateAllocationStatus: ShiftAuditResult['dateAllocationStatus'] = aa.some(x => x.dateCount > 1) ? '日期核給數量待確認' : aa.length ? '可分配' : '無多日數量';
    let status: AuditStatus;
    let note: string;
    if (!shift.caseId || !shift.serviceDate || shift.items.some(i => i.code === '待確認')) { status = '班次或來源資料待確認'; note = '班次缺少可唯一辨識的個案、日期或服務項目。'; }
    else if (!rr.length) { status = '政府清冊未見對應服務'; note = '同日未找到政府清冊紀錄，保留供人工確認。'; }
    else if (!aa.length) { status = '當日未見 A 碼紀錄，待人工判斷'; note = '同日有政府清冊，但未找到同一個案當日的 A 碼紀錄。'; }
    else if (relation.attribution === '原始資料明確對應' || relation.attribution === '支審班次推定對應' || relation.attribution === '多人歸屬待確認' || relation.attribution === '人員或日期資料待確認') { status = relation.attribution; note = relation.basis; }
    else { status = '當日有 A 碼紀錄'; note = '同日服務項目已找到 A 碼證據。'; }
    if (aa.length && dateAllocationStatus === '日期核給數量待確認') note += ' 原始紀錄涵蓋多日，核給數量保留於原始紀錄，未複製到各日期。';
    return { shift, roster: rr, acodes: aa, status, note, acodePresence: presence, acodeAttribution: relation.attribution, recordedPeople: relation.recordedPeople, inferredPeople: relation.inferredPeople, attributionBasis: relation.basis, dateAllocationStatus };
  });
  const unmatched = acodes.filter(x => !used.has(x.recordId)).map(x => ({ ...x, reason: '政府 A 碼紀錄未能對應支審班次，保留供人工確認。' }));
  const statuses: AuditStatus[] = ['當日有 A 碼紀錄', '當日未見 A 碼紀錄，待人工判斷', '原始資料明確對應', '支審班次推定對應', '多人歸屬待確認', '人員或日期資料待確認', '政府清冊未見對應服務', '班次或來源資料待確認'];
  const statusCounts = Object.fromEntries(statuses.map(k => [k, results.filter(r => r.status === k).length])) as Record<AuditStatus, number>;
  statusCounts['A 碼人員歸屬待確認'] = statusCounts['多人歸屬待確認'] + statusCounts['人員或日期資料待確認'];
  const attributionKeys: ACodeAttribution[] = ['原始資料明確對應', '支審班次推定對應', '多人歸屬待確認', '人員或日期資料待確認', '未見當日 A 碼'];
  const attributionCounts = Object.fromEntries(attributionKeys.map(k => [k, results.filter(r => r.acodeAttribution === k).length])) as Record<ACodeAttribution, number>;
  const acodePresenceCounts = Object.fromEntries((['有', '無', '資料待確認'] as ACodePresence[]).map(k => [k, results.filter(r => r.acodePresence === k).length])) as Record<ACodePresence, number>;
  const primaryCounts = Object.fromEntries((['當日有 A 碼', '當日未見 A 碼', '清冊／來源異常'] as const).map(k => [k, results.filter(r => primaryCategoryOf(r) === k).length])) as Record<Exclude<PrimaryCategory, '全部'>, number>;
  statusCounts['當日有 A 碼紀錄'] = acodePresenceCounts['有'];
  const uniqueA = new Set(acodes.map(x => x.recordId));
  const acodeQuantityTotal = [...uniqueA].map(id => acodes.find(x => x.recordId === id)?.rawQuantity ?? 0).reduce((sum, value) => sum + value, 0);
  return { results, unmatchedAcode: unmatched, stats: { shiftCount: shifts.length, uniqueCaseDayCount: new Set(shifts.map(s => `${s.caseId}|${s.serviceDate}`)).size, supportQuantity: shifts.flatMap(s => s.items).reduce((n, i) => n + i.quantity, 0), classifiedShiftCount: acodePresenceCounts['有'], acodePresenceCounts, primaryCounts, rosterRecordCount: roster.length, acodeRecordCount: acodes.length, acodeUniqueRecordCount: uniqueA.size, sharedAcodeReferenceCount: results.flatMap(r => r.acodes).length - uniqueA.size, statusCounts, attributionCounts, selfPayExcludedCount, unallocatedRosterCount: roster.filter(x => x.quantityStatus === 'unallocated').length, acodeQuantityTotal }, sources };
}

export function runAudit(sources: ParsedSource[]) { return runAuditBundle(sources).results; }
function excelSafe(value: unknown) { const text = String(value ?? ''); return /^[=+\-@]/.test(text) ? `'${text}` : text; }
function uniqueAcodeRows(bundle: AuditBundle) { const grouped = new Map<string, ACodeEvidence[]>(); for (const result of bundle.results) for (const code of result.acodes) grouped.set(code.recordId, [...(grouped.get(code.recordId) ?? []), code]); return [...grouped.entries()].map(([recordId, entries]) => { const first = entries[0]; return [recordId, first.source.fileName, first.source.rowNumber, first.code, [...new Set(entries.map(x => x.date))].join('、'), first.rawQuantity, first.dateCount > 1 ? '日期核給數量待確認' : '可分配', first.recordedPeople.join('、'), entries.length > 1 ? '是' : '否']; }); }
export function exportAuditBlob(bundle: AuditBundle, monthly?: MonthlyAcodeAnalysis) { const rows = bundle.results.map(r => [r.shift.caseId, r.shift.caseName, r.shift.serviceDate, r.shift.caregiver, r.shift.items.map(i => `${i.code}×${i.quantity}`).join('、'), r.roster.map(x => x.quantity === null ? '班次數量待確認' : String(x.quantity)).join('、'), r.acodes.map(x => x.code).join('、'), primaryCategoryOf(r), r.status, r.note, r.acodeAttribution, r.recordedPeople.join('、'), r.inferredPeople.join('、'), r.acodes.map(x => x.recordId).filter((id, i, a) => a.indexOf(id) === i).join('、'), r.dateAllocationStatus, r.attributionBasis].map(excelSafe)); const details = bundle.results.flatMap(r => r.shift.sourceRows.map(x => [excelSafe(r.shift.id), excelSafe(x.fileName), x.rowNumber])); const unmatched = bundle.unmatchedAcode.map(x => [excelSafe(x.source.fileName), x.source.rowNumber, excelSafe(x.date), excelSafe(x.code), excelSafe(x.reason)]); const sheets = [{ name: '服務班次總表', rows: [['個案ID', '個案姓名', '服務日期', '居服員', '服務項目', '清冊數量', 'A碼', '主要分類', '查核結果', '備註', 'A碼人員歸屬', '政府記載人員', '推定對應人員', '原始A碼紀錄ID', '日期核給數量狀態', '判斷依據'], ...rows] }, { name: '支審原始明細', rows: [['班次ID', '來源檔案', '來源列'], ...details] }, { name: '當日A碼唯一紀錄', rows: [['原始紀錄ID', '來源檔案', '來源列', 'A碼', '涵蓋日期', '原始核給數量', '日期數量狀態', '原始記載人員', '共同參照'], ...uniqueAcodeRows(bundle).map(row => row.map(excelSafe))] }, { name: '未能對應A碼', rows: [['來源檔案', '來源列', '日期', 'A碼', '原因'], ...unmatched] }]; if (monthly) sheets.push({ name: '當月 A碼核給差異', rows: [['個案ID', '個案姓名', '服務日期', '居服員', '當日服務項目', '當日實際A碼', '疑似缺少A碼', '可比較服務日期', '已核給日期', '已核給次數', '觀察核給率', '提醒等級', '判定原因', '核給規則狀態', '不確定條件', '對應服務班次ID', 'A碼來源檔案／列號'], ...monthly.findings.map(f => [f.caseId, f.caseName, f.serviceDate, f.caregivers.join('、'), f.serviceItems.join('、'), f.actualAcode.join('、'), f.missingAcode, f.comparableDates.join('、'), f.presentDates.join('、'), f.observedCount, `${(f.observedRate * 100).toFixed(1)}%`, f.severity, f.reason, f.ruleStatus, f.uncertainty, f.shiftIds.join('、'), f.sourceRefs.join('；')].map(excelSafe))] }); return new Blob([writeXlsx(sheets)], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }); }
export function exportAudit(bundle: AuditBundle, monthly?: MonthlyAcodeAnalysis) { const blob=exportAuditBlob(bundle, monthly); const url=URL.createObjectURL(blob);const a=document.createElement('a');a.href=url;a.download='長照A碼疑似漏給班次查核結果.xlsx';a.click();URL.revokeObjectURL(url); }
