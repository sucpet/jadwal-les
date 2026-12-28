import React, { useState, useRef, useCallback } from 'react';
import { useParams, Link } from 'react-router-dom';
import { format, parseISO, subMonths } from 'date-fns';
import { ArrowLeft, Download, X } from 'lucide-react';
import MonthSelector from '../components/MonthSelector';
import type { Locale } from 'date-fns';
import { toPng } from 'html-to-image';
import { useApp } from '../store/AppContext';
import { useLang } from '../store/LanguageContext';
import { formatCurrency, formatDate, effectiveHonor, effectiveRate } from '../utils/helpers';
import { durationMinutes, formatDuration, xuYuanTax } from '../utils/xuyuan';
import type { LessonSession, Teacher as TeacherType } from '../types';

const RATE_PRIVATE    = 100_000;
const RATE_SEMI_GROUP = 135_000;
const WORKSHEET_PRICE =  20_000;

// Penyesuaian manual: 6,5 jam private + 0,5 jam semi-group di Mei yang tidak tercatat (siklus Jun 2026)
const XUYUAN_ADJ_2026_06 = Math.round(6.5 * RATE_PRIVATE + 0.5 * RATE_SEMI_GROUP); // 717_500

export default function FinanceDetail() {
  const { teacherId } = useParams<{ teacherId: string }>();
  const { data } = useApp();
  const { t, locale, lang } = useLang();
  const [month, setMonth] = useState(() => {
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth(), 1);
  });
  // Hook harus sebelum early return (owner / teacher tidak ada) — pindah guru tanpa remount bikin crash
  const [showReceipt, setShowReceipt] = useState(false);

  const monthStr = format(month, 'yyyy-MM');
  const teacher = data.teachers.find(t => t.id === teacherId);

  if (!teacher) {
    return (
      <div className="max-w-2xl mx-auto">
        <p className="text-gray-400 dark:text-gray-500">{t('fd.notFound')}</p>
        <Link to="/finance" className="text-indigo-600 dark:text-indigo-400 text-sm hover:underline">
          {t('fd.back')}
        </Link>
      </div>
    );
  }

  // XuYuan pakai siklus 26 bulan lalu – 25 bulan ini
  const prevMonthStr = format(subMonths(month, 1), 'yyyy-MM');
  const xyCycleStart = `${prevMonthStr}-26`;
  const xyCycleEnd   = `${monthStr}-25`;

  const xuyuanSessions = data.sessions.filter(s =>
    s.teacherId === teacher.id &&
    s.date >= xyCycleStart && s.date <= xyCycleEnd &&
    s.status === 'completed'
  );
  const monthSessions = data.sessions.filter(s =>
    s.teacherId === teacher.id &&
    s.date.startsWith(monthStr) &&
    s.status === 'completed'
  );
  // Untuk murid postpaid: sesi selesai + terjadwal bulan ini (scheduled ikut dihitung)
  const monthSessionsAll = data.sessions.filter(s =>
    s.teacherId === teacher.id &&
    s.date.startsWith(monthStr) &&
    (s.status === 'completed' || s.status === 'scheduled')
  );

  // ── Owner breakdown ──────────────────────────────────────────────────────────
  if (teacher.isOwner) {
    const ownerStudentIds = new Set(
      data.students.filter(s => s.teacherId === teacher.id).map(s => s.id)
    );

    // XuYuan per student — siklus 26–25
    const xuyuanStudents = data.students.filter(
      s => s.teacherId === teacher.id && s.group === 'xuyuan'
    );
    const xuyuanScheduledSessions = data.sessions.filter(s =>
      s.teacherId === teacher.id &&
      s.date >= xyCycleStart && s.date <= xyCycleEnd &&
      s.status === 'scheduled'
    );
    const xuyuanRows = xuyuanStudents.map(student => {
      const sessions = xuyuanSessions.filter(s => s.studentId === student.id);
      const scheduledSessions = xuyuanScheduledSessions.filter(s => s.studentId === student.id);
      const totalMins = sessions.reduce((sum, s) => sum + durationMinutes(s), 0);
      const scheduledMins = scheduledSessions.reduce((sum, s) => sum + durationMinutes(s), 0);
      const rate = student.xuYuanType === 'semi-group' ? RATE_SEMI_GROUP : RATE_PRIVATE;
      const income = Math.round(totalMins / 60 * rate);
      const scheduledIncome = Math.round(scheduledMins / 60 * rate);
      return { student, sessions, totalMins, income, scheduledIncome, scheduledMins };
    }).filter(r => r.sessions.length > 0 || r.scheduledMins > 0);

    // Worksheet per student — ikut siklus XuYuan
    const worksheetRows = data.students
      .filter(s => ownerStudentIds.has(s.id))
      .map(student => {
        const pages = data.worksheets
          .filter(w => w.date >= xyCycleStart && w.date <= xyCycleEnd && w.studentId === student.id)
          .reduce((sum, w) => sum + w.pages, 0);
        return { student, pages, income: pages * WORKSHEET_PRICE };
      })
      .filter(r => r.pages > 0);

    // Non-XuYuan students: split by billing type
    const nonXuYuanStudents = data.students.filter(
      s => s.teacherId === teacher.id && s.group !== 'xuyuan'
    );

    // Prepaid: packages starting this month
    type PrepaidRow = { student: typeof nonXuYuanStudents[0]; packagePrice: number; totalSessions: number; startDate: string };
    const prepaidRows: PrepaidRow[] = [];
    nonXuYuanStudents.forEach(student => {
      if (student.billingType !== 'package' || student.deferredPayment) return;
      data.packages
        .filter(p => p.studentId === student.id && p.startDate.startsWith(monthStr))
        .forEach(pkg => {
          prepaidRows.push({
            student,
            packagePrice: pkg.packagePrice ?? pkg.totalSessions * pkg.pricePerSession,
            totalSessions: pkg.totalSessions,
            startDate: pkg.startDate,
          });
        });
    });

    // Postpaid: per-session selesai + terjadwal bulan ini (scheduled ikut dihitung)
    const postpaidRows = nonXuYuanStudents
      .filter(s => s.billingType === 'per-session' && !s.deferredPayment)
      .map(student => {
        const sessions = monthSessionsAll.filter(s => s.studentId === student.id);
        const income = sessions.reduce(
          (sum, s) => sum + (s.rateSnapshot ?? effectiveRate(student, s.date, data.sessions)), 0
        );
        return { student, sessions, income };
      })
      .filter(r => r.sessions.length > 0);

    // Dibayar lembaga: pembayaran diterima bulan ini (flatten per pembayaran)
    const paymentRows = nonXuYuanStudents
      .filter(s => s.deferredPayment)
      .flatMap(student =>
        data.payments
          .filter(p => p.studentId === student.id && p.date.startsWith(monthStr))
          .map(p => ({ student, payment: p }))
      )
      .sort((a, b) => a.payment.date.localeCompare(b.payment.date));

    const xuyuanAdj     = monthStr === '2026-06' ? XUYUAN_ADJ_2026_06 : 0;
    // Total akhir XuYuan (jam + worksheet) dipotong PPh 21: (bruto / 2) × 5%. Angka utama = bersih.
    const grossXuYuan          = xuyuanRows.reduce((s, r) => s + r.income, 0) + xuyuanAdj;
    const grossWorksheet       = worksheetRows.reduce((s, r) => s + r.income, 0);
    const taxXuYuan            = xuYuanTax(grossXuYuan);
    const taxWorksheet         = xuYuanTax(grossXuYuan + grossWorksheet) - taxXuYuan;
    const totalXuYuan          = grossXuYuan - taxXuYuan;
    const totalWorksheet       = grossWorksheet - taxWorksheet;
    const grossXuYuanScheduled = xuyuanRows.reduce((s, r) => s + r.scheduledIncome, 0);
    const grossXuYuanForecast  = grossXuYuan + grossXuYuanScheduled + grossWorksheet;
    const totalXuYuanForecast  = grossXuYuanForecast - xuYuanTax(grossXuYuanForecast);
    const totalXuYuanScheduled = totalXuYuanForecast - totalXuYuan - totalWorksheet;
    const totalPrepaid  = prepaidRows.reduce((s, r) => s + r.packagePrice, 0);
    const totalPostpaid = postpaidRows.reduce((s, r) => s + r.income, 0);
    const totalPayments = paymentRows.reduce((s, r) => s + r.payment.amount, 0);

    // Margin dari laoshi: selisih rate murid - honor laoshi per sesi → pendapatan owner
    const nonOwnerTeachers = data.teachers.filter(t => !t.isOwner);
    type MarginStudentRow = {
      student: typeof data.students[0];
      completedSessions: typeof data.sessions;
      scheduledSessions: typeof data.sessions;
      rate: number; honor: number; margin: number;
      scheduledRate: number; scheduledHonor: number; scheduledMargin: number;
    };
    type MarginLaoshiRow = { teacher: TeacherType; rows: MarginStudentRow[]; total: number; scheduledTotal: number };
    const laoshiMarginRows: MarginLaoshiRow[] = nonOwnerTeachers.flatMap(laoshi => {
      const rows: MarginStudentRow[] = data.students
        .filter(st => st.teacherId === laoshi.id)
        .flatMap(student => {
          const completedSessions = data.sessions.filter(s =>
            s.studentId === student.id && s.date.startsWith(monthStr) && s.status === 'completed'
          );
          const scheduledSessions = data.sessions.filter(s =>
            s.studentId === student.id && s.date.startsWith(monthStr) && s.status === 'scheduled'
          );
          if (!completedSessions.length && !scheduledSessions.length) return [];
          const rate          = completedSessions.reduce((sum, s) => sum + (s.rateSnapshot  ?? effectiveRate(student, s.date, data.sessions)), 0);
          const honor         = completedSessions.reduce((sum, s) => sum + (s.honorSnapshot ?? effectiveHonor(laoshi, s.date)), 0);
          const scheduledRate  = scheduledSessions.reduce((sum, s) => sum + (s.rateSnapshot  ?? effectiveRate(student, s.date, data.sessions)), 0);
          const scheduledHonor = scheduledSessions.reduce((sum, s) => sum + (s.honorSnapshot ?? effectiveHonor(laoshi, s.date)), 0);
          return [{ student, completedSessions, scheduledSessions, rate, honor, margin: rate - honor, scheduledRate, scheduledHonor, scheduledMargin: scheduledRate - scheduledHonor }];
        });
      if (!rows.length) return [];
      return [{ teacher: laoshi, rows, total: rows.reduce((sum, r) => sum + r.margin, 0), scheduledTotal: rows.reduce((sum, r) => sum + r.scheduledMargin, 0) }];
    });
    const totalLaoshiMargin          = laoshiMarginRows.reduce((sum, r) => sum + r.total, 0);
    const totalLaoshiMarginScheduled = laoshiMarginRows.reduce((sum, r) => sum + r.scheduledTotal, 0);
    const totalLaoshiMarginForecast  = totalLaoshiMargin + totalLaoshiMarginScheduled;

    const grandTotal         = totalXuYuan + totalWorksheet + totalPrepaid + totalPostpaid + totalPayments + totalLaoshiMargin;
    // totalXuYuanForecast sudah termasuk worksheet — jangan ditambah lagi
    const grandTotalForecast = totalXuYuanForecast + totalPrepaid + totalPostpaid + totalPayments + totalLaoshiMarginForecast;

    return (
      <div className="max-w-2xl mx-auto space-y-6">
        <div className="flex items-center gap-3">
          <Link to="/finance" className="p-1.5 rounded-lg border border-gray-300 dark:border-gray-600 text-gray-500 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-gray-700">
            <ArrowLeft size={16} />
          </Link>
          <div className="flex items-center gap-2">
            <div className="w-3 h-3 rounded-full flex-shrink-0" style={{ background: teacher.color }} />
            <h1 className="text-xl font-bold text-gray-900 dark:text-white">{teacher.name}</h1>
          </div>
        </div>

        <MonthSelector month={month} onChange={setMonth} />

        {/* XuYuan sessions table — only when there is session data */}
        {xuyuanRows.length > 0 && (
          <Section title={t('fin.sectionXuYuan')} total={totalXuYuan}>
            <div className="overflow-x-auto"><table className="w-full text-sm">
              <thead>
                <tr className="text-xs text-gray-400 dark:text-gray-500 border-b border-gray-100 dark:border-gray-700">
                  <th className="text-left pb-2 font-medium">{t('fin.colStudent')}</th>
                  <th className="text-right pb-2 font-medium">{t('fin.colSessions')}</th>
                  <th className="text-right pb-2 font-medium">{t('fin.colDuration')}</th>
                  <th className="text-right pb-2 font-medium">{t('fin.colIncome')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-50 dark:divide-gray-700/50">
                {xuyuanRows.map(({ student, sessions, totalMins, income, scheduledIncome, scheduledMins }) => (
                  <tr key={student.id}>
                    <td className="py-2 text-gray-800 dark:text-gray-200">{student.name}</td>
                    <td className="py-2 text-right tabular-nums text-gray-500 dark:text-gray-400">{sessions.length}</td>
                    <td className="py-2 text-right tabular-nums text-gray-500 dark:text-gray-400">
                      {formatDuration(totalMins, lang)}
                      {scheduledMins > 0 && (
                        <span className="ml-1 text-blue-400">+{formatDuration(scheduledMins, lang)}</span>
                      )}
                    </td>
                    <td className="py-2 text-right tabular-nums font-medium text-gray-900 dark:text-white">
                      {formatCurrency(income)}
                      {scheduledIncome > 0 && (
                        <span className="ml-1 text-blue-400 font-normal text-xs">+{formatCurrency(scheduledIncome)}</span>
                      )}
                    </td>
                  </tr>
                ))}
                {xuyuanAdj > 0 && (
                  <tr>
                    <td className="py-2 text-gray-400 dark:text-gray-500 italic">{t('fd.adjMayShort')}</td>
                    <td className="py-2 text-right text-gray-400 dark:text-gray-500">—</td>
                    <td className="py-2 text-right text-gray-400 dark:text-gray-500">{t('fd.adjDur7')}</td>
                    <td className="py-2 text-right tabular-nums font-medium text-gray-900 dark:text-white">{formatCurrency(xuyuanAdj)}</td>
                  </tr>
                )}
              </tbody>
              <tfoot className="border-t border-gray-100 dark:border-gray-700">
                <tr>
                  <td colSpan={3} className="pt-2 text-xs text-gray-400 dark:text-gray-500">{t('xy.gross')}</td>
                  <td className="pt-2 text-right tabular-nums text-xs text-gray-500 dark:text-gray-400">{formatCurrency(grossXuYuan)}</td>
                </tr>
                <tr>
                  <td colSpan={3} className="py-0.5 text-xs text-gray-400 dark:text-gray-500">{t('xy.tax')}</td>
                  <td className="py-0.5 text-right tabular-nums text-xs text-red-500 dark:text-red-400">−{formatCurrency(taxXuYuan)}</td>
                </tr>
                <tr>
                  <td colSpan={3} className="pt-1 text-sm font-semibold text-gray-800 dark:text-gray-200">{t('xy.net')}</td>
                  <td className="pt-1 text-right tabular-nums text-sm font-bold text-gray-900 dark:text-white">{formatCurrency(totalXuYuan)}</td>
                </tr>
              </tfoot>
            </table></div>
          </Section>
        )}

        {/* Worksheet — directly below XuYuan hours */}
        {worksheetRows.length > 0 && (
          <Section title={t('fin.rowWorksheet')} total={totalWorksheet}>
            <div className="overflow-x-auto"><table className="w-full text-sm">
              <thead>
                <tr className="text-xs text-gray-400 dark:text-gray-500 border-b border-gray-100 dark:border-gray-700">
                  <th className="text-left pb-2 font-medium">{t('fin.colStudent')}</th>
                  <th className="text-right pb-2 font-medium">{t('fin.colPages')}</th>
                  <th className="text-right pb-2 font-medium">{t('fin.colIncome')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-50 dark:divide-gray-700/50">
                {worksheetRows.map(({ student, pages, income }) => (
                  <tr key={student.id}>
                    <td className="py-2 text-gray-800 dark:text-gray-200">{student.name}</td>
                    <td className="py-2 text-right tabular-nums text-gray-500 dark:text-gray-400">{pages}</td>
                    <td className="py-2 text-right tabular-nums font-medium text-gray-900 dark:text-white">{formatCurrency(income)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot className="border-t border-gray-100 dark:border-gray-700">
                <tr>
                  <td colSpan={2} className="pt-2 text-xs text-gray-400 dark:text-gray-500">{t('xy.gross')}</td>
                  <td className="pt-2 text-right tabular-nums text-xs text-gray-500 dark:text-gray-400">{formatCurrency(grossWorksheet)}</td>
                </tr>
                <tr>
                  <td colSpan={2} className="py-0.5 text-xs text-gray-400 dark:text-gray-500">{t('xy.tax')}</td>
                  <td className="py-0.5 text-right tabular-nums text-xs text-red-500 dark:text-red-400">−{formatCurrency(taxWorksheet)}</td>
                </tr>
                <tr>
                  <td colSpan={2} className="pt-1 text-sm font-semibold text-gray-800 dark:text-gray-200">{t('xy.net')}</td>
                  <td className="pt-1 text-right tabular-nums text-sm font-bold text-gray-900 dark:text-white">{formatCurrency(totalWorksheet)}</td>
                </tr>
              </tfoot>
            </table></div>
          </Section>
        )}

        {/* XuYuan forecast — always shown when owner has XuYuan students */}
        {xuyuanStudents.length > 0 && (
          <div className="bg-white dark:bg-gray-800 rounded-xl border border-gray-200 dark:border-gray-700 px-5 py-4">
            <p className="text-xs font-semibold text-gray-500 dark:text-gray-400 mb-3">{t('fd.forecastTitle')}</p>
            <div className="flex items-start gap-4 justify-between">
              <div className="space-y-1">
                <p className="text-sm text-gray-500 dark:text-gray-400">
                  {t('fd.forecastRealized')}&nbsp;
                  <span className="font-semibold text-gray-900 dark:text-white">{formatCurrency(totalXuYuan)}</span>
                </p>
                {totalWorksheet > 0 && (
                  <p className="text-sm text-gray-500 dark:text-gray-400">
                    {t('fin.rowWorksheet')}&nbsp;
                    <span className="font-semibold text-gray-900 dark:text-white">+{formatCurrency(totalWorksheet)}</span>
                  </p>
                )}
                {totalXuYuanScheduled > 0 && (
                  <p className="text-sm text-gray-500 dark:text-gray-400">
                    {t('fd.forecastScheduled')}&nbsp;
                    <span className="font-semibold text-blue-600 dark:text-blue-400">+{formatCurrency(totalXuYuanScheduled)}</span>
                  </p>
                )}
                <p className="text-[11px] text-gray-400 dark:text-gray-500 pt-1">
                  {t('fd.forecastCycle', { start: format(parseISO(xyCycleStart), 'd MMM'), end: format(parseISO(xyCycleEnd), 'd MMM yyyy') })}
                </p>
              </div>
              <div className="text-right">
                <p className="text-[11px] text-gray-400 dark:text-gray-500 mb-0.5">{t('fd.forecastProjected')}</p>
                <p className="text-2xl font-bold tabular-nums text-blue-600 dark:text-blue-400">{formatCurrency(totalXuYuanForecast)}</p>
                {grossXuYuanForecast > totalXuYuanForecast && (
                  <div className="mt-1 space-y-0.5 text-[11px] tabular-nums text-gray-400 dark:text-gray-500">
                    <p>{t('xy.gross')} {formatCurrency(grossXuYuanForecast)}</p>
                    <p>{t('xy.tax')} <span className="text-red-500 dark:text-red-400">−{formatCurrency(grossXuYuanForecast - totalXuYuanForecast)}</span></p>
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {/* Prepaid packages */}
        {prepaidRows.length > 0 && (
          <Section title={t('fd.sectionPrepaid')} total={totalPrepaid}>
            <div className="overflow-x-auto"><table className="w-full text-sm">
              <thead>
                <tr className="text-xs text-gray-400 dark:text-gray-500 border-b border-gray-100 dark:border-gray-700">
                  <th className="text-left pb-2 font-medium">{t('fin.colStudent')}</th>
                  <th className="text-right pb-2 font-medium">{t('fin.colSessions')}</th>
                  <th className="text-right pb-2 font-medium">{t('fin.colPackagePrice')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-50 dark:divide-gray-700/50">
                {prepaidRows.map((r, i) => (
                  <tr key={i}>
                    <td className="py-2 text-gray-800 dark:text-gray-200">
                      {r.student.name}
                      <span className="ml-1.5 text-xs text-gray-400 dark:text-gray-500">{formatDate(r.startDate, 'd MMM')}</span>
                    </td>
                    <td className="py-2 text-right tabular-nums text-gray-500 dark:text-gray-400">{r.totalSessions}</td>
                    <td className="py-2 text-right tabular-nums font-medium text-gray-900 dark:text-white">{formatCurrency(r.packagePrice)}</td>
                  </tr>
                ))}
              </tbody>
            </table></div>
          </Section>
        )}

        {/* Postpaid */}
        {postpaidRows.length > 0 && (
          <Section title={t('fd.sectionPostpaid')} total={totalPostpaid}>
            <div className="overflow-x-auto"><table className="w-full text-sm">
              <thead>
                <tr className="text-xs text-gray-400 dark:text-gray-500 border-b border-gray-100 dark:border-gray-700">
                  <th className="text-left pb-2 font-medium">{t('fin.colStudent')}</th>
                  <th className="text-right pb-2 font-medium">{t('fin.colSessions')}</th>
                  <th className="text-right pb-2 font-medium">{t('fin.colIncome')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-50 dark:divide-gray-700/50">
                {postpaidRows.map(({ student, sessions, income }) => (
                  <tr key={student.id}>
                    <td className="py-2 text-gray-800 dark:text-gray-200 align-top">
                      {student.name}
                      <SessionDates sessions={sessions} locale={locale} />
                    </td>
                    <td className="py-2 text-right tabular-nums text-gray-500 dark:text-gray-400 align-top">{sessions.length}</td>
                    <td className="py-2 text-right tabular-nums font-medium text-gray-900 dark:text-white align-top">{formatCurrency(income)}</td>
                  </tr>
                ))}
              </tbody>
            </table></div>
          </Section>
        )}

        {/* Dibayar lembaga */}
        {paymentRows.length > 0 && (
          <Section title={t('fd.sectionPayments')} total={totalPayments}>
            <div className="overflow-x-auto"><table className="w-full text-sm">
              <thead>
                <tr className="text-xs text-gray-400 dark:text-gray-500 border-b border-gray-100 dark:border-gray-700">
                  <th className="text-left pb-2 font-medium">{t('fin.colStudent')}</th>
                  <th className="text-left pb-2 font-medium">{t('common.date')}</th>
                  <th className="text-left pb-2 font-medium">{t('fin.colNote')}</th>
                  <th className="text-right pb-2 font-medium">{t('fin.colIncome')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-50 dark:divide-gray-700/50">
                {paymentRows.map(({ student, payment }) => (
                  <tr key={payment.id}>
                    <td className="py-2 text-gray-800 dark:text-gray-200">{student.name}</td>
                    <td className="py-2 text-gray-500 dark:text-gray-400 tabular-nums">{formatDate(payment.date, 'd MMM', locale)}</td>
                    <td className="py-2 text-gray-400 dark:text-gray-500 text-xs italic">{payment.note ?? ''}</td>
                    <td className="py-2 text-right tabular-nums font-medium text-gray-900 dark:text-white">{formatCurrency(payment.amount)}</td>
                  </tr>
                ))}
              </tbody>
            </table></div>
          </Section>
        )}

        {/* Margin laoshi — selisih rate murid vs honor laoshi */}
        {laoshiMarginRows.length > 0 && (
          <Section title={t('fd.sectionMargin')} total={totalLaoshiMargin}>
            <div className="overflow-x-auto"><table className="w-full text-sm">
              <thead>
                <tr className="text-xs text-gray-400 dark:text-gray-500 border-b border-gray-100 dark:border-gray-700">
                  <th className="text-left pb-2 font-medium">{t('fin.colStudent')}</th>
                  <th className="text-right pb-2 font-medium">{t('fin.colSessions')}</th>
                  <th className="text-right pb-2 font-medium">{t('fd.marginCol')}</th>
                  <th className="text-right pb-2 font-medium">{t('fin.colIncome')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-50 dark:divide-gray-700/50">
                {laoshiMarginRows.map(({ teacher: laoshi, rows, total, scheduledTotal }) => (
                  <React.Fragment key={laoshi.id}>
                    <tr>
                      <td colSpan={4} className="pt-3 pb-1">
                        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-gray-500 dark:text-gray-400">
                          <span className="w-2 h-2 rounded-full inline-block" style={{ background: laoshi.color }} />
                          {laoshi.name}
                        </span>
                      </td>
                    </tr>
                    {rows.map(({ student, completedSessions, scheduledSessions, rate, honor, margin, scheduledRate, scheduledHonor, scheduledMargin }) => (
                      <tr key={student.id}>
                        <td className="py-2 pl-4 text-gray-700 dark:text-gray-300">{student.name}</td>
                        <td className="py-2 text-right tabular-nums text-gray-400 dark:text-gray-500">
                          {completedSessions.length}
                          {scheduledSessions.length > 0 && (
                            <span className="ml-1 text-blue-400">+{scheduledSessions.length}</span>
                          )}
                        </td>
                        <td className="py-2 text-right tabular-nums text-gray-400 dark:text-gray-500 text-xs">
                          {completedSessions.length > 0
                            ? `${formatCurrency(rate / completedSessions.length)}–${formatCurrency(honor / completedSessions.length)}`
                            : `${formatCurrency(scheduledRate / scheduledSessions.length)}–${formatCurrency(scheduledHonor / scheduledSessions.length)}`
                          }
                        </td>
                        <td className="py-2 text-right tabular-nums font-medium text-gray-900 dark:text-white">
                          {completedSessions.length > 0 ? formatCurrency(margin) : '—'}
                          {scheduledMargin > 0 && (
                            <span className="ml-1 text-blue-400 font-normal text-xs">+{formatCurrency(scheduledMargin)}</span>
                          )}
                        </td>
                      </tr>
                    ))}
                    <tr className="border-t border-gray-100 dark:border-gray-700">
                      <td colSpan={3} className="py-1.5 pl-4 text-xs text-gray-400 dark:text-gray-500">{t('fd.marginSubtotal', { name: laoshi.name })}</td>
                      <td className="py-1.5 text-right tabular-nums text-sm font-semibold text-gray-700 dark:text-gray-300">
                        {formatCurrency(total)}
                        {scheduledTotal > 0 && (
                          <span className="ml-1 text-blue-400 font-normal text-xs">+{formatCurrency(scheduledTotal)}</span>
                        )}
                      </td>
                    </tr>
                  </React.Fragment>
                ))}
              </tbody>
            </table></div>

            {/* Forecast block */}
            <div className="mt-3 pt-3 border-t border-gray-100 dark:border-gray-700 flex items-end justify-between">
              <div className="space-y-1">
                <p className="text-sm text-gray-500 dark:text-gray-400">
                  {t('fd.forecastRealized')}&nbsp;
                  <span className="font-semibold text-gray-900 dark:text-white">{formatCurrency(totalLaoshiMargin)}</span>
                </p>
                {totalLaoshiMarginScheduled > 0 && (
                  <p className="text-sm text-gray-500 dark:text-gray-400">
                    {t('fd.forecastScheduled')}&nbsp;
                    <span className="font-semibold text-blue-600 dark:text-blue-400">+{formatCurrency(totalLaoshiMarginScheduled)}</span>
                  </p>
                )}
              </div>
              <div className="text-right">
                <p className="text-[11px] text-gray-400 dark:text-gray-500 mb-0.5">{t('fd.forecastProjected')}</p>
                <p className="text-xl font-bold tabular-nums text-blue-600 dark:text-blue-400">{formatCurrency(totalLaoshiMarginForecast)}</p>
              </div>
            </div>
          </Section>
        )}

        {xuyuanRows.length === 0 && worksheetRows.length === 0 && prepaidRows.length === 0 && postpaidRows.length === 0 && paymentRows.length === 0 && laoshiMarginRows.length === 0 && (
          <div className="bg-white dark:bg-gray-800 rounded-xl border border-gray-200 dark:border-gray-700 p-10 text-center text-gray-400 dark:text-gray-500 text-sm">
            {t('fd.noIncome')}
          </div>
        )}

        {/* Grand total */}
        {grandTotal > 0 && (
          <div className="bg-white dark:bg-gray-800 rounded-xl border border-gray-200 dark:border-gray-700 px-5 py-4">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-gray-900 dark:text-white">
                {t('fin.total', { month: format(month, 'MMMM', { locale }) })}
              </span>
              <span className="text-xl font-bold tabular-nums text-amber-600 dark:text-amber-400">
                {formatCurrency(grandTotal)}
              </span>
            </div>
            {grandTotalForecast > grandTotal && (
              <div className="flex items-center justify-between mt-1.5 pt-1.5 border-t border-gray-100 dark:border-gray-700">
                <span className="text-xs text-gray-400 dark:text-gray-500">{t('fd.forecastProjected')}</span>
                <span className="text-sm font-bold tabular-nums text-blue-600 dark:text-blue-400">
                  {formatCurrency(grandTotalForecast)}
                </span>
              </div>
            )}
          </div>
        )}
      </div>
    );
  }

  // ── Non-owner breakdown ──────────────────────────────────────────────────────
  const honorOf = (sessions: typeof data.sessions) =>
    sessions.reduce((sum, s) => sum + (s.honorSnapshot ?? effectiveHonor(teacher, s.date)), 0);

  type HonorRow = { student: typeof data.students[0]; count: number; honor: number; deferred: boolean; sessions: LessonSession[]; postpaid: boolean };
  const studentRows: HonorRow[] = [];
  data.students.filter(s => s.teacherId === teacher.id && !s.deferredPayment).forEach(student => {
    // Postpaid: sesi selesai + terjadwal (scheduled ikut dihitung); lainnya hanya completed
    const postpaid = student.billingType === 'per-session';
    const pool = postpaid ? monthSessionsAll : monthSessions;
    const sessions = pool.filter(s => s.studentId === student.id);
    if (sessions.length) studentRows.push({ student, count: sessions.length, honor: honorOf(sessions), deferred: false, sessions, postpaid });
  });
  data.students.filter(s => s.teacherId === teacher.id && s.deferredPayment).forEach(student => {
    const pays = data.payments.filter(p => p.studentId === student.id).sort((a, b) => a.date.localeCompare(b.date));
    if (pays.length && pays[0].date.startsWith(monthStr)) {
      const sessions = data.sessions.filter(s => s.studentId === student.id && s.status === 'completed');
      studentRows.push({ student, count: sessions.length, honor: honorOf(sessions), deferred: true, sessions, postpaid: false });
    }
  });
  studentRows.sort((a, b) => b.honor - a.honor);

  const totalHonor = studentRows.reduce((sum, r) => sum + r.honor, 0);

  return (
    <div className="max-w-2xl mx-auto space-y-6">
      <div className="flex items-center gap-3">
        <Link to="/finance" className="p-1.5 rounded-lg border border-gray-300 dark:border-gray-600 text-gray-500 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-gray-700">
          <ArrowLeft size={16} />
        </Link>
        <div className="flex items-center gap-2">
          <div className="w-3 h-3 rounded-full flex-shrink-0" style={{ background: teacher.color }} />
          <h1 className="text-xl font-bold text-gray-900 dark:text-white">{teacher.name}</h1>
        </div>
      </div>

      <div className="flex items-center gap-3">
        <MonthSelector month={month} onChange={setMonth} />
        {studentRows.length > 0 && (
          <button
            onClick={() => setShowReceipt(true)}
            className="ml-auto flex items-center gap-1.5 px-3 py-1.5 text-sm font-medium rounded-lg bg-indigo-50 dark:bg-indigo-900/30 text-indigo-600 dark:text-indigo-400 hover:bg-indigo-100 dark:hover:bg-indigo-900/50"
          >
            <Download size={14} />
            Receipt
          </button>
        )}
      </div>

      <Section title={t('fd.sectionHonor')} total={totalHonor}>
        {studentRows.length === 0 ? (
          <p className="text-sm text-gray-400 dark:text-gray-500 py-2">{t('fin.noSessionMonth')}</p>
        ) : (
          <div className="overflow-x-auto"><table className="w-full text-sm">
            <thead>
              <tr className="text-xs text-gray-400 dark:text-gray-500 border-b border-gray-100 dark:border-gray-700">
                <th className="text-left pb-2 font-medium">{t('fin.colStudent')}</th>
                <th className="text-right pb-2 font-medium">{t('fin.colSessions')}</th>
                <th className="text-right pb-2 font-medium">{t('fin.colRate')}</th>
                <th className="text-right pb-2 font-medium">{t('fin.colPay')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-50 dark:divide-gray-700/50">
              {studentRows.map(({ student, count, honor, deferred, sessions, postpaid }) => (
                <tr key={student.id}>
                  <td className="py-2 text-gray-800 dark:text-gray-200 align-top">
                    {student.name}
                    {deferred && <span className="ml-1.5 text-[10px] px-1.5 py-0.5 rounded-full bg-emerald-100 dark:bg-emerald-900/40 text-emerald-700 dark:text-emerald-300">{t('pay.badge')}</span>}
                    {postpaid && <SessionDates sessions={sessions} locale={locale} />}
                  </td>
                  <td className="py-2 text-right tabular-nums text-gray-500 dark:text-gray-400 align-top">{count}</td>
                  <td className="py-2 text-right tabular-nums text-gray-500 dark:text-gray-400 align-top">{count > 0 ? formatCurrency(Math.round(honor / count)) : '—'}</td>
                  <td className="py-2 text-right tabular-nums font-medium text-gray-900 dark:text-white align-top">{formatCurrency(honor)}</td>
                </tr>
              ))}
            </tbody>
          </table></div>
        )}
      </Section>

      {showReceipt && (
        <ReceiptModal
          teacher={teacher}
          month={month}
          studentRows={studentRows}
          totalHonor={totalHonor}
          onClose={() => setShowReceipt(false)}
        />
      )}
    </div>
  );
}

// ── Receipt Modal ─────────────────────────────────────────────────────────────

type StudentRow = { student: { name: string; id: string }; count: number; honor: number };

function ReceiptModal({
  teacher, month, studentRows, totalHonor, onClose,
}: {
  teacher: TeacherType;
  month: Date;
  studentRows: StudentRow[];
  totalHonor: number;
  onClose: () => void;
}) {
  const receiptRef = useRef<HTMLDivElement>(null);
  const [downloading, setDownloading] = useState(false);

  const handleDownload = useCallback(async () => {
    if (!receiptRef.current) return;
    setDownloading(true);
    try {
      const dataUrl = await toPng(receiptRef.current, { pixelRatio: 2, backgroundColor: '#ffffff' });
      const a = document.createElement('a');
      a.href = dataUrl;
      a.download = `receipt-${teacher.name.replace(/\s+/g, '-')}-${format(month, 'yyyy-MM')}.png`;
      a.click();
    } finally {
      setDownloading(false);
    }
  }, [teacher, month]);

  const periodLabel = format(month, 'MMMM yyyy');
  const today = format(new Date(), 'd MMMM yyyy');
  const totalSessions = studentRows.reduce((s, r) => s + r.count, 0);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" onClick={onClose}>
      <div className="w-full max-w-sm space-y-3 max-h-[calc(100dvh-2rem)] overflow-y-auto overscroll-contain" onClick={e => e.stopPropagation()}>
        {/* Receipt card — always light, captured as image */}
        <div ref={receiptRef} className="bg-white rounded-2xl p-6 shadow-xl font-sans">
          {/* Header */}
          <div className="text-center border-b border-gray-200 pb-4 mb-4">
            <p className="text-xs tracking-widest text-gray-400 uppercase mb-1">WenWen_AiZhongWen</p>
            <h2 className="text-2xl font-bold tracking-tight text-gray-900">RECEIPT</h2>
            <p className="text-sm text-gray-500 mt-1">{periodLabel}</p>
          </div>

          {/* Teacher */}
          <div className="flex items-center gap-2 mb-4">
            <span className="w-2.5 h-2.5 rounded-full flex-shrink-0" style={{ background: teacher.color }} />
            <span className="font-semibold text-gray-900">{teacher.name}</span>
          </div>

          {/* Table */}
          <table className="w-full text-sm mb-4">
            <thead>
              <tr className="text-xs text-gray-400 border-b border-gray-100">
                <th className="text-left pb-2 font-medium">Student</th>
                <th className="text-right pb-2 font-medium">Sessions</th>
                <th className="text-right pb-2 font-medium">Rate</th>
                <th className="text-right pb-2 font-medium">Total</th>
              </tr>
            </thead>
            <tbody>
              {studentRows.map(({ student, count, honor }) => (
                <tr key={student.id} className="border-b border-gray-50">
                  <td className="py-2 text-gray-800">{student.name}</td>
                  <td className="py-2 text-right tabular-nums text-gray-500">{count}</td>
                  <td className="py-2 text-right tabular-nums text-gray-500">
                    {count > 0 ? formatCurrency(Math.round(honor / count)) : '—'}
                  </td>
                  <td className="py-2 text-right tabular-nums font-medium text-gray-900">{formatCurrency(honor)}</td>
                </tr>
              ))}
            </tbody>
          </table>

          {/* Totals */}
          <div className="border-t border-gray-200 pt-3 space-y-1">
            <div className="flex justify-between text-sm text-gray-500">
              <span>Total sessions</span>
              <span className="tabular-nums font-medium text-gray-700">{totalSessions}</span>
            </div>
            <div className="flex justify-between text-base font-bold text-gray-900">
              <span>Total</span>
              <span className="tabular-nums">{formatCurrency(totalHonor)}</span>
            </div>
          </div>

          {/* Footer */}
          <p className="text-[10px] text-gray-300 text-center mt-5">{today}</p>
        </div>

        {/* Actions */}
        <div className="flex gap-2">
          <button
            onClick={onClose}
            className="flex-1 flex items-center justify-center gap-2 py-2.5 rounded-xl border border-gray-600 bg-gray-900 text-gray-300 hover:bg-gray-800 text-sm"
          >
            <X size={14} /> Close
          </button>
          <button
            onClick={handleDownload}
            disabled={downloading}
            className="flex-1 flex items-center justify-center gap-2 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-medium disabled:opacity-60"
          >
            <Download size={14} /> {downloading ? 'Saving…' : 'Download'}
          </button>
        </div>
      </div>
    </div>
  );
}

// ── Helpers ──────────────────────────────────────────────────────────────────

// Chip tanggal sesi di bawah nama murid: abu-abu = selesai, biru = terjadwal
function SessionDates({ sessions, locale }: { sessions: LessonSession[]; locale: Locale }) {
  if (!sessions.length) return null;
  const sorted = [...sessions].sort((a, b) => a.date.localeCompare(b.date));
  return (
    <div className="flex flex-wrap gap-1 mt-1">
      {sorted.map(s => (
        <span key={s.id} className={`text-[10px] px-1.5 py-0.5 rounded ${
          s.status === 'scheduled'
            ? 'bg-blue-50 dark:bg-blue-900/30 text-blue-500 dark:text-blue-300 border border-blue-200 dark:border-blue-800'
            : 'bg-gray-100 dark:bg-gray-700 text-gray-500 dark:text-gray-300'
        }`}>
          {format(parseISO(s.date), 'd MMM', { locale })}
        </span>
      ))}
    </div>
  );
}

function Section({
  title, total, children,
}: {
  title: string;
  total: number;
  children: React.ReactNode;
}) {
  return (
    <div className="bg-white dark:bg-gray-800 rounded-xl border border-gray-200 dark:border-gray-700 p-5">
      <div className="flex items-center justify-between mb-4">
        <h2 className="text-sm font-semibold text-gray-700 dark:text-gray-300">{title}</h2>
        <span className="text-sm font-bold tabular-nums text-gray-900 dark:text-white">
          {formatCurrency(total)}
        </span>
      </div>
      {children}
    </div>
  );
}
