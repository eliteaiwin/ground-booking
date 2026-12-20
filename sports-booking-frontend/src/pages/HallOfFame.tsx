import { useState, useEffect } from 'react';
import { api } from '../services/api';
import { Card, CardContent } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { ArrowLeft, Trophy, Medal, Star, Target } from 'lucide-react';
import { useSports } from '../lib/sports';
import { formatPlayerDisplay } from '@/lib/player';
import { PlayerAvatar } from '@/components/PlayerAvatar';
import PlayerProfileDialog from '@/components/PlayerProfileDialog';

interface Ranking {
  rank: number;
  user_id: number;
  name: string;
  first_name: string;
  phone: string;
  photo?: string | null;
  gender?: string | null;
  potd_points: number;
  first_pref_wins: number;
  total_goals: number;
  potd_wins?: number;
  games_played: number;
  combined_score: number;
}

interface Props {
  onBack: () => void;
}

export default function HallOfFame({ onBack }: Props) {
  const enabledSports = useSports();
  const [profileUserId, setProfileUserId] = useState<number | null>(null);
  const [rankings, setRankings] = useState<Ranking[]>([]);
  const [sportFilter, setSportFilter] = useState<string>('all');
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    loadRankings();
  }, [sportFilter]);

  const loadRankings = async () => {
    setLoading(true);
    try {
      const data = await api.getHallOfFame(sportFilter === 'all' ? undefined : sportFilter);
      setRankings(data.rankings || []);
    } catch (err) {
      console.error('Failed to load hall of fame:', err);
    } finally {
      setLoading(false);
    }
  };

  const getRankIcon = (rank: number) => {
    if (rank === 1) return <Trophy size={24} className="text-warning" />;
    if (rank === 2) return <Medal size={24} className="text-muted" />;
    if (rank === 3) return <Medal size={24} className="text-warning" />;
    return <span className="w-6 h-6 flex items-center justify-center text-sm font-bold text-muted">{rank}</span>;
  };

  const getRankBg = (rank: number) => {
    if (rank === 1) return 'bg-gradient-to-r from-warning-soft to-warning-soft border-warning/40';
    if (rank === 2) return 'bg-gradient-to-r from-surface-2 to-surface-2 border-border';
    if (rank === 3) return 'bg-gradient-to-r from-warning-soft to-warning-soft border-warning/40';
    return 'bg-surface border-border';
  };

  return (
    <div className="min-h-screen bg-bg">
      <header className="bg-gradient-to-r from-warning to-warning text-on-hero">
        <div className="max-w-lg mx-auto px-4 py-3">
          <button onClick={onBack} className="flex items-center gap-1 text-sm mb-2 hover:underline">
            <ArrowLeft size={16} /> Back
          </button>
          <div className="flex items-center gap-3">
            <Trophy size={32} />
            <div>
              <h1 className="text-xl font-bold">Hall of Fame</h1>
              <p className="text-sm text-on-hero/80">Player rankings by POTD points + goals</p>
            </div>
          </div>
        </div>
      </header>

      <div className="max-w-lg mx-auto px-4 py-4 space-y-4">
        {/* Sport Filter */}
        <div className="flex items-center gap-2">
          <span className="text-sm font-medium text-muted">Sport:</span>
          <Select value={sportFilter} onValueChange={setSportFilter}>
            <SelectTrigger className="w-40"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Sports</SelectItem>
              {enabledSports.map(s => (
                <SelectItem key={s.key} value={s.key}>{s.label}</SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button size="sm" variant="outline" onClick={loadRankings}>Refresh</Button>
        </div>

        {/* Legend */}
        <div className="flex gap-4 text-xs text-muted">
          <span className="flex items-center gap-1"><Star size={12} className="text-warning" /> POTD Points</span>
          <span className="flex items-center gap-1"><Target size={12} className="text-primary" /> Goals Scored</span>
        </div>

        {loading ? (
          <div className="text-center py-8 text-muted">Loading rankings...</div>
        ) : rankings.length === 0 ? (
          <Card>
            <CardContent className="p-8 text-center text-muted">
              <Trophy size={48} className="mx-auto mb-3 text-muted" />
              <p>No rankings yet. Complete some games and vote for Player of the Day!</p>
            </CardContent>
          </Card>
        ) : (
          <div className="space-y-2">
            {rankings.map((r) => (
              <Card key={r.user_id} className={`border ${getRankBg(r.rank)} transition-all hover:shadow-md`}>
                <CardContent className="p-3">
                  <div className="flex items-center gap-3">
                    {getRankIcon(r.rank)}
                    <button type="button" data-profile-trigger data-testid="hof-avatar" aria-label={`View ${r.name}`} className="shrink-0" onClick={() => setProfileUserId(r.user_id)}>
                      <PlayerAvatar photo={r.photo} gender={r.gender} alt={r.name} size="md" />
                    </button>
                    <div className="flex-1 min-w-0">
                      <p className={`font-semibold truncate ${r.rank <= 3 ? 'text-text' : 'text-muted'}`}>
                        {formatPlayerDisplay(r.name, r.phone)}
                      </p>
                      <div className="flex flex-wrap gap-x-3 gap-y-0.5 mt-0.5">
                        <span className="text-xs text-warning flex items-center gap-0.5 whitespace-nowrap">
                          <Star size={10} /> {r.potd_points} POTD pts
                        </span>
                        <span className="text-xs text-primary flex items-center gap-0.5 whitespace-nowrap">
                          <Target size={10} /> {r.total_goals} goals
                        </span>
                        <span className="text-xs text-warning whitespace-nowrap">
                          POTD {r.potd_wins ?? 0}/{r.games_played}
                        </span>
                        <span className="text-xs text-muted whitespace-nowrap">
                          {r.games_played} games
                        </span>
                      </div>
                    </div>
                    <div className="text-right shrink-0">
                      <Badge className={r.rank === 1 ? 'bg-warning text-on-warning' : r.rank <= 3 ? 'bg-warning-soft text-warning' : 'bg-surface-2 text-text'}>
                        {r.combined_score} pts
                      </Badge>
                      {r.first_pref_wins > 0 && (
                        <p className="text-xs text-warning mt-0.5 whitespace-nowrap">{r.first_pref_wins}x 1st pick</p>
                      )}
                    </div>
                  </div>
                </CardContent>
              </Card>
            ))}
          </div>
        )}
      </div>
      {profileUserId !== null && <PlayerProfileDialog userId={profileUserId} onClose={() => setProfileUserId(null)} />}
    </div>
  );
}
