# Groundwork

A continuously scanned index of Solana tokens, graded on public evidence that
someone is building: commit history, releases, website and token safety.

## Run it

```bash
npm install
npm run build
npm run start
```

The scanner starts with the server and keeps running while it is up. The index
is stored in `data/groundwork.db` (SQLite, built into Node 22.5+).

## How it works

- `lib/scanner.ts` runs four paced jobs: market data (Jupiter, in bulk), code
  links (CoinGecko), the project's website, and GitHub history.
- `lib/score.ts` holds every scoring rule and weight in one file.
- `app/page.tsx` is the index; `app/t/[mint]/page.tsx` is a token's report.

## Keys

None are needed. Without a `GITHUB_TOKEN` the scanner can read about a dozen
repositories an hour (GitHub's public limit of 60 requests); with one it reads
thousands. Copy `.env.example` to `.env.local` to set it.

## Known limits

- Only public code counts. A project that builds in private scores low.
- The link from a token to a repository comes from CoinGecko or the project's
  site. Unconfirmed links are marked and count for three quarters.
- Tokenised stocks, stablecoins and staking tokens are left out of the list.
- A score is evidence of work, not a prediction of price or advice to buy.
