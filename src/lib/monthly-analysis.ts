import { dateValuesOf, type ACodeEvidence, type AuditBundle, type ParsedSource, type ShiftAuditResult } from './engine';

export type MonthlyGapSeverity = '優先人工查核' | '建議人工查核' | '資料不足';
export type MonthlyRuleStatus = '規則可觀察' | '週末／公告日期規則需確認' | '按月核給，排除每日中斷' | '碼別規則待確認';

export type MonthlyGapFinding = {
  id: string;
  caseId: string;
  caseName: string;
  serviceDate: string;
  caregivers: string[];
  serviceItems: string[];
  actualAcode: string[];
  missingAcode: string;
  comparableDates: string[];
  presentDates: string[];
  priorDates: string[];
  nextDates: string[];
  observedCount: number;
  comparableCount: number;
  observedRate: number;
  severity: MonthlyGapSeverity;
  reason: string;
  ruleStatus: MonthlyRuleStatus;
  uncertainty: string;
  shiftIds: string[];
  sourceRefs: string[];
};

export type MonthlyAcodeAnalysis = {
  month: string;
  codes: string[];
  caseCount: number;
  serviceDayCount: number;
  presentByCode: Record<string, number>;
  findings: MonthlyGapFinding[];
  counts: Record<MonthlyGapSeverity, number>;
};

export type MonthlySourceValidation = {
  ready: boolean;
  month: string | null;
  sourceMonths: Record<string, string[]>;
  message?: string;
};

export type MonthlyAcodeAnalysisOptions = { officialHolidayDates?: Iterable<string> };

// 服務月份若需要納入法定假日，日期必須來自當年度官方公告；未列入的年份保守不推定。
const OFFICIAL_HOLIDAYS_BY_YEAR: Record<string, string[]> = {
  '2026': ['2026-10-09', '2026-10-10', '2026-10-25', '2026-10-26'],
};
export const officialHolidayDatesForMonth = (month: string) => OFFICIAL_HOLIDAYS_BY_YEAR[month.slice(0, 4)]?.filter(date => date.startsWith(month)) ?? [];

const RULES: Record<string, { status: MonthlyRuleStatus; mode: 'sameItems' | 'sameCaregiver' | 'sameTime' | 'weekend' | 'monthly' | 'unknown' }> = {
  AA05: { status: '規則可觀察', mode: 'sameItems' },
  AA06: { status: '規則可觀察', mode: 'sameItems' },
  AA08: { status: '規則可觀察', mode: 'sameTime' },
  AA09: { status: '週末／公告日期規則需確認', mode: 'weekend' },
  AA11: { status: '規則可觀察', mode: 'sameCaregiver' },
  AA07: { status: '按月核給，排除每日中斷', mode: 'monthly' },
};

const normalized = (value: unknown) => String(value ?? '').normalize('NFKC').replace(/[\s\u3000]+/g, '').trim();
const monthOf = (date: string) => date.slice(0, 7);
const dayKey = (caseId: string, date: string) => `${caseId}|${date}`;
const codeOf = (e: ACodeEvidence) => normalized(e.code).toUpperCase();
const serviceCodes = (result: ShiftAuditResult) => new Set(result.shift.items.map(item => normalized(item.code).toUpperCase()).filter(Boolean));
const minutes = (value: string) => { const m = value.match(/^(\d{1,2}):(\d{2})$/); return m ? Number(m[1]) * 60 + Number(m[2]) : null; };
const dateIsWeekend = (date: string) => { const [y, m, d] = date.split('-').map(Number); return Number.isFinite(y) && new Date(Date.UTC(y, m - 1, d)).getUTCDay() % 6 === 0; };

export function validateMonthlySources(sources: ParsedSource[]): MonthlySourceValidation {
  const sourceMonths: Record<string, string[]> = {};
  const allMonths = new Set<string>();
  for (const source of sources.filter(s => s.kind !== 'unknown')) {
    const months = new Set<string>();
    for (const row of source.rows) for (const date of dateValuesOf(row.values)) months.add(monthOf(date));
    sourceMonths[source.fileName] = [...months].sort();
    months.forEach(month => allMonths.add(month));
    if (months.size > 1) return { ready: false, month: null, sourceMonths, message: `檔案「${source.fileName}」包含多個月份（${[...months].join('、')}），本功能只接受同一服務月份。` };
  }
  if (allMonths.size !== 1) return { ready: false, month: null, sourceMonths, message: allMonths.size ? `來源月份不一致（${[...allMonths].sort().join('、')}），請只上傳同一服務月份的三類資料。` : '無法從來源資料辨識分析月份，請確認服務日期欄位。' };
  return { ready: true, month: [...allMonths][0], sourceMonths };
}

