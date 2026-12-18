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
}

type SortKey = 'newest' | 'oldest' | 'ground' | 'weekday';
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const weekdayOf = (d: string) => new Date(`${d}T00:00:00`).getDay();
// Monday first, Sunday last.
const weekdayRank = (d: string) => (weekdayOf(d) + 6) % 7;

interface Props {
  onBack: () => void;
}

export default function MyPayments({ onBack }: Props) {
  const [payments, setPayments] = useState<Payment[]>([]);
  const [loading, setLoading] = useState(true);
  const [unpaidOnly, setUnpaidOnly] = useState(false);
  const [sortBy, setSortBy] = useState<SortKey>('newest');

  useEffect(() => {
    api.myPayments().then(setPayments).finally(() => setLoading(false));
  }, []);

  const byCurrency = (list: Payment[]) => {
    const t = sumByCurrency(list, p => p.currency, p => p.amount);
    return (t.length ? t : [['₹', 0] as [string, number]]).map(([c, n]) => formatMoney(n.toFixed(2), c)).join(' · ');
  };
  const totalPending = byCurrency(payments.filter(p => p.status === 'pending'));
  const totalPaid = byCurrency(payments.filter(p => p.status === 'paid'));
  const byDate = (a: Payment, b: Payment) => `${a.game_date} ${a.game_time}`.localeCompare(`${b.game_date} ${b.game_time}`);
  const shown = payments.filter(p => !unpaidOnly || p.status !== 'paid').sort((a, b) => {
    if (sortBy === 'oldest') return byDate(a, b);
    if (sortBy === 'ground') return (a.ground_name || '').localeCompare(b.ground_name || '') || byDate(b, a);
    if (sortBy === 'weekday') return weekdayRank(a.game_date) - weekdayRank(b.game_date) || (a.game_time || '').localeCompare(b.game_time || '') || byDate(b, a);
    return byDate(b, a);
  });

  return (
    <div className="min-h-screen bg-gray-50">
      <header className="bg-green-600 text-white">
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
          <Card className="border-green-200 bg-green-50">
            <CardContent className="p-4 text-center">
              <p className="text-2xl font-bold text-green-700">{totalPaid}</p>
              <p className="text-xs text-green-600">Total Paid</p>
            </CardContent>
          </Card>
          <Card className="border-red-200 bg-red-50">
            <CardContent className="p-4 text-center">
              <p className={`text-2xl font-bold ${/[1-9]/.test(String(totalPending)) ? 'text-red-700' : 'text-gray-400'}`}>{totalPending}</p>
              <p className={`text-xs ${/[1-9]/.test(String(totalPending)) ? 'text-red-600' : 'text-gray-400'}`}>Pending</p>
            </CardContent>
          </Card>
        </div>

        {payments.length > 0 && (
          <div className="flex items-center gap-2">
            <button type="button" data-testid="unpaid-only" aria-pressed={unpaidOnly}
              onClick={() => setUnpaidOnly(v => !v)}
              className={`px-3 py-1.5 rounded-full text-xs font-medium border ${unpaidOnly ? 'bg-red-600 text-white border-red-600' : 'bg-white text-gray-700 border-gray-300'}`}>
              Unpaid only
            </button>
            <label className="ml-auto flex items-center gap-1 text-xs text-gray-500">
              Sort
              <select data-testid="payments-sort" value={sortBy} onChange={e => setSortBy(e.target.value as SortKey)}
                className="border border-gray-300 rounded-md bg-white px-2 py-1.5 text-xs text-gray-800">
                <option value="newest">Date (newest)</option>
                <option value="oldest">Date (oldest)</option>
                <option value="ground">Ground name</option>
                <option value="weekday">Weekday</option>
              </select>
            </label>
          </div>
        )}

        {loading ? (
          <p className="text-center text-gray-500 py-8">Loading...</p>
        ) : payments.length === 0 ? (
          <Card>
            <CardContent className="py-8 text-center text-gray-500">
              <CreditCard size={32} className="mx-auto mb-2 opacity-50" />
              No payments yet
            </CardContent>
          </Card>
        ) : shown.length === 0 ? (
          <Card>
            <CardContent className="py-8 text-center text-gray-500">Nothing unpaid. You're all settled.</CardContent>
          </Card>
        ) : (
          shown.map(payment => (
            <Card key={payment.id}>
              <CardContent className="p-4">
                <div className="flex items-center gap-3">
                  <SportTile sport={payment.sport_type} />
                  <div className="flex-1">
                    <h4 className="font-semibold text-gray-800">{payment.game_title}</h4>
                    {payment.guest_name && <p className="text-xs text-purple-600" data-testid="guest-payment">For your guest {payment.guest_name}</p>}
                    <p className="text-xs text-gray-500">{payment.ground_name} - {WEEKDAYS[weekdayOf(payment.game_date)]} {payment.game_date}</p>
                  </div>
                  <div className="text-right">
                    <p className="font-bold">{formatMoney(payment.amount.toFixed(2), payment.currency)}</p>
                    <Badge className={payment.status === 'paid' ? 'bg-green-100 text-green-700' : 'bg-red-100 text-red-700'}>
                      {payment.status === 'paid' ? 'Paid' : 'Pending'}
                    </Badge>
                  </div>
                </div>
                {payment.paid_at && (
                  <p className="text-xs text-gray-400 mt-2">Paid: {new Date(payment.paid_at).toLocaleString()}</p>
                )}
              </CardContent>
            </Card>
          ))
        )}
      </div>
    </div>
  );
}
