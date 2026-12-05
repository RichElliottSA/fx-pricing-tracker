#!/usr/bin/env python3
"""Daily GBP -> ZAR price check for Wise, Remitly and Revolut.

For each provider, works out what you get in ZAR when you pay GBP 1,000 in
total (fee included), and appends the results to a CSV file, one row per
provider per day. Re-running on the same day replaces that day's rows.

Each row also records the ECB mid-market reference rate (via Frankfurter, a
free public API) and whether the run happened at a weekend, UK time.

Usage:
    python fx_tracker.py [--amount 1000] [--csv fx_prices.csv]
"""

from __future__ import annotations

import argparse
import csv
import os
import sys
import time
from dataclasses import dataclass, field, asdict
from datetime import datetime, timezone
from zoneinfo import ZoneInfo

import requests

SOURCE, TARGET = "GBP", "ZAR"
TIMEOUT = 20
UK = ZoneInfo("Europe/London")
HEADERS = {
    "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/124 Safari/537.36",
    "Accept": "application/json",
    "Accept-Language": "en-GB,en;q=0.9",
}

CSV_FIELDS = [
    "date", "timestamp_utc", "is_weekend", "provider", "exchange_rate",
    "mid_market_rate", "mid_market_date", "fee_gbp",
    "send_amount_gbp", "total_paid_gbp", "amount_received_zar",
    "effective_rate", "status", "source", "notes",
]


@dataclass
class Quote:
    provider: str
    source: str
    exchange_rate: float | None = None
    fee_gbp: float | None = None
    send_amount_gbp: float | None = None   # amount converted to ZAR
    total_paid_gbp: float | None = None    # what you pay, fee included
    amount_received_zar: float | None = None
    status: str = "ok"
    notes: list[str] = field(default_factory=list)


def _get(url: str, params: dict, retries: int = 3) -> dict:
    """GET JSON, retrying with backoff on rate limits and server errors."""
    for attempt in range(retries + 1):
        r = requests.get(url, params=params, headers=HEADERS, timeout=TIMEOUT)
        if r.status_code in (429, 500, 502, 503, 504) and attempt < retries:
            wait = r.headers.get("Retry-After", "")
            time.sleep(min(int(wait), 60) if wait.isdigit() else 5 * 2 ** attempt)
            continue
        r.raise_for_status()
        return r.json()


# ---------------------------------------------------------------- Wise
WISE_URL = "https://api.wise.com/v3/comparisons/"


def quote_wise(total: float) -> Quote:
    """Wise deducts its fee from the amount you send, so total paid = amount."""
    q = Quote("Wise", WISE_URL)
    data = _get(WISE_URL, {"sourceCurrency": SOURCE, "targetCurrency": TARGET,
                           "sendAmount": total})
    wise = next(p for p in data["providers"] if p["alias"] == "wise")
    wq = wise["quotes"][0]
    q.exchange_rate = float(wq["rate"])
    q.fee_gbp = float(wq["fee"])
    q.total_paid_gbp = total
    q.send_amount_gbp = round(total - q.fee_gbp, 2)
    q.amount_received_zar = float(wq["receivedAmount"])
    q.notes.append(f"quote collected {wq['dateCollected']}")
    return q


# ---------------------------------------------------------------- Remitly
REMITLY_URL = "https://api.remitly.io/v3/calculator/estimate"


def _remitly_estimate(send: float) -> dict:
    return _get(REMITLY_URL, {
        "conduit": "GBR:GBP-ZAF:ZAR", "anchor": "SEND", "amount": f"{send:.2f}",
        "purpose": "OTHER", "customer_segment": "UNRECOGNIZED",
        "strict_promo": "false",
    })["estimate"]