type DayEvidence = { date: string; results: ShiftAuditResult[]; items: Set<string>; caregivers: Set<string>; starts: number[]; ends: number[]; actualCodes: Set<string>; acodeUnits: Map<string, Set<string>>; serviceUnits: Set<string>; eveningService: boolean; ageAtDate: number | null };

const AA06_PRIMARY_SERVICE_CODES = new Set(['BA01', 'BA07', 'BA12']);
const AA06_CHILD_SERVICE_CODE = 'BA02';
const UNKNOWN_UNIT = '__UNKNOWN_UNIT__';

function serviceUnitOf(values: Record<string, unknown>) {
  for (const key of ['服務單位', '服務提供單位', '機構名稱', '單位名稱', '機構代碼']) {
    const unit = normalized(values[key]);
    if (unit) return unit;
  }
  return UNKNOWN_UNIT;
}

function ageOf(value: unknown) {
  const number = Number(String(value ?? '').replace(/[^0-9.]/g, ''));
  return Number.isFinite(number) && number >= 0 && number <= 120 ? number : null;
}

function ageAtDateOf(row: Record<string, unknown>, date: string) {
  for (const key of ['年齡', '個案年齡', '服務對象年齡']) {
    const age = ageOf(row[key]);
    if (age !== null) return age;
  }
  for (const key of ['出生日期', '出生年月日', '出生年月日（民國）']) {
    const raw = String(row[key] ?? '').trim();
    const match = raw.match(/^(\d{2,4})[\-/年](\d{1,2})[\-/月](\d{1,2})/);
    if (!match) continue;
    const year = Number(match[1]) < 1911 ? Number(match[1]) + 1911 : Number(match[1]);
    const birth = new Date(Date.UTC(year, Number(match[2]) - 1, Number(match[3])));
    const target = new Date(`${date}T00:00:00Z`);
    if (!Number.isNaN(birth.getTime()) && !Number.isNaN(target.getTime())) {
      let age = target.getUTCFullYear() - birth.getUTCFullYear();
      if (target.getUTCMonth() < birth.getUTCMonth() || (target.getUTCMonth() === birth.getUTCMonth() && target.getUTCDate() < birth.getUTCDate())) age -= 1;
      return age >= 0 && age <= 120 ? age : null;
    }
  }
  return null;
}

function eveningInterval(start: string, end: string) {
  const startMinute = minutes(start);
  const endMinute = minutes(end);
  return startMinute !== null && endMinute !== null && endMinute > startMinute && startMinute >= 20 * 60 && endMinute <= 24 * 60;
}

function dayHasEveningService(results: ShiftAuditResult[]) {
  return results.some(result => eveningInterval(result.shift.actualStart, result.shift.actualEnd) || eveningInterval(result.shift.scheduleStart, result.shift.scheduleEnd));
}

function aa06ServiceItems(day: DayEvidence) {
  const items = [...day.items].filter(item => AA06_PRIMARY_SERVICE_CODES.has(item));
  if (day.ageAtDate !== null && day.ageAtDate <= 12 && day.items.has(AA06_CHILD_SERVICE_CODE)) items.push(AA06_CHILD_SERVICE_CODE);
  return new Set(items);
}

function isComparableServiceDay(day: DayEvidence, code: string) {
  if (code === 'AA06') return aa06ServiceItems(day).size > 0;
  if (code === 'AA08') return day.eveningService;
  return true;
}

function hasSameUnitAcode(day: DayEvidence, code: string) {
  const codeUnits = day.acodeUnits.get(code);
  if (!codeUnits?.size) return false;
  if (!day.serviceUnits.size) return codeUnits.has(UNKNOWN_UNIT);
  if (codeUnits.has(UNKNOWN_UNIT)) return false;
  return [...day.serviceUnits].some(unit => codeUnits.has(unit));
}

