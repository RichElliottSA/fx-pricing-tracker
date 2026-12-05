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

### Mid-market rate

`mid_market_rate` is the European Central Bank reference rate, from [Frankfurter](https://frankfurter.dev) (free, no key, `api.frankfurter.dev`). The ECB publishes once per working day at about 16:00 CET, so a 10:00 UK run gets the **previous working day's** rate, and a Monday run gets Friday's. `mid_market_date` records which day the rate is from. It's a reference point, not a live rate.

### Weekend flag

`is_weekend` is `yes` when the run happened on a Saturday or Sunday, UK time. Some providers (e.g. Revolut) charge extra out of hours, so weekend rows aren't directly comparable with weekday ones. The scheduled job only runs on weekdays, so `yes` rows come from manual runs.

## Automatic daily run (GitHub Actions)

`.github/workflows/fx-tracker.yml` runs the tracker **every weekday at 10:00 UK time** and commits the updated `fx_prices.csv` back to the branch it ran on.

- GitHub's schedules use UTC only, so the workflow is scheduled for both 09:00 and 10:00 UTC. A gate step keeps whichever is 10:00 or later in the UK and skips the other, so it follows BST/GMT automatically.
- GitHub often starts scheduled jobs a few minutes late, sometimes longer at busy times.
- To run it straight away: **Actions** tab → *Daily FX price check* → **Run workflow**.
- If a provider fails, the other rows are still saved and the run is marked failed, so GitHub emails you.

## CSV columns

`date, timestamp_utc, is_weekend, provider, exchange_rate, mid_market_rate, mid_market_date, fee_gbp, send_amount_gbp, total_paid_gbp, amount_received_zar, effective_rate, status, source, notes`

## Website (GitHub Pages)

`site/` is a static page (plain HTML, CSS and JavaScript, no build step and no libraries). It reads `fx_prices.csv` and shows:

- the latest results as a ranked table, with the best provider highlighted
- a line chart of rand received per provider over time (30 days / 90 days / all), plus the same data as a table

`.github/workflows/pages.yml` copies `site/` and `fx_prices.csv` into a folder and publishes it. It runs after every daily price check, whenever `site/` changes, and on demand from the Actions tab.

To preview locally, run this from the repository root and open http://localhost:8000/site/:

```bash
python3 -m http.server 8000
```