def quote_remitly(total: float) -> Quote:
    """Remitly adds its fee on top. The public calculator shows a new-customer
    promo (boosted rate on the first part, fee waived); we record the
    standard base rate and fee, which is what repeat customers pay."""
    q = Quote("Remitly", REMITLY_URL)
    est = _remitly_estimate(total)
    if not est["fee"].get("is_flat", True):
        raise ValueError("Remitly fee is no longer flat; pricing logic needs review")
    fee = float(est["fee"]["total_fee_amount"])  # flat fee, before promo discount
    send = round(total - fee, 2)
    rate = float(est["exchange_rate"]["base_rate"])
    q.exchange_rate = rate
    q.fee_gbp = fee
    q.send_amount_gbp = send
    q.total_paid_gbp = round(send + fee, 2)
    q.amount_received_zar = round(send * rate, 2)
    q.notes.append(f"{est['pay_in_method']} -> {est['pay_out_method']}, standard pricing")
    promo = est["exchange_rate"].get("promotional_exchange_rate")
    if promo:
        cap = est["exchange_rate"].get("capped_promotional_exchange_rate_amount")
        disc = est.get("discount", {}).get("fee_discount_amount")
        q.notes.append(
            f"new-customer promo ignored: rate {promo} on first GBP {cap}, "
            f"fee discount GBP {disc}; promo would give {est['receive_amount']} ZAR "
            f"for GBP {est['send_amount']} sent")
    return q


# ---------------------------------------------------------------- Revolut
REVOLUT_URL = "https://www.revolut.com/api/exchange/quote"


def _revolut_quote(send: float) -> dict:
    return _get(REVOLUT_URL, {
        "amount": round(send * 100), "country": "GB", "fromCurrency": SOURCE,
        "toCurrency": TARGET, "isRecipientAmount": "false",
    })


def quote_revolut(total: float) -> Quote:
    """Revolut adds fees on top (e.g. 1% out-of-hours/weekend FX fee on the
    Standard plan). Iterate the send amount until send + fee == total."""
    q = Quote("Revolut", REVOLUT_URL)
    send = total
    for _ in range(5):
        data = _revolut_quote(send)
        plan = next((p for p in data["plans"] if p["id"] == "STANDARD"), data["plans"][0])
        fee = plan["fees"]["total"]["amount"] / 100
        paid = plan["fees"]["cost"]["amount"] / 100
        if abs(paid - total) < 0.005:
            break
        # scale the send amount so that the total lands on target
        send = round(send * total / paid, 2) if paid else total
    q.exchange_rate = round(float(data["rate"]["rate"]), 6)
    q.fee_gbp = fee
    q.send_amount_gbp = data["sender"]["amount"] / 100
    q.total_paid_gbp = paid
    q.amount_received_zar = data["recipient"]["amount"] / 100
    q.notes.append(f"{plan['name']} plan")
    weekend = plan["fees"].get("fxWeekend") or {}
    pct = (weekend.get("amount") or {}).get("percentage")
    if fee and pct:
        q.notes.append(f"includes {pct} out-of-hours/weekend FX fee")
    if abs(paid - total) >= 0.005:
        q.notes.append(f"could not hit exact total; paid GBP {paid:.2f}")
    return q


PROVIDERS = [quote_wise, quote_remitly, quote_revolut]


# ---------------------------------------------------------------- mid-market
MID_URL = "https://api.frankfurter.dev/v1/latest"


def fetch_mid_market() -> tuple[float | None, str | None, str | None]:
    """ECB reference rate via Frankfurter (free, no key). The ECB publishes
    once per working day at about 16:00 CET, so a morning or weekend run gets
    the previous working day's rate: mid_market_date records which day.
    Returns (rate, date, error)."""
    try:
        data = _get(MID_URL, {"base": SOURCE, "symbols": TARGET})
        return float(data["rates"][TARGET]), data["date"], None
    except Exception as e:
        return None, None, f"{type(e).__name__}: {e}"


# ---------------------------------------------------------------- CSV / output
def is_weekend(now: datetime) -> str:
    return "yes" if now.astimezone(UK).weekday() >= 5 else "no"


