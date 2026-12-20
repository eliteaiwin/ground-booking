import { useState, useEffect, useMemo } from 'react';
import { SportTile } from '@/components/SportTile';
import { maskedPhoneText } from '@/lib/player';
import { statusColor, statusLabel, TimeToGame } from '../lib/gameStatus';
import { api } from '../services/api';
import { useAuth } from '../context/AuthContext';
import { useTheme } from '../context/ThemeContext';
import { Card, CardContent } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { ArrowLeft, Search, Users, Trophy, Calendar, MapPin, Clock, ChevronLeft, ChevronRight } from 'lucide-react';
import { useSports, sportLabel } from '../lib/sports';
import { localYmd } from '../lib/utils';
import { formatMoney, currencySymbol } from '@/lib/currency';

interface Player {
  user_id: number;
  name: string;
  phone: string;
  position: string;
  status: string;
  payment_confirmed: number;
  photo: string;
}

interface GameResult {
  id: number;
  title: string;
  sport_type: string;
  ground_name: string;
  game_date: string;
  game_time: string;
  status: string;
  max_players: number;
  cost_per_person: number;
  currency?: string;
  duration_minutes: number;
  selected_players: Player[];
  waiting_list: Player[];
  player_of_the_day: { player_id: number; name: string; votes: number } | null;
  payment_summary: { total: number; paid: number; pending: number };
}

interface LocationItem {
  id: number;
  name: string;
}

const GAMES_PER_PAGE = 10;

const TIME_RANGES = [
  { value: 'next_1_week', label: 'Next One Week' },
  { value: 'yesterday_today_tomorrow', label: 'Yesterday + Today + Tomorrow' },
  { value: 'next_1_month', label: 'Next One Month' },
  { value: 'next_2_months', label: 'Next Two Months' },
  { value: 'last_2_weeks', label: 'Last Two Weeks' },
];

function getDateRange(rangeKey: string): { from: string; to: string } {
  const today = new Date();
  const fmt = (d: Date) => localYmd(d);

  switch (rangeKey) {
    case 'next_1_week': {
      const end = new Date(today);
      end.setDate(end.getDate() + 7);
      return { from: fmt(today), to: fmt(end) };
    }
    case 'yesterday_today_tomorrow': {
      const yesterday = new Date(today);
      yesterday.setDate(yesterday.getDate() - 1);
      const tomorrow = new Date(today);
      tomorrow.setDate(tomorrow.getDate() + 1);
      return { from: fmt(yesterday), to: fmt(tomorrow) };
    }
    case 'next_1_month': {
      const end = new Date(today);
      end.setMonth(end.getMonth() + 1);
      return { from: fmt(today), to: fmt(end) };
    }
    case 'next_2_months': {
      const end = new Date(today);
      end.setMonth(end.getMonth() + 2);
      return { from: fmt(today), to: fmt(end) };
    }
    case 'last_2_weeks': {
      const start = new Date(today);
      start.setDate(start.getDate() - 14);
      return { from: fmt(start), to: fmt(today) };
    }
    default:
      return { from: fmt(today), to: fmt(today) };
  }
}

const formatNamePhone = (name: string, phone?: string) => {
  const firstName = (name || '').split(' ')[0];
  const masked = maskedPhoneText(phone);
  return masked ? `${firstName} - ${masked}` : firstName;
};



interface Props {
  onBack: () => void;
  onViewGame?: (gameId: number) => void;
}

