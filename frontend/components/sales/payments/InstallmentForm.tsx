'use client';
import { useEffect, useMemo, useState } from 'react';
import { Input } from '@/components/shared/ui/Input';
import { Button } from '@/components/shared/ui/Button';
import { formatMoney, formatShortDate } from '@/lib/formatters';
export interface InstallmentDraft { installmentNo: number; amount: number; dueDate: string; }
export function InstallmentForm({ due, onChange }: { due: number; onChange: (v: InstallmentDraft[]) => void }) {
  const [count, setCount] = useState('2');
  const [months, setMonths] = useState('1');
  const [baseTime, setBaseTime] = useState<number | null>(null);
  useEffect(() => {
    setBaseTime(Date.now());
  }, []);
  const n = Math.max(1, Math.min(60, Math.floor(Number(count) || 1)));
  const rows = useMemo(() => baseTime === null ? [] : Array.from({ length: n }, (_, i) => ({ installmentNo: i + 1, amount: Math.round((due / n) * 100) / 100, dueDate: new Date(baseTime + (i + 1) * Number(months || 1) * 30 * 86400000).toISOString() })), [baseTime, due, n, months]);
  return <div className="space-y-3 rounded-xl border p-3">
    <div className="grid grid-cols-2 gap-2">
      <label className="space-y-1 text-xs text-muted-foreground">
        <span>عدد الأقساط</span>
        <Input type="number" min="1" max="60" value={count} onChange={e => setCount(e.target.value)} placeholder="عدد الأقساط" />
      </label>
      <label className="space-y-1 text-xs text-muted-foreground">
        <span>كل كم شهر</span>
        <Input type="number" min="1" value={months} onChange={e => setMonths(e.target.value)} placeholder="كل كم شهر" />
      </label>
    </div>
    <div className="max-h-40 space-y-1 overflow-auto text-xs">
      {baseTime === null ? <p className="text-muted-foreground">جارٍ تجهيز جدول الأقساط…</p> : rows.map(r => <div key={r.installmentNo} className="flex justify-between rounded bg-muted/40 px-2 py-1">
        <span>قسط {r.installmentNo}</span>
        <span>{formatMoney(r.amount)} · {formatShortDate(r.dueDate)}</span>
      </div>)}
    </div>
    <Button type="button" size="sm" variant="outline" disabled={baseTime === null} onClick={() => onChange(rows)}>اعتماد جدول الأقساط</Button>
  </div>
}
