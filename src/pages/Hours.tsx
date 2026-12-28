import { useState } from 'react';
import { format, parseISO } from 'date-fns';
import type { Locale } from 'date-fns';
import { FileText, Download, ChevronLeft, ChevronRight } from 'lucide-react';
import XLSXStyle from 'xlsx-js-style';
import { useApp } from '../store/AppContext';
import { useLang } from '../store/LanguageContext';
import type { LessonSession, Student } from '../types';
import { xuYuanCycleStart as cycleStart, xuYuanCycleLabel as cycleLabel, durationMinutes, formatDuration, xuYuanTax } from '../utils/xuyuan';

type TFunc = (key: string, vars?: Record<string, string | number>) => string;

// ─── Constants ────────────────────────────────────────────────────────────────
const RATE_PRIVATE    = 100_000; // IDR/hour
const RATE_SEMI_GROUP = 135_000; // IDR/hour
const WORKSHEET_PRICE =  20_000; // IDR/page

// Penyesuaian manual siklus 26 Mei – 25 Jun 2026: 6,5 jam private + 0,5 jam semi yang tidak tercatat
const ADJ_CYCLE_KEY   = '2026-05-26';
const ADJ_MINUTES     = 7 * 60; // 420 menit total

// ─── Helpers ──────────────────────────────────────────────────────────────────

function currentCycleKey(): string {
  return cycleStart(format(new Date(), 'yyyy-MM-dd'));
}

function encodeCell(r: number, c: number) {
  return XLSXStyle.utils.encode_cell({ r, c });
}

function applyStyle(ws: XLSXStyle.WorkSheet, r: number, c: number, s: object) {
  const addr = encodeCell(r, c);
  if (!ws[addr]) ws[addr] = { v: '', t: 's' };
  (ws[addr] as { s?: object }).s = s;
}

