# fx-pricing-tracker

Daily check of what you receive in ZAR when you pay **£1,000 in total** (fees included) to send money from the UK to South Africa with **Wise**, **Remitly** and **Revolut**.

```bash
pip install -r requirements.txt
python fx_tracker.py              # appends today's rows to fx_prices.csv
python fx_tracker.py --amount 500 --csv other.csv
```

Running it more than once on the same day replaces that day's rows. If a provider fails, its row is written with `status=error` and the script exits 1.

## Data sources (public, no key needed)

| Provider | Endpoint | Notes |
|---|---|---|
| Wise | `api.wise.com/v3/comparisons` | Wise's own quote from its public comparison API. The fee is taken out of the amount sent. |
| Remitly | `api.remitly.io/v3/calculator/estimate` | Public calculator. Records the **standard** rate and flat fee (open banking to bank deposit). The new-customer promo is shown in `notes` but not used. |
| Revolut | `www.revolut.com/api/exchange/quote` | Standard plan. Fees are added on top, including a 1% out-of-hours/weekend FX fee. |

Because some providers take the fee out and others add it on top, the tool adjusts the send amount so that `total_paid_gbp` is always the same. That makes `amount_received_zar` and `effective_rate` (ZAR received ÷ GBP paid) like-for-like.

These are unofficial website endpoints, so they can change without notice.

## CSV columns

`date, timestamp_utc, provider, exchange_rate, fee_gbp, send_amount_gbp, total_paid_gbp, amount_received_zar, effective_rate, status, source, notes`
