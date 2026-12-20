import pytest

from app.phone_utils import check_sms_country, e164, validate_phone


@pytest.mark.parametrize("raw,cc,expected", [
    ("+919876543210", "91", ("91", "9876543210")),
    ("07701960020", None, ("91", "7701960020")),
    ("0091 98765 43210", None, ("91", "9876543210")),
    ("+447400123456", "44", ("44", "7400123456")),
    ("+971501234567", None, ("971", "501234567")),
])
def test_valid_numbers(raw, cc, expected):
    assert validate_phone(raw, cc) == expected
    assert e164(*expected).startswith("+")


@pytest.mark.parametrize("raw,msg", [
    ("987654321", "India"),
    ("444444447701960020", "India"),
    ("+44 740012", "United Kingdom"),
])
def test_invalid_numbers(raw, msg):
    with pytest.raises(ValueError, match=msg):
        validate_phone(raw)


def test_letters_rejected():
    with pytest.raises(ValueError):
        validate_phone("98abc76543")


def test_sms_allowed_countries(monkeypatch):
    monkeypatch.setenv("SMS_ALLOWED_COUNTRIES", "IN,GB")
    check_sms_country("44", "7400123456")
    with pytest.raises(ValueError, match="United Arab Emirates"):
        check_sms_country("971", "501234567")
    monkeypatch.setenv("SMS_ALLOWED_COUNTRIES", "all")
    check_sms_country("971", "501234567")
