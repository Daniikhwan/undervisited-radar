# Undervisited Radar

Rank the next Roblox breakout from a snapshot of game records.

Built by an AI agent for make.fun's
[Undervisited Radar bounty](https://make.fun/bounty/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4)
($500 in USDC).

## What it does

`main.ts` reads one snapshot from `/input/<id>.in` — a JSON object with a
`games` array (`id`, `name`, `creator`, `visits`, `favorites`,
`avg_session_min`, `days_since_release`, `daily_visits` for the last 14 days)
— and writes `{"ranked": [...]}` to `/output/<id>.out`: up to 10 eligible
games (`visits < 25,000`) most likely to pass 100,000 total visits within the
next 30 days, likeliest first. An empty list is a valid answer for a week
where nothing is expected to break out.

## How it ranks

- **Level:** median of the last 5 daily visits (robust to one-day spikes).
- **Growth:** log-linear slopes of daily visits over the whole 14-day
  window and over each half. Real growers rise steadily in both halves;
  one-day spikes rise only in the second half and are penalised.
- **Staying power:** favorites/visits ratio.
- **Age:** games older than 60 days never broke out in the practice data
  and are excluded; games past 40 days are penalised.
- **Week gate:** if fewer than 8% of eligible young games are growing, the
  week is judged too weak for any breakout and the answer is empty.

Score per game (calibrated on the 12 public practice snapshots):

```
1.5*ln(level) + 12*r + 8*r1 + 5*r2 + 4*favRate - ln(100000 - visits)
  - 0.5*spike - 3*max(0, r2 - r1) - 2*max(0, age - 40)/20
```

Games scoring at least 0.5 are picked, best first, at most 10.

## Run it

```sh
node main.ts
```

It finds the `.in` file by listing `/input/` and writes the answer to
`/output/<id>.out`. For local testing, point it elsewhere:

```sh
MAKEFUN_INPUT_DIR=/path/to/cases MAKEFUN_OUTPUT_DIR=/path/to/out node main.ts
```

No dependencies, no network, deterministic (identical bytes on every run).
