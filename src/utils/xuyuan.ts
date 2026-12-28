import { format, parseISO } from 'date-fns';
import { id as localeId } from 'date-fns/locale';
import type { Locale } from 'date-fns';
import type { LessonSession } from '../types';

export function xuYuanCycleStart(dateStr: string): string {
  const d = parseISO(dateStr);
  const day = d.getDate();
  const start = day >= 26
    ? new Date(d.getFullYear(), d.getMonth(), 26)
    : new Date(d.getFullYear(), d.getMonth() - 1, 26);
  return format(start, 'yyyy-MM-dd');
}

export function xuYuanCycleLabel(startKey: string, locale: Locale = localeId): string {
  const start = parseISO(startKey);
  const end = new Date(start.getFullYear(), start.getMonth() + 1, 25);
  return `${format(start, 'd MMM', { locale })} – ${format(end, 'd MMM yyyy', { locale })}`;
}

export function durationMinutes(s: LessonSession): number {
  const [sh, sm] = s.startTime.split(':').map(Number);
  const [eh, em] = s.endTime.split(':').map(Number);
  return (eh * 60 + em) - (sh * 60 + sm);
}

export function formatDuration(minutes: number, lang: 'id' | 'en' = 'id'): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  const hUnit = lang === 'en' ? (h === 1 ? 'hour' : 'hours') : 'jam';
  const mUnit = lang === 'en' ? (m === 1 ? 'minute' : 'minutes') : 'menit';
  if (h === 0) return `${m} ${mUnit}`;
  if (m === 0) return `${h} ${hUnit}`;
  return `${h} ${hUnit} ${m} ${mUnit}`;
}

export function formatRp(n: number): string {
  return 'Rp ' + n.toLocaleString('id-ID');
}

// Pajak PPh 21 bukan pegawai atas gaji jam mengajar XuYuan:
// DPP = 50% bruto, tarif 5% → (bruto / 2) × 5% (efektif 2,5%). Worksheet tidak dipotong.
export function xuYuanTax(gross: number): number {
  return Math.round((gross / 2) * 0.05);
}

export function xuYuanNet(gross: number): number {
  return gross - xuYuanTax(gross);
}
