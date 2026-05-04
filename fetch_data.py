#!/usr/bin/env python3
"""
Scrapes Turkish government bond data from yatirimdirekt.com's backing API
and writes frontend/data.json for the yield-curve frontend.
"""

import json
import sys
from datetime import datetime, timezone, timedelta

import requests

TR_TZ = timezone(timedelta(hours=3))  # Istanbul, no DST

BASE = "https://api.rasyonet.com/service-yatirimdirekt-home"
HEADERS = {
    "Content-Type": "application/json",
    "Accept": "application/json",
    "User-Agent": (
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
        "AppleWebKit/537.36 (KHTML, like Gecko) "
        "Chrome/124.0.0.0 Safari/537.36"
    ),
    "Referer": "https://www.yatirimdirekt.com/",
    "Origin": "https://www.yatirimdirekt.com",
}
OUTPUT = "frontend/data.json"

ALLOWED_TYPES = {
    "Sabit Kuponlu Tahvil",
    "Hazine Bonosu",
    "Iskontolu Tahvil",
    "Kira Sertifikası",
}

# Maturity-bucket colours (short → long)
_PALETTE = [
    (1,  "#F59E0B"),   # < 1 yr  — amber
    (2,  "#10B981"),   # 1–2 yr  — emerald
    (3,  "#6366F1"),   # 2–3 yr  — indigo
    (5,  "#3B82F6"),   # 3–5 yr  — blue
    (10, "#8B5CF6"),   # 5–10 yr — violet
    (99, "#EC4899"),   # > 10 yr — pink
]


def _color(maturity_years: float) -> str:
    for limit, hex_color in _PALETTE:
        if maturity_years <= limit:
            return hex_color
    return _PALETTE[-1][1]


def _parse_iso(s: str) -> datetime:
    # Python <3.11 doesn't parse the trailing 'Z'
    return datetime.fromisoformat(s.replace("Z", "+00:00"))


def fetch_bonds():
    r = requests.post(
        f"{BASE}/web-menu/TradeBunds",
        json={"Type": "GOVERNMENT"},
        headers=HEADERS,
        timeout=20,
    )
    r.raise_for_status()
    body = r.json()
    if body.get("Status") != "Ok":
        raise RuntimeError(f"TradeBunds error: {body.get('Error')}")
    return body["Data"]


def fetch_tlref():
    r = requests.get(
        f"{BASE}/app-home/indicators",
        headers=HEADERS,
        timeout=20,
    )
    r.raise_for_status()
    body = r.json()
    items = body.get("Data", {}).get("Items", [])
    for item in items:
        if "BISTTLREF" in item.get("UniqueCode", ""):
            ret = item["Return"]
            compound = float(ret["OneYear"]["Value"])   # 1-yr compound return (%)
            # Derive simple (Act/365) from compound
            daily_factor = (1 + compound / 100) ** (1 / 365)
            simple = (daily_factor - 1) * 36500
            return round(simple, 4), round(compound, 4)
    raise RuntimeError("BISTTLREF not found in indicators response")


def build_output(bond_data, tlref_simple, tlref_compound):
    raw_date = bond_data.get("Date", "")
    try:
        as_of = _parse_iso(raw_date).astimezone(TR_TZ).strftime("%d.%m.%Y")
    except Exception:
        as_of = datetime.now(TR_TZ).strftime("%d.%m.%Y")

    bonds = []
    yield_curve_points = []

    for fund in bond_data.get("Funds", []):
        code = fund["Code"].rstrip("*")  # remove trailing * on some codes
        return_type = fund.get("ReturnType", "")
        if return_type not in ALLOWED_TYPES:
            continue
        bond_type = "floating" if "Değişken" in return_type else "fixed"
        is_katilim = return_type == "Kira Sertifikası"

        try:
            maturity_dt = _parse_iso(fund["Maturity"])
        except Exception:
            continue

        maturity_date = maturity_dt.strftime("%d.%m.%Y")
        maturity_years = round(float(fund["DayToMaturity"]) / 365.0, 4)
        price = round(float(fund["Price"]), 4)
        compound_yield = round(float(fund["CompoundInterest"]), 4)
        color = _color(maturity_years)

        bond = {
            "series_code": code,
            "maturity_date": maturity_date,
            "maturity_years": maturity_years,
            "price": price,
            "compound_yield": compound_yield,
            "color": color,
            "bond_type": bond_type,
            "is_katilim": is_katilim,
        }
        bonds.append(bond)

        yield_curve_points.append({
            "maturity_years": maturity_years,
            "zero_rate": compound_yield,
            "color": color,
            "series_code": code,
            "type": "anchor",
            "is_katilim": is_katilim,
        })

    # Sort both by maturity for a clean curve
    bonds.sort(key=lambda b: b["maturity_years"])
    yield_curve_points.sort(key=lambda p: p["maturity_years"])

    return {
        "as_of_date": as_of,
        "tlref_rate": tlref_simple,
        "tlref_compound": tlref_compound,
        "bonds": bonds,
        "yield_curve_points": yield_curve_points,
    }


def main():
    print("Fetching government bond data…")
    bond_data = fetch_bonds()
    n = len(bond_data.get("Funds", []))
    print(f"  {n} bonds received (data date: {bond_data.get('Date', '?')[:10]})")

    print("Fetching TLREF rate…")
    tlref_simple, tlref_compound = fetch_tlref()
    print(f"  TLREF simple={tlref_simple:.2f}%  compound={tlref_compound:.2f}%")

    output = build_output(bond_data, tlref_simple, tlref_compound)

    with open(OUTPUT, "w", encoding="utf-8") as f:
        json.dump(output, f, ensure_ascii=False, indent=2)

    print(f"Wrote {OUTPUT}  ({len(output['bonds'])} bonds, {len(output['yield_curve_points'])} curve points)")


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        sys.exit(1)
