"""Every API time is ISO 8601 with a zone (B8).

SQLite CURRENT_TIMESTAMP and our stored naive times are UTC ("2026-12-20 18:30:00"); Python's
isoformat() gives "+00:00". Both go out as "2026-12-20T18:30:00Z" so browsers never read them as local time.
Dates ("2026-12-20") and clock times ("20:00") are left as they are.
"""
import re
from typing import Any

from fastapi.responses import JSONResponse

_NAIVE = re.compile(r"^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(\.\d+)?$")
_UTC = re.compile(r"^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2}(?:\.\d+)?)\+00:?00$")


def iso_utc(value: str) -> str:
    if _NAIVE.match(value):
        return value.replace(" ", "T") + "Z"
    m = _UTC.match(value)
    if m:
        return f"{m.group(1)}T{m.group(2)}Z"
    return value


def zone_times(obj: Any) -> Any:
    if isinstance(obj, str):
        return iso_utc(obj) if len(obj) >= 19 and obj[4] == "-" else obj
    if isinstance(obj, dict):
        return {k: zone_times(v) for k, v in obj.items()}
    if isinstance(obj, (list, tuple)):
        return [zone_times(v) for v in obj]
    return obj


class IsoJSONResponse(JSONResponse):
    def render(self, content: Any) -> bytes:
        return super().render(zone_times(content))