function exportCycleToExcel(cycle: CycleEntry, worksheets: { studentId: string; date: string; pages: number }[], t: TFunc, locale: Locale, xuYuanStudents: Student[]) {
  const COLS = 5;

  // ── Styles ──────────────────────────────────────────────────────────────────
  const INDIGO   = '4F46E5';
  const DARK_IND = '3730A3';
  const LIGHT_IND = 'EEF2FF';
  const WHITE    = 'FFFFFF';
  const GRAY_TXT = '374151';

  const sTitle: object = {
    font: { bold: true, sz: 13, color: { rgb: WHITE } },
    fill: { patternType: 'solid', fgColor: { rgb: INDIGO } },
    alignment: { horizontal: 'center', vertical: 'center' },
  };
  const sHeader: object = {
    font: { bold: true, color: { rgb: WHITE } },
    fill: { patternType: 'solid', fgColor: { rgb: INDIGO } },
    alignment: { horizontal: 'center', wrapText: true },
    border: { bottom: { style: 'medium', color: { rgb: DARK_IND } } },
  };
  const sDataLeft: object = {
    font: { color: { rgb: GRAY_TXT } },
    alignment: { horizontal: 'left' },
  };
  const sDataRight: object = {
    font: { color: { rgb: GRAY_TXT } },
    alignment: { horizontal: 'right' },
  };
  const sSubLeft: object = {
    font: { bold: true, color: { rgb: DARK_IND } },
    fill: { patternType: 'solid', fgColor: { rgb: LIGHT_IND } },
    alignment: { horizontal: 'left' },
  };
  const sSubRight: object = {
    font: { bold: true, color: { rgb: DARK_IND } },
    fill: { patternType: 'solid', fgColor: { rgb: LIGHT_IND } },
    alignment: { horizontal: 'right' },
  };
  const sGrandLeft: object = {
    font: { bold: true, sz: 11, color: { rgb: WHITE } },
    fill: { patternType: 'solid', fgColor: { rgb: DARK_IND } },
    alignment: { horizontal: 'left' },
  };
  const sGrandRight: object = {
    font: { bold: true, sz: 11, color: { rgb: WHITE } },
    fill: { patternType: 'solid', fgColor: { rgb: DARK_IND } },
    alignment: { horizontal: 'right' },
  };

  const rows: (string | number)[][] = [];
  let ri = 0;

  // Pending style ops (applied after sheet is built)
  const pending: Array<{ r: number; c: number; s: object }> = [];
  const styleRow = (r: number, styles: object[]) => {
    for (let c = 0; c < COLS; c++) pending.push({ r, c, s: styles[c] ?? styles[styles.length - 1] });
  };

  // ── Title ───────────────────────────────────────────────────────────────────
  rows.push([t('hours.xlsTitle', { label: cycle.label })]);
  styleRow(ri, Array(COLS).fill(sTitle));
  ri++;

  rows.push([]); ri++;

  // ── Header ──────────────────────────────────────────────────────────────────
  rows.push([t('hours.colStudent'), t('hours.colPages'), t('hours.colDate'), t('hours.colDuration'), t('hours.colIncome')]);
  styleRow(ri, Array(COLS).fill(sHeader));
  ri++;

  // ── Cycle range ─────────────────────────────────────────────────────────────
  const cycleEnd = (() => {
    const start = parseISO(cycle.key);
    return format(new Date(start.getFullYear(), start.getMonth() + 1, 25), 'yyyy-MM-dd');
  })();

  let grandTotalWsPages = 0;
  let grandTotalMinutes = 0;
  let grandTotalEarning = 0;

  for (const { student, rows: sessions } of cycle.studentGroups) {
    const rate = student?.xuYuanType === 'semi-group' ? RATE_SEMI_GROUP : RATE_PRIVATE;
    const sessionDates = new Set(sessions.map(r => r.session.date));

    const sessionEntries = sessions.map(({ session: s, minutes }) => {
      const wsPages = worksheets
        .filter(w => w.studentId === s.studentId && w.date === s.date)
        .reduce((sum, w) => sum + w.pages, 0);
      const earning = Math.round((minutes / 60) * rate) + wsPages * WORKSHEET_PRICE;
      return { date: s.date, minutes, wsPages, earning };
    });

    const wsOnlyEntries = worksheets
      .filter(w => w.studentId === student?.id && w.date >= cycle.key && w.date <= cycleEnd && !sessionDates.has(w.date))
      .reduce<{ date: string; pages: number }[]>((acc, w) => {
        const existing = acc.find(e => e.date === w.date);
        if (existing) existing.pages += w.pages;
        else acc.push({ date: w.date, pages: w.pages });
        return acc;
      }, [])
      .map(({ date, pages }) => ({ date, minutes: 0, wsPages: pages, earning: pages * WORKSHEET_PRICE }));

    const allEntries = [...sessionEntries, ...wsOnlyEntries]
      .sort((a, b) => a.date.localeCompare(b.date));

    const stuWsPages  = allEntries.reduce((sum, e) => sum + e.wsPages, 0);
    const stuMinutes  = allEntries.reduce((sum, e) => sum + e.minutes, 0);
    const stuEarning  = allEntries.reduce((sum, e) => sum + e.earning, 0);

    for (const { date, minutes, wsPages, earning } of allEntries) {
      rows.push([
        student?.name ?? '—',
        wsPages || '',
        format(parseISO(date), 'd MMM yyyy', { locale }),
        minutes > 0 ? Math.round((minutes / 60) * 100) / 100 : '',
        earning > 0 ? earning : '',
      ]);
      styleRow(ri, [sDataLeft, sDataRight, sDataLeft, sDataRight, sDataRight]);
      ri++;
    }

    // Subtotal per murid
    rows.push([
      t('hours.totalRow', { name: student?.name ?? '—' }),
      stuWsPages || '',
      '',
      stuMinutes > 0 ? Math.round((stuMinutes / 60) * 100) / 100 : '',
      stuEarning,
    ]);
    styleRow(ri, [sSubLeft, sSubRight, sSubLeft, sSubRight, sSubRight]);
    ri++;

    rows.push([]); ri++;

    grandTotalWsPages += stuWsPages;
    grandTotalMinutes += stuMinutes;
    grandTotalEarning += stuEarning;
  }

  // ── Students with worksheets only (no sessions in this cycle) ───────────────
  const sessionStudentIds = new Set(cycle.studentGroups.map(g => g.student?.id).filter(Boolean));
  const wsOnlyStudentMap = new Map<string, { date: string; pages: number }[]>();
  for (const w of worksheets) {
    if (w.date >= cycle.key && w.date <= cycleEnd && !sessionStudentIds.has(w.studentId)) {
      if (!wsOnlyStudentMap.has(w.studentId)) wsOnlyStudentMap.set(w.studentId, []);
      wsOnlyStudentMap.get(w.studentId)!.push({ date: w.date, pages: w.pages });
    }
  }
  for (const [studentId, wsEntries] of [...wsOnlyStudentMap.entries()].sort((a, b) => {
    const na = xuYuanStudents.find(s => s.id === a[0])?.name ?? '';
    const nb = xuYuanStudents.find(s => s.id === b[0])?.name ?? '';
    return na.localeCompare(nb, 'id');
  })) {
    const student = xuYuanStudents.find(s => s.id === studentId);
    const grouped = wsEntries.reduce<{ date: string; pages: number }[]>((acc, w) => {
      const ex = acc.find(e => e.date === w.date);
      if (ex) ex.pages += w.pages;
      else acc.push({ date: w.date, pages: w.pages });
      return acc;
    }, []).sort((a, b) => a.date.localeCompare(b.date));

    const stuWsPages = grouped.reduce((sum, e) => sum + e.pages, 0);
    const stuEarning = stuWsPages * WORKSHEET_PRICE;

    for (const { date, pages } of grouped) {
      rows.push([
        student?.name ?? '—',
        pages,
        format(parseISO(date), 'd MMM yyyy', { locale }),
        '',
        pages * WORKSHEET_PRICE,
      ]);
      styleRow(ri, [sDataLeft, sDataRight, sDataLeft, sDataRight, sDataRight]);
      ri++;
    }

    rows.push([
      t('hours.totalRow', { name: student?.name ?? '—' }),
      stuWsPages,
      '',
      '',
      stuEarning,
    ]);
    styleRow(ri, [sSubLeft, sSubRight, sSubLeft, sSubRight, sSubRight]);
    ri++;

    rows.push([]); ri++;

    grandTotalWsPages += stuWsPages;
    grandTotalEarning += stuEarning;
  }

  // ── Grand total ─────────────────────────────────────────────────────────────
  rows.push([
    t('hours.grandTotal'),
    grandTotalWsPages || '',
    '',
    grandTotalMinutes > 0 ? Math.round((grandTotalMinutes / 60) * 100) / 100 : '',
    grandTotalEarning,
  ]);
  styleRow(ri, [sSubLeft, sSubRight, sSubLeft, sSubRight, sSubRight]);
  ri++;

  // ── Pajak PPh 21: hanya atas jam mengajar (worksheet tidak dipotong) ────────
  const lessonGross = grandTotalEarning - grandTotalWsPages * WORKSHEET_PRICE;
  const tax = xuYuanTax(lessonGross);
  rows.push([t('hours.taxRow'), '', '', '', -tax]);
  styleRow(ri, [sDataLeft, sDataRight, sDataLeft, sDataRight, sDataRight]);
  ri++;

  rows.push([t('hours.netTotal'), '', '', '', grandTotalEarning - tax]);
  styleRow(ri, [sGrandLeft, sGrandRight, sGrandLeft, sGrandRight, sGrandRight]);

  // ── Build sheet ─────────────────────────────────────────────────────────────
  const ws = XLSXStyle.utils.aoa_to_sheet(rows);

  for (const { r, c, s } of pending) applyStyle(ws, r, c, s);

  ws['!merges'] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: COLS - 1 } }];
  ws['!cols'] = [{ wch: 24 }, { wch: 26 }, { wch: 16 }, { wch: 14 }, { wch: 22 }];

  const wb = XLSXStyle.utils.book_new();
  XLSXStyle.utils.book_append_sheet(wb, ws, 'Rekap');
  XLSXStyle.writeFile(wb, `XuYuan_${cycle.label.replace(/[^a-zA-Z0-9]/g, '_')}.xlsx`);
}