function buildDays(bundle: AuditBundle, month: string) {
  const days = new Map<string, DayEvidence>();
  for (const result of bundle.results) {
    if (!result.shift.caseId || monthOf(result.shift.serviceDate) !== month) continue;
    const key = dayKey(result.shift.caseId, result.shift.serviceDate);
    const day = days.get(key) ?? { date: result.shift.serviceDate, results: [], items: new Set<string>(), caregivers: new Set<string>(), starts: [], ends: [], actualCodes: new Set<string>(), acodeUnits: new Map<string, Set<string>>(), serviceUnits: new Set<string>(), eveningService: false, ageAtDate: null };
    day.results.push(result);
    serviceCodes(result).forEach(code => day.items.add(code));
    if (result.shift.caregiver) day.caregivers.add(normalized(result.shift.caregiver));
    const start = minutes(result.shift.scheduleStart); const end = minutes(result.shift.scheduleEnd);
    if (start !== null && end !== null) { day.starts.push(start); day.ends.push(end); }
    result.shift.sourceRows.forEach(row => {
      const unit = serviceUnitOf(row.values);
      if (unit !== UNKNOWN_UNIT) day.serviceUnits.add(unit);
    });
    result.acodes.forEach(code => {
      const normalizedCode = codeOf(code);
      day.actualCodes.add(normalizedCode);
      const units = day.acodeUnits.get(normalizedCode) ?? new Set<string>();
      units.add(serviceUnitOf(code.source.values));
      day.acodeUnits.set(normalizedCode, units);
    });
    day.eveningService ||= dayHasEveningService([result]);
    if (day.ageAtDate === null) day.ageAtDate = result.shift.sourceRows.map(row => ageAtDateOf(row.values, day.date)).find(age => age !== null) ?? null;
    days.set(key, day);
  }
  return days;
}

function dateComparable(target: DayEvidence, candidate: DayEvidence, code: string, officialHolidayDates: Set<string>) {
  const rule = RULES[code] ?? { status: '碼別規則待確認' as MonthlyRuleStatus, mode: 'unknown' as const };
  if (rule.mode === 'monthly' || rule.mode === 'unknown') return false;
  if (!isComparableServiceDay(target, code) || !isComparableServiceDay(candidate, code)) return false;
  if (code === 'AA08' && (hasSameUnitAcode(target, 'AA09') || hasSameUnitAcode(candidate, 'AA09'))) return false;
  if (code === 'AA09' && (hasSameUnitAcode(target, 'AA08') || hasSameUnitAcode(candidate, 'AA08'))) return false;
  if (rule.mode === 'sameCaregiver' && ![...target.caregivers].some(person => candidate.caregivers.has(person))) return false;
  if (rule.mode === 'weekend' && (!(dateIsWeekend(target.date) || officialHolidayDates.has(target.date)) || !(dateIsWeekend(candidate.date) || officialHolidayDates.has(candidate.date)))) return false;
  if (rule.mode === 'sameTime') {
    if (!target.starts.length || !candidate.starts.length) return false;
    const startDiff = Math.min(...target.starts.map(a => Math.min(...candidate.starts.map(b => Math.abs(a - b)))));
    const targetDurations = target.starts.map((start, i) => (target.ends[i] ?? start) - start);
    const candidateDurations = candidate.starts.map((start, i) => (candidate.ends[i] ?? start) - start);
    const durationDiff = Math.min(...targetDurations.map(a => Math.min(...candidateDurations.map(b => Math.abs(a - b)))));
    if (startDiff > 90 || durationDiff > 30) return false;
  }
  if (rule.mode === 'sameItems' || rule.mode === 'weekend' || rule.mode === 'sameCaregiver') {
    if (![...target.items].some(item => candidate.items.has(item))) return false;
  }
  return true;
}

const unique = <T,>(values: T[]) => [...new Set(values)];
const refsFor = (results: ShiftAuditResult[], sources: ParsedSource[]) => unique(results.flatMap(result => [
  ...result.shift.sourceRows.map(row => `${row.fileName}／${sources.find(source => source.fileName === row.fileName)?.sheetName ?? '工作表待確認'}／第 ${row.rowNumber} 列`),
  ...result.roster.map(evidence => `${evidence.source.fileName}／${sources.find(source => source.fileName === evidence.source.fileName)?.sheetName ?? '工作表待確認'}／第 ${evidence.source.rowNumber} 列`),
  ...result.acodes.map(code => `${code.source.fileName}／${sources.find(source => source.fileName === code.source.fileName)?.sheetName ?? '工作表待確認'}／第 ${code.source.rowNumber} 列`),
]));

