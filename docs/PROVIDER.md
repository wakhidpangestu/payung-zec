# Would anyone provide the money?

Every $100 ticket needs someone to set aside up to $30 and keep the ticket price when ZEC doesn't crash. This page works out what that person would have earned, using real ZEC prices since 2019.

**Short answer.** On past prices, yes. A ticket earned the provider $0.57 on average after payouts and the product fee, and every calendar year ended in profit. Two things can undo that: a crash week, which can cost almost half of the capital, and too few buyers. Nobody has bought a ticket with real money yet, so demand is the open question.

Run it yourself: `cd web && npm install && npm run provider`.

## One ticket at $2.19

$2.19 was the price on 24 December 2026.

| | |
|---|---|
| Buyer pays | $2.19 |
| Product fee, 10% | $0.22 |
| Provider keeps | $1.97 |
| Capital needed | $60, because the contract never promises more than half of what it holds |
| ZEC ends the week less than 20% down | Provider earns $1.97 |
| ZEC ends the week 50% down or worse | Provider pays $30 and loses $28.03, 47% of the $60 |

One full payout takes back the income of 14 quiet weeks at this price.

## What past prices say

We opened one batch every day from 19 June 2019 to 16 December 2026, 2,738 in all, with the site's price formula and the contract's rules. Averages are per ticket and leave out batches that were cancelled because the price moved more than 10% during the sale.

| Batches opened in | Ticket price | Paid out | Provider's profit | Batches that paid out |
|---|---|---|---|---|
| 2019, from June | $0.51 | $0.32 | $0.13 | 5.3% |
| 2020 | $1.11 | $0.51 | $0.48 | 4.4% |
| 2021 | $2.10 | $0.77 | $1.12 | 9.4% |
| 2022 | $0.84 | $0.57 | $0.18 | 8.3% |
| 2023 | $0.50 | $0.05 | $0.40 | 1.7% |
| 2024 | $0.60 | $0.14 | $0.40 | 4.0% |
| 2025 | $1.38 | $0.35 | $0.90 | 5.2% |
| 2026, to 16 December | $1.46 | $0.49 | $0.83 | 6.8% |
| **All** | **$1.07** | **$0.40** | **$0.57** | **5.6%** |

The average ticket had to cost $0.44 for the provider to break even. It cost $1.07.

## The worst weeks

| Sale opened | ZEC in the 7 days of cover | Ticket price | Payout | Provider's result per ticket | Share of the $60 |
|---|---|---|---|---|---|
| 4 March 2020 | −50.9% | $0.60 | $30.00 | −$29.46 | −49% |
| 15 May 2021 | −56.4% | $1.51 | $30.00 | −$28.64 | −48% |
| 28 January 2026 | −42.0% | $1.81 | $22.01 | −$20.38 | −34% |
| 24 November 2025 | −38.8% | $3.67 | $18.82 | −$15.52 | −26% |
| 8 June 2022 | −35.3% | $0.86 | $15.31 | −$14.53 | −24% |

All tickets in a batch lose together, so more buyers do not spread this risk. The loss on one batch is capped by the $30 limit, but the next batch can lose as well.

The formula looks back at recent price swings, so it does not see a crash coming. In March 2020 the ticket cost $0.60 and paid $30. That one loss needed 55 quiet weeks at the same price.

## What a $1,000 pool would have made

Two tickets a day, 16 running at a time, which is as much as $1,000 may carry. Profits are not reinvested.

| | June 2019 to December 2026 | Last 365 batches |
|---|---|---|
| Profit if every ticket sells | $2,872, about 38% a year | $610, about 61% a year |
| Profit if one in ten sells | about 3.8% a year | about 6.1% a year |
| Deepest fall from a peak, every ticket sold | $264 | $99 |

Selling all 16 tickets in one batch every eight days, instead of two a day, makes the deepest fall $171 to $635, depending on the first day. Opening small batches often is safer for the provider, but it leaves fewer tickets in each batch to hide among. That trade-off is not solved.

## What this does not show

- **Demand.** The 38% assumes every ticket sells. If one in ten sells, the return is no longer worth the risk of losing almost half in a week.
- **Buyers who know more.** The figures assume the same number of tickets every day. If the batches that lost money had sold 2.7 times as many tickets as the others, the profit would be zero.
- **Few crashes.** Batches overlap, so 2,738 batches hold only a small number of separate crashes, and just two reached the full $30. The next years can be worse than these.
- **Costs.** Gas, price updates and running the server are left out.
- **Other risks.** A bug in the contracts, a wrong price from Pyth or trouble with USDT would hit the provider too. No outside firm has audited the code.
- **Daily closes.** We use Binance's daily close. The contract reads Pyth at the exact second, so real results would differ a little.

## What it means for the buyer

On average, holders got back 37 cents of every dollar they paid. A ticket is insurance against a bad week, not a way to make money. It also means the price has room to come down: at half the margin over break-even, the average ticket would cost about $0.76 and the provider would still have earned about $0.28.

## What has to change before others can provide

In the prototype the owner of the contract is the only provider. Outsiders cannot deposit and share the profit. A real launch needs shared deposits, a way to withdraw between batches, and an audit.

## Source and method

- Prices: Binance ZECUSDT daily closes, 21 March 2019 to 24 December 2026, no missing days, from Binance's public archive. They are in `web/scripts/zec-history.json`. The first 90 days only feed the price formula.
- Order of events: price set at a day's close, one full day of sale, then seven days of cover.
- Ticket price: the same function the site uses, `premium` in `web/src/price.ts`. Payout: the same rule as `payoutFor` in the contract.
- The formula was written in December 2026. We did not tune it on this longer history, but we did know that ZEC had fallen hard before.