function sessionEarning(s: LessonSession, student: Student | undefined): number {
  const mins = durationMinutes(s);
  const rate = student?.xuYuanType === 'semi-group' ? RATE_SEMI_GROUP : RATE_PRIVATE;
  const lessonFee = (mins / 60) * rate;
  const worksheetFee = (s.worksheetPages ?? 0) * WORKSHEET_PRICE;
  return Math.round(lessonFee + worksheetFee);
}

// ─── Types ────────────────────────────────────────────────────────────────────

interface SessionRow {
  session: LessonSession;
  minutes: number;
  earning: number;
}

interface StudentGroup {
  student: Student | undefined;
  rows: SessionRow[];
  minutes: number;
  earning: number;
}

interface CycleEntry {
  key: string;
  label: string;
  isCurrent: boolean;
  totalSessions: number;
  totalMinutes: number;
  totalEarning: number;
  studentGroups: StudentGroup[];
}

// ─── Page ─────────────────────────────────────────────────────────────────────

export default function Hours() {
  const { data } = useApp();
  const { t, locale, lang } = useLang();
  const [cycleIndex, setCycleIndex] = useState(0); // 0 = siklus terbaru

  const xuYuanStudents = data.students.filter(s => s.group === 'xuyuan');
  const xuYuanIds = new Set(xuYuanStudents.map(s => s.id));

  const completedSessions = data.sessions.filter(
    s => xuYuanIds.has(s.studentId) && s.status === 'completed'
  );

  const cycleMap = new Map<string, LessonSession[]>();
  for (const s of completedSessions) {
    const key = cycleStart(s.date);
    if (!cycleMap.has(key)) cycleMap.set(key, []);
    cycleMap.get(key)!.push(s);
  }

  const thisCycle = currentCycleKey();

  const cycles: CycleEntry[] = [...cycleMap.entries()]
    .sort((a, b) => b[0].localeCompare(a[0]))
    .map(([key, sessions]) => {
      // Group by student
      const studentMap = new Map<string, LessonSession[]>();
      for (const s of sessions) {
        if (!studentMap.has(s.studentId)) studentMap.set(s.studentId, []);
        studentMap.get(s.studentId)!.push(s);
      }

      const studentGroups: StudentGroup[] = [...studentMap.entries()]
        .map(([studentId, ss]) => {
          const student = data.students.find(st => st.id === studentId);
          const rows: SessionRow[] = ss
            .sort((a, b) => a.date.localeCompare(b.date) || a.startTime.localeCompare(b.startTime))
            .map(s => ({ session: s, minutes: durationMinutes(s), earning: sessionEarning(s, student) }));
          return {
            student,
            rows,
            minutes: rows.reduce((sum, r) => sum + r.minutes, 0),
            earning: rows.reduce((sum, r) => sum + r.earning, 0),
          };
        })
        .sort((a, b) => (a.student?.name ?? '').localeCompare(b.student?.name ?? ''));

      return {
        key,
        label: cycleLabel(key, locale),
        isCurrent: key === thisCycle,
        totalSessions: sessions.length,
        totalMinutes: sessions.reduce((sum, s) => sum + durationMinutes(s), 0),
        totalEarning: studentGroups.reduce((sum, g) => sum + g.earning, 0),
        studentGroups,
      };
    });

  if (!cycleMap.has(thisCycle)) {
    cycles.unshift({
      key: thisCycle,
      label: cycleLabel(thisCycle, locale),
      isCurrent: true,
      totalSessions: 0,
      totalMinutes: 0,
      totalEarning: 0,
      studentGroups: [],
    });
  }

  const cycle = cycles[cycleIndex] ?? cycles[0];

  return (
    <div className="max-w-2xl mx-auto space-y-5">
      <div>
        <h1 className="text-2xl font-bold text-gray-900 dark:text-white">{t('hours.title')}</h1>
        <p className="text-sm text-gray-400 dark:text-gray-500 mt-0.5">{t('hours.subtitle')}</p>
      </div>

      {cycles.length === 0 && (
        <div className="bg-white dark:bg-gray-800 rounded-xl border border-gray-200 dark:border-gray-700 p-10 text-center text-gray-400 dark:text-gray-500 text-sm">
          {t('hours.empty')}
        </div>
      )}

      {cycle && (
        <>
          {/* Cycle navigator */}
          <div className="flex items-center gap-3">
            <button
              onClick={() => setCycleIndex(i => Math.min(i + 1, cycles.length - 1))}
              disabled={cycleIndex >= cycles.length - 1}
              className="p-1.5 rounded-lg border border-gray-300 dark:border-gray-600 text-gray-500 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-gray-700 disabled:opacity-30 disabled:cursor-not-allowed"
            >
              <ChevronLeft size={16} />
            </button>
            <span className="font-semibold text-gray-900 dark:text-white min-w-48 text-center">
              {cycle.label}
              {cycle.isCurrent && (
                <span className="ml-2 text-xs font-medium text-indigo-600 dark:text-indigo-400 bg-indigo-50 dark:bg-indigo-900/30 px-2 py-0.5 rounded-full">{t('common.running')}</span>
              )}
            </span>
            <button
              onClick={() => setCycleIndex(i => Math.max(i - 1, 0))}
              disabled={cycleIndex === 0}
              className="p-1.5 rounded-lg border border-gray-300 dark:border-gray-600 text-gray-500 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-gray-700 disabled:opacity-30 disabled:cursor-not-allowed"
            >
              <ChevronRight size={16} />
            </button>
          </div>

          <div
            className={`rounded-xl border overflow-hidden ${
              cycle.isCurrent ? 'border-indigo-300 dark:border-indigo-600' : 'border-gray-200 dark:border-gray-700'
            }`}
          >
          {/* Cycle header */}
          <div className={`px-5 py-4 ${cycle.isCurrent ? 'bg-indigo-600 text-white' : 'bg-white dark:bg-gray-800'}`}>
            <div className="flex items-start justify-between">
              <div className={`text-sm ${cycle.isCurrent ? 'text-indigo-200' : 'text-gray-500 dark:text-gray-400'}`}>
                {t('hours.sessionsDur', { n: cycle.totalSessions, dur: formatDuration(cycle.totalMinutes + (cycle.key === ADJ_CYCLE_KEY ? ADJ_MINUTES : 0), lang) })}
              </div>
              {cycle.studentGroups.length > 0 && (
                <button
                  onClick={() => exportCycleToExcel(cycle, data.worksheets, t, locale, xuYuanStudents)}
                  className={`flex items-center gap-1.5 text-xs px-2.5 py-1.5 rounded-lg border transition-colors ${
                    cycle.isCurrent
                      ? 'border-white/30 text-white hover:bg-white/10'
                      : 'border-gray-300 dark:border-gray-600 text-gray-600 dark:text-gray-400 hover:bg-gray-50 dark:hover:bg-gray-700'
                  }`}
                >
                  <Download size={13} /> Excel
                </button>
              )}
            </div>
          </div>

          {/* Per-student breakdown */}
          {cycle.studentGroups.length > 0 && (
            <div className="divide-y divide-gray-100 dark:divide-gray-700">
              {cycle.studentGroups.map(({ student, rows, minutes: stuMins }) => (
                <div key={student?.id ?? 'unknown'} className="px-5 py-4 bg-white dark:bg-gray-800">
                  {/* Student header */}
                  <div className="flex items-center gap-2 mb-2">
                    <span className="flex-1 text-sm font-semibold text-gray-800 dark:text-gray-200">{student?.name ?? '—'}</span>
                    {student?.xuYuanType === 'semi-group' && (
                      <span className="text-xs bg-purple-100 dark:bg-purple-900/30 text-purple-600 dark:text-purple-400 px-1.5 py-0.5 rounded">semi</span>
                    )}
                    <span className="text-xs text-gray-400 dark:text-gray-500 tabular-nums">{t('hours.sessionsDur', { n: rows.length, dur: formatDuration(stuMins, lang) })}</span>
                  </div>
                  {/* Session list */}
                  <div className="space-y-1 pl-2 border-l-2 border-gray-100 dark:border-gray-700">
                    {rows.map(({ session: s, minutes: sMins }) => (
                      <div key={s.id} className="flex items-center gap-2 text-xs text-gray-500 dark:text-gray-400">
                        <span className="w-16 flex-shrink-0 tabular-nums">{format(parseISO(s.date), 'd MMM', { locale })}</span>
                        <span className="w-24 flex-shrink-0 tabular-nums">{s.startTime}–{s.endTime}</span>
                        <span className="flex-1 text-gray-400 dark:text-gray-500 tabular-nums">{formatDuration(sMins, lang)}</span>
                        {(s.worksheetPages ?? 0) > 0 && (
                          <span className="flex items-center gap-0.5 text-amber-600 dark:text-amber-400">
                            <FileText size={11} /> {t('ws.pagesUnit', { n: s.worksheetPages ?? 0 })}
                          </span>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}

          {cycle.studentGroups.length === 0 && (
            <div className="px-5 py-4 bg-white dark:bg-gray-800 text-sm text-gray-400 dark:text-gray-500 text-center">
              {t('hours.emptyCycle')}
            </div>
          )}

          {cycle.key === ADJ_CYCLE_KEY && (
            <div className="px-5 py-3 bg-amber-50 dark:bg-amber-900/10 border-t border-amber-100 dark:border-amber-800/30">
              <div className="flex items-center gap-2 text-xs text-amber-700 dark:text-amber-400">
                <span className="flex-1 italic">{t('hours.adjMay')}</span>
                <span className="tabular-nums font-medium">{formatDuration(ADJ_MINUTES, lang)}</span>
              </div>
            </div>
          )}
          </div>
        </>
      )}
    </div>
  );
}
