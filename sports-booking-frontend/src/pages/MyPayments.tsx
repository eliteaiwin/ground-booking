import { useState, useEffect } from 'react';
import { SportTile } from '@/components/SportTile';
import { api } from '../services/api';
import { Card, CardContent } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { ArrowLeft, CreditCard } from 'lucide-react';
import { formatMoney, sumByCurrency } from '@/lib/currency';

interface Payment {
  id: number;
  game_id: number;
  game_title: string;
  guest_name?: string;
  sport_type: string;
  game_date: string;
  game_time: string;
  ground_name: string;
  amount: number;
  currency?: string;
  status: string;
  paid_at: string | null;
  paid_amount?: number;
  pending?: number;
  game_status?: string;
  refund_due?: boolean;
  refund_amount?: number;
  due_after_game?: boolean;
}

type SortKey = 'newest' | 'oldest' | 'ground' | 'weekday';
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const weekdayOf = (d: string) => new Date(`${d}T00:00:00`).getDay();
// Monday first, Sunday last.
const weekdayRank = (d: string) => (weekdayOf(d) + 6) % 7;

interface Props {
  onBack: () => void;
  onOpenGame?: (gameId: number) => void;
}

/** One label per row: Refund due / Refunded / Paid / Due after game / Pending (B13). */
function rowState(p: Payment): { label: string; tone: 'ok' | 'due' | 'later' | 'refund' } {
  if (p.refund_due && (p.refund_amount || 0) > 0) return { label: `Refund due ${formatMoney(Math.ceil((p.refund_amount || 0) - 0.001), p.currency)}`, tone: 'refund' };
  if (p.game_status === 'cancelled') return { label: 'Cancelled', tone: 'later' };
  if (p.status === 'paid') return { label: 'Paid', tone: 'ok' };
  if (p.due_after_game) return { label: 'Due after game', tone: 'later' };
  return { label: 'Pending', tone: 'due' };
}
const TONE = { ok: 'bg-success-soft text-primary', due: 'bg-danger-soft text-danger', later: 'bg-surface-2 text-muted', refund: 'bg-warning-soft text-warning' };