export function runMonthlyAcodeGapAnalysis(bundle: AuditBundle, month: string, options: MonthlyAcodeAnalysisOptions = {}): MonthlyAcodeAnalysis {
  const days = buildDays(bundle, month);
  const officialHolidayDates = new Set(options.officialHolidayDates ?? officialHolidayDatesForMonth(month));
  const codeList = unique([...bundle.results.flatMap(result => result.acodes.map(codeOf)), ...bundle.unmatchedAcode.filter(code => monthOf(code.date) === month).map(codeOf)]).sort();
  const presentByCode = Object.fromEntries(codeList.map(code => [code, [...days.values()].filter(day => day.actualCodes.has(code)).length]));
  const findings: MonthlyGapFinding[] = [];
  const cases = new Map<string, DayEvidence[]>();
  for (const [key, day] of days) { const caseId = key.slice(0, key.lastIndexOf('|')); cases.set(caseId, [...(cases.get(caseId) ?? []), day]); }
  for (const [caseId, caseDays] of cases) {
    const sortedDays = [...caseDays].sort((a, b) => a.date.localeCompare(b.date));
    const caseName = sortedDays.flatMap(day => day.results.map(result => result.shift.caseName)).find(Boolean) ?? '未提供';
    for (const code of codeList) {
      const rule = RULES[code] ?? { status: '碼別規則待確認' as MonthlyRuleStatus, mode: 'unknown' as const };
      if (rule.mode === 'monthly' || rule.mode === 'unknown') continue;
      const presentDates = sortedDays.filter(day => day.actualCodes.has(code)).map(day => day.date);
      if (!presentDates.length) continue;
      for (const target of sortedDays.filter(day => !day.actualCodes.has(code))) {
        if (code === 'AA08' && hasSameUnitAcode(target, 'AA09')) continue;
        if (code === 'AA09' && hasSameUnitAcode(target, 'AA08')) continue;
        if (!isComparableServiceDay(target, code)) continue;
        const comparable = sortedDays.filter(day => day.date !== target.date && dateComparable(target, day, code, officialHolidayDates));
        const present = comparable.filter(day => day.actualCodes.has(code));
        if (!present.length) continue;
        const prior = present.filter(day => day.date < target.date).map(day => day.date);
        const next = present.filter(day => day.date > target.date).map(day => day.date);
        const severity: MonthlyGapSeverity = prior.length && next.length && present.length >= 2 ? '優先人工查核' : present.length >= 2 ? '建議人工查核' : '資料不足';
        const targetResults = target.results;
        const shiftIds = targetResults.map(result => result.shift.id);
        const serviceItems = unique([...target.items]);
        const actualAcode = unique(targetResults.flatMap(result => result.acodes.map(codeOf)));
        const reason = severity === '資料不足'
          ? `目前只有少量可比較的 ${code} 核給紀錄，證據不足，無法判定中斷。`
          : code === 'AA06'
            ? '同月其他可比較服務日期曾核給 AA06，本日未見，建議人工查核。'
            : code === 'AA08'
              ? '本日未見 AA08，建議確認晚間服務核給情況。'
              : code === 'AA09'
                ? '同月其他可比較假日曾核給 AA09，本日未見，建議人工查核。'
                : severity === '優先人工查核'
                  ? `同月相似服務日期前後均曾核給 ${code}，本日未見該碼，建議人工查核。`
                  : `同月相似服務日期曾核給 ${code}，本日未見該碼，列為差異觀察。`;
        const uncertainty = rule.status === '週末／公告日期規則需確認' ? '週末／公告日及正式適用資格仍需依當年度公告人工確認。' : '目前三類 Excel 未包含完整資格、照顧計畫或訓練資格資料。';
        findings.push({ id: `${caseId}|${target.date}|${code}`, caseId, caseName, serviceDate: target.date, caregivers: unique(targetResults.map(result => normalized(result.shift.caregiver)).filter(Boolean)), serviceItems, actualAcode, missingAcode: code, comparableDates: comparable.map(day => day.date), presentDates: present.map(day => day.date), priorDates: prior, nextDates: next, observedCount: present.length, comparableCount: comparable.length + 1, observedRate: present.length / (comparable.length + 1), severity, reason, ruleStatus: rule.status, uncertainty, shiftIds, sourceRefs: refsFor([...present.flatMap(day => day.results), ...targetResults], bundle.sources) });
      }
    }
  }
  const counts: Record<MonthlyGapSeverity, number> = { 優先人工查核: 0, 建議人工查核: 0, 資料不足: 0 };
  findings.forEach(finding => { counts[finding.severity] += 1; });
  return { month, codes: codeList, caseCount: cases.size, serviceDayCount: days.size, presentByCode, findings, counts };
}