def to_row(q: Quote, now: datetime, mid: float | None, mid_date: str | None) -> dict:
    eff = (round(q.amount_received_zar / q.total_paid_gbp, 4)
           if q.amount_received_zar and q.total_paid_gbp else None)
    d = asdict(q)
    return {
        "date": now.date().isoformat(),
        "timestamp_utc": now.isoformat(timespec="seconds"),
        "is_weekend": is_weekend(now),
        "provider": q.provider,
        "exchange_rate": d["exchange_rate"],
        "mid_market_rate": mid,
        "mid_market_date": mid_date,
        "fee_gbp": d["fee_gbp"],
        "send_amount_gbp": d["send_amount_gbp"],
        "total_paid_gbp": d["total_paid_gbp"],
        "amount_received_zar": d["amount_received_zar"],
        "effective_rate": eff,
        "status": q.status,
        "source": q.source,
        "notes": "; ".join(q.notes),
    }


def write_csv(path: str, rows: list[dict]) -> None:
    """Append today's rows, replacing any rows already written for today."""
    today = rows[0]["date"]
    existing: list[dict] = []
    if os.path.exists(path):
        with open(path, newline="", encoding="utf-8") as f:
            existing = [r for r in csv.DictReader(f) if r.get("date") != today]
    for r in existing:  # backfill the weekend flag on rows from older versions
        if not r.get("is_weekend") and r.get("timestamp_utc"):
            r["is_weekend"] = is_weekend(datetime.fromisoformat(r["timestamp_utc"]))
    tmp = path + ".tmp"
    with open(tmp, "w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=CSV_FIELDS, extrasaction="ignore")
        w.writeheader()
        w.writerows(existing + rows)
    os.replace(tmp, path)


def print_table(rows: list[dict]) -> None:
    def fmt(v, spec):
        return format(v, spec) if isinstance(v, (int, float)) else "-"
    print(f"\nGBP -> ZAR, paying GBP {rows[0]['total_paid_gbp'] or '-'} total  "
          f"({rows[0]['timestamp_utc']}, weekend: {rows[0]['is_weekend']})")
    mid, mid_date = rows[0]["mid_market_rate"], rows[0]["mid_market_date"]
    mid_text = f"{mid:.4f} as of {mid_date}" if mid else "unavailable"
    print(f"Mid-market (ECB via Frankfurter): {mid_text}\n")
    print(f"{'Provider':<9} {'Rate':>9} {'Fee £':>7} {'Sent £':>9} "
          f"{'Received R':>12} {'Eff. rate':>9}")
    print("-" * 60)
    ok = [r for r in rows if r["status"] == "ok"]
    for r in sorted(rows, key=lambda r: -(r["amount_received_zar"] or 0)):
        if r["status"] != "ok":
            print(f"{r['provider']:<9} ERROR: {r['notes']}")
            continue
        print(f"{r['provider']:<9} {fmt(r['exchange_rate'], '9.4f')} "
              f"{fmt(r['fee_gbp'], '7.2f')} {fmt(r['send_amount_gbp'], '9.2f')} "
              f"{fmt(r['amount_received_zar'], '12,.2f')} "
              f"{fmt(r['effective_rate'], '9.4f')}")
    if ok:
        best = max(ok, key=lambda r: r["amount_received_zar"])
        print(f"\nBest: {best['provider']}")
    for r in ok:
        if r["notes"]:
            print(f"  {r['provider']}: {r['notes']}")


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--amount", type=float, default=1000.0,
                    help="total GBP paid, fees included (default 1000)")
    ap.add_argument("--csv", default="fx_prices.csv", help="CSV file to update")
    args = ap.parse_args()

    now = datetime.now(timezone.utc)
    mid, mid_date, mid_err = fetch_mid_market()
    if mid_err:
        print(f"Warning: mid-market rate unavailable ({mid_err})", file=sys.stderr)
    quotes = []
    for fn in PROVIDERS:
        try:
            quotes.append(fn(args.amount))
        except Exception as e:  # keep going if one provider fails
            name = fn.__name__.removeprefix("quote_").capitalize()
            quotes.append(Quote(name, "", status="error",
                                notes=[f"{type(e).__name__}: {e}"]))
    rows = [to_row(q, now, mid, mid_date) for q in quotes]
    write_csv(args.csv, rows)
    print_table(rows)
    print(f"\nSaved {len(rows)} rows to {args.csv}")
    return 0 if all(q.status == "ok" for q in quotes) else 1


if __name__ == "__main__":
    sys.exit(main())
