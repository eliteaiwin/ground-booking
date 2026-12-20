import { useEffect, useState } from 'react';
import { CalendarClock } from 'lucide-react';
import { api } from '../services/api';
import { DAY_COLORS } from '../lib/slots';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { notify, appConfirm } from '@/lib/dialogs';

type Slot = { slot: string; label: string; weekday: number; left: boolean };
type Ground = { ground_id: number; display_name: string; left: boolean; slots: Slot[] };

export default function MySlotsCard() {
  const [grounds, setGrounds] = useState<Ground[]>([]);
  const [busy, setBusy] = useState('');
  const load = () => api.getMySlots().then(setGrounds).catch(() => {});
  useEffect(() => { load(); }, []);

  const act = async (g: Ground, slot: string, leave: boolean) => {
    if (leave && slot === '*' && !await appConfirm(
      `Leave ${g.display_name}? You'll stop seeing its games, chats and notifications (except games you're already in). You can rejoin here.`)) return;
    setBusy(`${g.ground_id}${slot}`);
    try {
      await (leave ? api.leaveSlot(g.ground_id, slot) : api.rejoinSlot(g.ground_id, slot));
      await load();
    } catch (e) {
      notify(e instanceof Error ? e.message : 'Failed');
    } finally {
      setBusy('');
    }
  };

  if (grounds.length === 0) return null;
  return (
    <Card data-testid="my-slots-card">
      <CardHeader className="pb-2">
        <CardTitle className="text-base flex items-center gap-2">
          <CalendarClock size={18} className="text-indigo-600" /> My grounds &amp; slots
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <p className="text-xs text-gray-500">Leave a slot or ground to stop its games, chat and notifications.</p>
        {grounds.map(g => (
          <div key={g.ground_id} className="border rounded-lg p-3 space-y-2" data-testid={`my-ground-${g.ground_id}`}>
            <div className="flex items-center justify-between gap-2">
              <p className={`text-sm font-medium truncate ${g.left ? 'text-gray-400 line-through' : ''}`}>{g.display_name}</p>
              <button type="button" disabled={!!busy} onClick={() => act(g, '*', !g.left)}
                data-testid={`ground-${g.left ? 'rejoin' : 'leave'}-${g.ground_id}`}
                className={`shrink-0 text-xs font-medium px-2 py-1 rounded border ${g.left ? 'text-indigo-700 border-indigo-300' : 'text-red-700 border-red-300'}`}>
                {g.left ? 'Rejoin ground' : 'Leave ground'}
              </button>
            </div>
            {!g.left && g.slots.map(s => (
              <div key={s.slot} className="flex items-center justify-between gap-2">
                <span className={`text-xs font-medium rounded-md border px-2 py-0.5 ${s.left ? 'bg-gray-50 text-gray-400 border-gray-200 line-through' : DAY_COLORS[s.weekday]}`}>{s.label}</span>
                <button type="button" disabled={!!busy} onClick={() => act(g, s.slot, !s.left)}
                  data-testid={`slot-${s.left ? 'rejoin' : 'leave'}-${s.slot}`}
                  className={`text-xs font-medium ${s.left ? 'text-indigo-700' : 'text-red-600'}`}>
                  {s.left ? 'Rejoin' : 'Leave'}
                </button>
              </div>
            ))}
          </div>
        ))}
      </CardContent>
    </Card>
  );
}