export default function MyPayments({ onBack, onOpenGame }: Props) {
  const [payments, setPayments] = useState<Payment[]>([]);
  const [loading, setLoading] = useState(true);
  const [unpaidOnly, setUnpaidOnly] = useState(false);
  const [sortBy, setSortBy] = useState<SortKey>('newest');

  useEffect(() => {
    api.myPayments().then(setPayments).finally(() => setLoading(false));
  }, []);

  const byCurrency = (list: Payment[], value: (p: Payment) => number = p => p.amount) => {
    const t = sumByCurrency(list, p => p.currency, value);
    return (t.length ? t : [['₹', 0] as [string, number]]).map(([c, n]) => formatMoney(n.toFixed(2), c)).join(' · ');
  };
  const totalPending = byCurrency(payments.filter(p => p.status === 'pending' && p.game_status !== 'cancelled' && !p.due_after_game));
  // What was actually paid, before any refund is settled (a refund due doesn't lower it).
  const totalPaid = byCurrency(payments.filter(p => (p.paid_amount ?? (p.status === 'paid' ? p.amount : 0)) > 0),
    p => p.paid_amount ?? p.amount);
  const byDate = (a: Payment, b: Payment) => `${a.game_date} ${a.game_time}`.localeCompare(`${b.game_date} ${b.game_time}`);
  const shown = payments.filter(p => !unpaidOnly || p.status !== 'paid').sort((a, b) => {
    if (sortBy === 'oldest') return byDate(a, b);
    if (sortBy === 'ground') return (a.ground_name || '').localeCompare(b.ground_name || '') || byDate(b, a);
    if (sortBy === 'weekday') return weekdayRank(a.game_date) - weekdayRank(b.game_date) || (a.game_time || '').localeCompare(b.game_time || '') || byDate(b, a);
    return byDate(b, a);
  });

  return (
    <div className="min-h-screen bg-bg">
      <header className="bg-hero text-on-hero">
        <div className="max-w-lg mx-auto px-4 py-3">
          <button onClick={onBack} className="flex items-center gap-1 text-sm mb-2 hover:underline">
            <ArrowLeft size={16} /> Back
          </button>
          <h1 className="text-xl font-bold">My Payments</h1>
        </div>
      </header>

      <div className="max-w-lg mx-auto px-4 py-4 space-y-4">
        {/* Summary Cards */}
        <div className="grid grid-cols-2 gap-3">
          <Card className="border-primary/30 bg-success-soft">
            <CardContent className="p-4 text-center">
              <p className="text-2xl font-bold text-primary">{totalPaid}</p>
              <p className="text-xs text-primary">Total Paid</p>
            </CardContent>
          </Card>
          <Card className="border-danger/40 bg-danger-soft">
            <CardContent className="p-4 text-center">
              <p className={`text-2xl font-bold ${/[1-9]/.test(String(totalPending)) ? 'text-danger' : 'text-muted'}`}>{totalPending}</p>
              <p className={`text-xs ${/[1-9]/.test(String(totalPending)) ? 'text-danger' : 'text-muted'}`}>Pending</p>
            </CardContent>
          </Card>
        </div>

        {payments.length > 0 && (
          <div className="flex items-center gap-2">
            <button type="button" data-testid="unpaid-only" aria-pressed={unpaidOnly}
              onClick={() => setUnpaidOnly(v => !v)}
              className={`px-3 py-1.5 rounded-full text-xs font-medium border ${unpaidOnly ? 'bg-danger text-on-danger border-danger' : 'bg-surface text-text border-border'}`}>
              Unpaid only
            </button>
            <label className="ml-auto flex items-center gap-1 text-xs text-muted">
              Sort
              <select data-testid="payments-sort" value={sortBy} onChange={e => setSortBy(e.target.value as SortKey)}
                className="border border-border rounded-md bg-surface px-2 py-1.5 text-xs text-text">
                <option value="newest">Date (newest)</option>
                <option value="oldest">Date (oldest)</option>
                <option value="ground">Ground name</option>
                <option value="weekday">Weekday</option>
              </select>
            </label>
          </div>
        )}

        {loading ? (
          <p className="text-center text-muted py-8">Loading...</p>
        ) : payments.length === 0 ? (
          <Card>
            <CardContent className="py-8 text-center text-muted">
              <CreditCard size={32} className="mx-auto mb-2 opacity-50" />
              No payments yet
            </CardContent>
          </Card>
        ) : shown.length === 0 ? (
          <Card>
            <CardContent className="py-8 text-center text-muted">Nothing unpaid. You're all settled.</CardContent>
          </Card>
        ) : (
          shown.map(payment => (
            <Card key={payment.id} data-testid="payment-row" role={onOpenGame ? 'button' : undefined} tabIndex={onOpenGame ? 0 : undefined}
              className={onOpenGame ? 'cursor-pointer hover:border-primary/40' : undefined}
              onClick={() => onOpenGame?.(payment.game_id)}
              onKeyDown={e => { if (e.key === 'Enter') onOpenGame?.(payment.game_id); }}>
              <CardContent className="p-4">
                <div className="flex items-center gap-3">
                  <SportTile sport={payment.sport_type} />
                  <div className="flex-1">
                    <h4 className="font-semibold text-text">{payment.game_title}</h4>
                    {payment.guest_name && <p className="text-xs text-primary" data-testid="guest-payment">For your guest {payment.guest_name}</p>}
                    <p className="text-xs text-muted">{payment.ground_name} - {WEEKDAYS[weekdayOf(payment.game_date)]} {payment.game_date}</p>
                  </div>
                  <div className="text-right">
                    <p className="font-bold">{formatMoney(payment.amount.toFixed(2), payment.currency)}</p>
                    <Badge className={TONE[rowState(payment).tone]} data-testid="payment-state">{rowState(payment).label}</Badge>
                  </div>
                </div>
                {payment.paid_at && (
                  <p className="text-xs text-muted mt-2">Paid: {new Date(payment.paid_at).toLocaleString()}</p>
                )}
              </CardContent>
            </Card>
          ))
        )}
      </div>
    </div>
  );
}