export default function GameSearch({ onBack, onViewGame }: Props) {
  const { user } = useAuth();
  const { activeTheme } = useTheme();
  const enabledSports = useSports();

  // Filter state
  const [timeRange, setTimeRange] = useState('next_1_week');
  const [searchLocation, setSearchLocation] = useState('');
  const [searchGround, setSearchGround] = useState('');
  const [searchStatus, setSearchStatus] = useState('');
  const [searchSport, setSearchSport] = useState('');
  const [keyword, setKeyword] = useState('');

  // Data state
  const [locations, setLocations] = useState<LocationItem[]>([]);
  const [results, setResults] = useState<GameResult[]>([]);
  const [loading, setLoading] = useState(false);
  const [searched, setSearched] = useState(false);
  const [locsLoaded, setLocsLoaded] = useState(false);
  const [expandedGame, setExpandedGame] = useState<number | null>(null);
  const [currentPage, setCurrentPage] = useState(1);

  const currency = currencySymbol(user?.currency);

  // User's sports from profile
  const userSports: string[] = useMemo(() => {
    if (!user) return [];
    const sports = user.sports;
    const visible = new Set(enabledSports.map(s => s.key));
    const list = Array.isArray(sports) ? sports
      : typeof sports === 'string' && sports ? (sports as string).split(',').filter(Boolean) : [];
    return list.filter(s => visible.has(s.toLowerCase()));
  }, [user, enabledSports]);

  // Load locations on mount
  useEffect(() => {
    const loadLocations = async () => {
      try {
        const locs = await api.listLocations();
        setLocations(locs);
        // Default to user's first location
        const userLocs = user?.locations;
        let userLocList: string[] = [];
        if (Array.isArray(userLocs)) userLocList = userLocs;
        else if (typeof userLocs === 'string' && userLocs) userLocList = (userLocs as string).split(',').filter(Boolean);
        if (userLocList.length > 0) {
          const match = locs.find((l: LocationItem) => l.name.toLowerCase() === userLocList[0].toLowerCase());
          if (match) setSearchLocation(match.name);
        }
      } catch (err) {
        console.error('Failed to load locations:', err);
      }
      setLocsLoaded(true);
    };
    loadLocations();
  }, [user]);

  // Auto-search on mount once locations are loaded (all locations if the user has none yet)
  useEffect(() => {
    if (locsLoaded && !searched) {
      handleSearch();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [locsLoaded]);

  const handleSearch = async () => {
    setLoading(true);
    setCurrentPage(1);
    try {
      const range = getDateRange(timeRange);
      const data = await api.searchGames({
        date_from: range.from,
        date_to: range.to,
        ground: searchGround || undefined,
        location: searchLocation || undefined,
        status: searchStatus && searchStatus !== 'all' ? searchStatus : undefined,
        sport: searchSport && searchSport !== 'all' ? searchSport : undefined,
        q: keyword.trim() || undefined,
      });
      setResults(data);
      setSearched(true);
    } catch (err) {
      console.error(err);
    } finally {
      setLoading(false);
    }
  };

  // Pagination
  const totalPages = Math.ceil(results.length / GAMES_PER_PAGE);
  const paginatedResults = results.slice((currentPage - 1) * GAMES_PER_PAGE, currentPage * GAMES_PER_PAGE);

  return (
    <div className="min-h-screen bg-bg">
      <header className="text-on-hero shadow-lg" style={{ backgroundColor: activeTheme.header_bg }}>
        <div className="max-w-lg mx-auto px-4 py-3">
          <button onClick={onBack} className="flex items-center gap-1 text-sm mb-2 hover:underline">
            <ArrowLeft size={16} /> Back
          </button>
          <h1 className="text-xl font-bold flex items-center gap-2">
            <Search size={20} /> Find Games
          </h1>
          <p className="text-sm opacity-80 mt-1">Find games by time range, location, ground or sport</p>
        </div>
      </header>

      <div className="max-w-lg mx-auto px-4 py-4 space-y-4">
        <Card>
          <CardContent className="p-4 space-y-3">
            {/* Row 1: Time Range + Location */}
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-2">
                <Label className="text-xs font-medium">Time Range</Label>
                <Select value={timeRange} onValueChange={setTimeRange}>
                  <SelectTrigger className="h-9 text-sm">
                    <SelectValue placeholder="Select range" />
                  </SelectTrigger>
                  <SelectContent>
                    {TIME_RANGES.map(r => (
                      <SelectItem key={r.value} value={r.value}>{r.label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-2">
                <Label className="text-xs font-medium">Location</Label>
                <Select value={searchLocation} onValueChange={setSearchLocation}>
                  <SelectTrigger className="h-9 text-sm">
                    <SelectValue placeholder="Select location" />
                  </SelectTrigger>
                  <SelectContent>
                    {locations.map(loc => (
                      <SelectItem key={loc.id} value={loc.name}>{loc.name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="space-y-2">
              <Label className="text-xs font-medium" htmlFor="game-keyword">Game name or keyword</Label>
              <div className="relative">
                <Search size={14} className="absolute left-2.5 top-2.5 text-muted" />
                <Input id="game-keyword" data-testid="game-keyword" placeholder="e.g. Sunday football, game ref"
                  value={keyword} onChange={e => setKeyword(e.target.value)}
                  onKeyDown={e => e.key === 'Enter' && handleSearch()} className="pl-8 h-9 text-sm" />
              </div>
            </div>

            {/* Row 2: Ground Search + Sport */}
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-2">
                <Label className="text-xs font-medium">Ground</Label>
                <div className="relative">
                  <Search size={14} className="absolute left-2.5 top-2.5 text-muted" />
                  <Input
                    placeholder="Search ground..."
                    value={searchGround}
                    onChange={e => setSearchGround(e.target.value)}
                    onKeyDown={e => e.key === 'Enter' && handleSearch()}
                    className="pl-8 h-9 text-sm"
                  />
                </div>
              </div>
              <div className="space-y-2">
                <Label className="text-xs font-medium">Sport</Label>
                <Select value={searchSport} onValueChange={setSearchSport}>
                  <SelectTrigger className="h-9 text-sm">
                    <SelectValue placeholder="All sports" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All Sports</SelectItem>
                    {(userSports.length > 0 ? userSports : enabledSports.map(s => s.key)).map(s => (
                      <SelectItem key={s} value={s}>{sportLabel(s)}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            {/* Row 3: Status + Search Button */}
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-2">
                <Label className="text-xs font-medium">Status</Label>
                <Select value={searchStatus} onValueChange={setSearchStatus}>
                  <SelectTrigger className="h-9 text-sm">
                    <SelectValue placeholder="All statuses" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All</SelectItem>
                    <SelectItem value="voting_open">Open for Nomination</SelectItem>
                    <SelectItem value="in_progress">Game Started</SelectItem>
                    <SelectItem value="completed">Completed</SelectItem>
                    <SelectItem value="cancelled">Cancelled</SelectItem>
                    <SelectItem value="draft">Draft</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-2">
                <Label className="text-xs font-medium">&nbsp;</Label>
                <Button onClick={handleSearch} disabled={loading} className="w-full h-9 text-sm text-on-hero"
                  style={{ backgroundColor: activeTheme.button_bg }}>
                  <Search size={14} className="mr-1.5" />
                  {loading ? 'Searching...' : 'Search'}
                </Button>
              </div>
            </div>
          </CardContent>
        </Card>

        {searched && (
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <p className="text-sm text-muted">{results.length} game{results.length !== 1 ? 's' : ''} found</p>
              {totalPages > 1 && (
                <div className="flex items-center gap-2">
                  <Button size="sm" variant="outline" className="h-7 w-7 p-0"
                    disabled={currentPage <= 1} onClick={() => setCurrentPage(p => p - 1)}>
                    <ChevronLeft size={14} />
                  </Button>
                  <span className="text-xs text-muted">{currentPage}/{totalPages}</span>
                  <Button size="sm" variant="outline" className="h-7 w-7 p-0"
                    disabled={currentPage >= totalPages} onClick={() => setCurrentPage(p => p + 1)}>
                    <ChevronRight size={14} />
                  </Button>
                </div>
              )}
            </div>

            {results.length === 0 && (
              <Card>
                <CardContent className="py-8 text-center text-muted">
                  <Calendar size={24} className="mx-auto mb-2 text-muted" />
                  No games found. Try different filters.
                </CardContent>
              </Card>
            )}

            {paginatedResults.map(game => (
              <Card key={game.id} className="cursor-pointer hover:shadow-md transition-shadow"
                onClick={() => setExpandedGame(expandedGame === game.id ? null : game.id)}>
                <CardContent className="p-4">
                  <div className="flex items-start gap-3">
                    <SportTile sport={game.sport_type} className="w-10 h-10 mt-1" />
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 mb-1">
                        <h3 className="font-semibold text-text truncate">{game.title || game.ground_name}</h3>
                        <Badge className={`${statusColor(game.status)} text-xs shrink-0`}>
                          {statusLabel(game.status)}
                        </Badge>
                        <TimeToGame game={game} />
                      </div>
                      <div className="text-sm text-muted space-y-0.5">
                        <p className="flex items-center gap-1"><MapPin size={12} /> {game.ground_name}</p>
                        <p className="flex items-center gap-1">
                          <Calendar size={12} /> {game.game_date}
                          <Clock size={12} className="ml-2" /> {game.game_time}
                          {game.duration_minutes > 0 && ` (${game.duration_minutes} mins)`}
                        </p>
                        <p className="flex items-center gap-1">
                          <Users size={12} /> {game.selected_players.length}/{game.max_players} players
                          {game.waiting_list.length > 0 && (
                            <span className="text-warning ml-1">+{game.waiting_list.length} waiting</span>
                          )}
                          {game.status !== 'cancelled' && <span className="ml-2">{formatMoney(game.cost_per_person, game.currency || currency)}/person</span>}
                        </p>
                      </div>

                      {game.player_of_the_day && (
                        <div className="mt-2 text-xs text-warning font-medium flex items-center gap-1">
                          <Trophy size={12} />
                          Man of the Match: {game.player_of_the_day.name} ({game.player_of_the_day.votes} votes)
                        </div>
                      )}

                      {expandedGame === game.id && (
                        <div className="mt-3 pt-3 border-t space-y-2">
                          {game.selected_players.length > 0 && (
                            <div>
                              <p className="text-xs font-semibold text-muted mb-1">Confirmed Players:</p>
                              <div className="flex flex-wrap gap-1">
                                {game.selected_players.map(p => (
                                  <Badge key={p.user_id} variant="outline" className="text-xs flex items-center gap-1">
                                    {p.photo && (
                                      <img src={api.getProfilePicUrl(p.photo)} alt={p.name} className="w-4 h-4 rounded-full object-cover" />
                                    )}
                                    {formatNamePhone(p.name, p.phone)}
                                    {p.position && p.position !== 'Anywhere' && ` (${p.position})`}
                                  </Badge>
                                ))}
                              </div>
                            </div>
                          )}
                          {game.waiting_list.length > 0 && (
                            <div>
                              <p className="text-xs font-semibold text-warning mb-1">Waiting List:</p>
                              <div className="flex flex-wrap gap-1">
                                {game.waiting_list.map(p => (
                                  <Badge key={p.user_id} variant="outline" className="text-xs border-warning/40">
                                    {formatNamePhone(p.name, p.phone)}
                                    {p.position && p.position !== 'Anywhere' && ` (${p.position})`}
                                  </Badge>
                                ))}
                              </div>
                            </div>
                          )}
                          {game.status === 'completed' && (
                            <div className="text-xs text-muted">
                              <p>Payments: {game.payment_summary.paid} paid, {game.payment_summary.pending} pending</p>
                            </div>
                          )}
                          {onViewGame && (
                            <Button size="sm" variant="outline" className="w-full mt-2 text-xs"
                              onClick={(e) => { e.stopPropagation(); onViewGame(game.id); }}>
                              View Full Details
                            </Button>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                </CardContent>
              </Card>
            ))}

            {/* Bottom pagination */}
            {totalPages > 1 && (
              <div className="flex justify-center items-center gap-2 pt-2">
                <Button size="sm" variant="outline" className="h-7 w-7 p-0"
                  disabled={currentPage <= 1} onClick={() => setCurrentPage(p => p - 1)}>
                  <ChevronLeft size={14} />
                </Button>
                <span className="text-xs text-muted">Page {currentPage} of {totalPages}</span>
                <Button size="sm" variant="outline" className="h-7 w-7 p-0"
                  disabled={currentPage >= totalPages} onClick={() => setCurrentPage(p => p + 1)}>
                  <ChevronRight size={14} />
                </Button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
