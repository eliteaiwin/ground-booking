import os
import re

import phonenumbers
from typing import Optional

KNOWN_CODES = ["971", "966", "974", "977", "91", "44", "65", "61", "64", "49", "94", "1"]


def _span(a: int, b: int) -> list[str]:
    return [str(x) for x in range(a, b + 1)]


# ITU calling codes (prefix-free, so at most one matches the start of a number).
COUNTRY_CODES = frozenset(
    ["1", "7", "20", "27", "30", "31", "32", "33", "34", "36", "39", "40", "41", "43", "44", "45", "46", "47", "48", "49",
     "51", "52", "53", "54", "55", "56", "57", "58", "60", "61", "62", "63", "64", "65", "66", "81", "82", "84", "86",
     "90", "91", "92", "93", "94", "95", "98", "211", "212", "213", "216", "218", "290", "291", "297", "298", "299",
     "420", "421", "423", "850", "852", "853", "855", "856", "880", "886"]
    + _span(220, 258) + _span(260, 269) + _span(350, 359) + _span(370, 389) + _span(500, 509) + _span(590, 599)
    + _span(670, 692) + _span(960, 968) + _span(970, 977) + _span(992, 998)
)


def _match_code(digits: str) -> Optional[str]:
    return next((digits[:n] for n in (1, 2, 3) if digits[:n] in COUNTRY_CODES), None)


def validate_country_code(country_code: Optional[str]) -> str:
    d = (country_code or "").strip().removeprefix("+")
    if d not in COUNTRY_CODES:
        raise ValueError("Enter a valid country code, e.g. +91")
    return d


def split_phone(raw: str, country_code: Optional[str] = None) -> tuple[str, str]:
    """Return (country_code, national_number). '+44 7700…' wins over country_code; otherwise India by default."""
    s = (raw or "").strip()
    intl = s.startswith("+") or s.startswith("00")
    digits = re.sub(r"\D", "", s)
    if s.startswith("00"):
        digits = digits[2:]
    if intl:
        code = _match_code(digits)
        if code and len(digits) - len(code) >= 6:
            return code, digits[len(code):]
    cc = re.sub(r"\D", "", country_code or "") or "91"
    if not intl and len(digits) == 10 + len(cc) and digits.startswith(cc):
        digits = digits[len(cc):]
    if len(digits) == 11 and digits.startswith("0"):
        digits = digits[1:]
    return cc, digits


def e164(country_code: str, national: str) -> str:
    return f"+{re.sub(r'[^0-9]', '', country_code or '91') or '91'}{national}"


_PHONE_CHARS = re.compile(r"\+?[\d\s\-()]+")


def validate_phone(raw: str, country_code: Optional[str] = None) -> tuple[str, str]:
    """split_phone, but rejects letters/symbols, unknown country codes and numbers that aren't valid for
    their country (per-country length and pattern from libphonenumber) with ValueError."""
    s = (raw or "").strip()
    if not s or not _PHONE_CHARS.fullmatch(s):
        raise ValueError("Mobile number can only have digits, with + before a country code")
    if country_code not in (None, ""):
        country_code = validate_country_code(country_code)
    if s.startswith("+") or s.startswith("00"):
        digits = re.sub(r"\D", "", s)[2 if s.startswith("00") else 0:]
        if not _match_code(digits):
            raise ValueError("Unknown country code. Start with + and the country code, e.g. +44")
    cc, national = split_phone(s, country_code)
    if not is_valid_e164(e164(cc, national)):
        raise ValueError(f"Enter a valid mobile number for {country_name(cc, national)}")
    return cc, national


def is_valid_e164(number: str) -> bool:
    try:
        return phonenumbers.is_valid_number(phonenumbers.parse(number, None))
    except phonenumbers.NumberParseException:
        return False


def region_of(cc: str, national: str) -> str:
    """ISO country (e.g. 'IN') of a number; the main country for its calling code wins when the number is valid
    there too (+44 7911… is the UK, not Guernsey)."""
    main = phonenumbers.region_code_for_country_code(int(re.sub(r"\D", "", cc or "") or "91"))
    try:
        n = phonenumbers.parse(e164(cc, national), None)
    except phonenumbers.NumberParseException:
        return main if main != "ZZ" else "IN"
    if main != "ZZ" and phonenumbers.is_valid_number_for_region(n, main):
        return main
    return phonenumbers.region_code_for_number(n) or main


def country_name(cc: str, national: str = "") -> str:
    region = region_of(cc, national)
    return _COUNTRY_NAMES.get(region, region)


# SMS can be limited to some countries (cost): SMS_ALLOWED_COUNTRIES=IN,GB,AE. Empty or "all" allows every country.
def sms_allowed_countries() -> Optional[list[str]]:
    raw = os.environ.get("SMS_ALLOWED_COUNTRIES", "").strip().upper()
    if not raw or raw == "ALL":
        return None
    return [c.strip() for c in raw.split(",") if c.strip()]


def check_sms_country(cc: str, national: str) -> None:
    allowed = sms_allowed_countries()
    if allowed is not None and region_of(cc, national) not in allowed:
        raise ValueError(f"We can't send SMS codes to {country_name(cc, national)} numbers yet. Continue with email instead.")


_COUNTRY_NAMES = {"IN": "India", "GB": "United Kingdom", "AE": "United Arab Emirates", "US": "United States",
                  "CA": "Canada", "SG": "Singapore", "AU": "Australia", "NZ": "New Zealand", "DE": "Germany",
                  "SA": "Saudi Arabia", "QA": "Qatar", "NP": "Nepal", "LK": "Sri Lanka", "NL": "Netherlands",
                  "OM": "Oman", "KW": "Kuwait", "BH": "Bahrain", "FR": "France", "IE": "Ireland"}
