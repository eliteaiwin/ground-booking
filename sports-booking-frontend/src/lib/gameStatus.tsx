export const statusColor = (status: string) => {
  switch (status) {
    case 'draft': return 'bg-gray-200 text-gray-700';
    case 'voting_open': return 'bg-green-100 text-green-700';
    case 'in_progress': return 'bg-green-600 text-white';
    case 'completed': return 'bg-purple-100 text-purple-700';
    case 'cancelled': return 'bg-red-100 text-red-600';
    default: return 'bg-gray-100 text-gray-700';
  }
};

export const statusLabel = (status: string) => {
  switch (status) {
    case 'draft': return 'Draft';
    case 'voting_open': return 'Open for Nomination';
    case 'in_progress': return 'Game Started';
    case 'completed': return 'Completed';
    case 'cancelled': return 'Cancelled';
    default: return status;
  }
};

/** Game times are India time (the server's APP_TIMEZONE), whatever the device's timezone. */
export const gameStartMs = (g: { game_date: string; game_time?: string | null }) =>
  new Date(`${g.game_date}T${(g.game_time || '00:00').slice(0, 5)}:00+05:30`).getTime();

/** Time until the game starts: "2d", "3h", "15m"; negative once it has started ("-15m", "-22d"). */
export const timeToGame = (g: { game_date: string; game_time?: string | null }, now = Date.now()) => {
  const start = gameStartMs(g);
  if (Number.isNaN(start)) return '';
  const mins = Math.round((start - now) / 60000);
  const abs = Math.abs(mins);
  const text = abs < 60 ? `${abs}m` : abs < 1440 ? `${Math.floor(abs / 60)}h` : `${Math.floor(abs / 1440)}d`;
  return mins < 0 && abs > 0 ? `-${text}` : text;
};

export function TimeToGame({ game, className = '' }: { game: { game_date: string; game_time?: string | null }; className?: string }) {
  const t = timeToGame(game);
  if (!t) return null;
  const past = t.startsWith('-');
  return (
    <span data-testid="time-to-game" title={past ? `Started ${t.slice(1)} ago` : `Starts in ${t}`}
      className={`shrink-0 text-[10px] font-medium tabular-nums ${past ? 'text-gray-400' : 'text-indigo-600'} ${className}`}>
      {t}
    </span>
  );
}
