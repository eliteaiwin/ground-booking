"""A slot is a ground's weekly game time: weekday (0 = Sunday) | start HH:MM | duration minutes."""
from datetime import date

SLOT_SQL = "strftime('%w', {g}.game_date) || '|' || substr({g}.game_time, 1, 5) || '|' || {g}.duration_minutes"
GROUND_JOIN = "{g}.ground_name = gr.location || ' - ' || gr.name OR {g}.ground_name = gr.name"
WHOLE_GROUND = "*"


def game_slot(game_date, game_time, duration) -> str:
    try:
        wd = (date.fromisoformat(str(game_date)[:10]).weekday() + 1) % 7
    except ValueError:
        return ""
    return f"{wd}|{(game_time or '')[:5]}|{duration}"
