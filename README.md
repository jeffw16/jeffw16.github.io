# jeffw16.github.io
## Pages

- [CoastFIRE Calculator](https://jeffw16.github.io/coastfire-calculator/) — `coastfire-calculator/`

### CoastFIRE calculator

Finds when you can stop contributing to your retirement accounts (401(k), 403(b),
457(b), TSP, IRAs, HSAs) and coast to retirement ("When can I retire?"), or the
contribution needed to retire by a given age ("What should I contribute?"). Inputs are remembered in your
browser, and **Copy link** shares the exact scenario in the URL (a link with parameters defines the whole scenario).

Model assumptions: every amount is in today's dollars and every return is real (after inflation), compounded
monthly, with contributions at month end. FIRE number = spending less any Social Security / pension (which
offsets spending dollar for dollar from its start age), grossed up for an effective tax rate, divided by the safe
withdrawal rate. Retiring before the benefit starts needs extra for the bridge years: the full spending, grossed
up at its own tax rate (withdrawals then cover everything, with no benefit), funded at a safe real "bridge
return" (2% by default, about a TIPS ladder, and never above the portfolio's return) rather than the portfolio's
expected return. Below the withdrawal-rate field, retirements longer than 30 years (planning to age 95) get a
suggested lower rate: about 3.7% for 40 years, 3.5% for 50 and 3.3% for 60, from historical studies. Contributions can be dollars or a percent
of salary, with yearly real raises. The main contribution is your own money in a workplace plan (401(k), 403(b),
457(b), TSP): it alone earns the employer match and is capped at the 2026 IRS deferral limit for each year's age (catch-ups
included; the excess isn't counted, and in "What should I contribute?" a target that needs more is unreachable). With
the Mega Backdoor Roth on, going over the limit is only warned about. An optional
employer contribution (% of salary) is paid whether or not you contribute. Money for IRAs, HSAs and other accounts
goes in its own field: it is never matched and doesn't count toward workplace-plan limits (IRA and HSA limits
aren't modeled), and in "What should I contribute?" it is held fixed. If your plan allows a **Mega Backdoor Roth**, tick the option to enter after-tax
contributions separately from your basic (pre-tax / Roth) deferral: they aren't matched, don't count toward the
deferral limit, and are checked against the 2026 $72,000 limit on total additions (basic + employer + after-tax;
catch-up contributions excluded). The page shows the room left each year, charts the Mega Backdoor Roth part of
the balance, and estimates its share of the balance at retirement. In "What should I contribute?" the after-tax
amount is held fixed and only the basic contribution is solved. The 100%-of-compensation cap isn't modeled. Optionally, returns are simulated (1,000 seeded lognormal paths whose median
matches the chosen rate; per-portfolio volatility). Each preset's rate and volatility match the compound real return and
log-return spread of the same stock/bond mix in the 1928–2025 data below (a unit test keeps them within tolerance) for a likely range and chances of success. Or replay
history: real (after-inflation) returns of the S&P 500 and 10-year Treasuries, 1928–2025, mixed to match the
portfolio, starting in every year (later years wrap around to 1928) — with the worst start year named. Sources
(NYU/Damodaran returns, BLS CPI-U via FRED, December-to-December) are listed in `history.js`.

Retiring before 59½: by default, withdrawals until 59½ pay the 10% early-withdrawal penalty on top of the tax rate
(grossed up by 1 / (1 − tax − 10%), with each phase's tax rate), valued at the bridge return, so the FIRE number grows the
earlier you retire and the FIRE card shows how much of it is the penalty. An optional "Savings you can use before 59½"
(part of the current balance: taxable savings, Roth IRA contributions) is grown at the portfolio return and pays the
first of those withdrawals penalty-free, so only the share it leaves uncovered is penalized; the page shows what the
years to 59½ need and warns when those savings fall short before 55. "Withdrawals before 59½" can instead apply the
**Rule of 55** (no penalty when you retire at 55 or later; retiring earlier, the penalty applies until 59½), its
public-safety version at 50, or count early access as penalty-free (72(t) payments, a Roth conversion ladder,
governmental 457(b) money). The rule is applied to the whole balance, and the age test is your retirement age rather
than the calendar year you turn 55; 5-year Roth conversion waits aren't modeled.

The tax-rate field is a plain number (10% by default); with a benefit, it is the rate once the benefit starts and a
second field holds the rate for the bridge years before it (it follows the first in saves and links that don't
give it). Below them the calculator estimates both rates from your spending, benefit, filing status, state tax and
tax-free (Roth) share, using the 2025 federal brackets and standard
deduction (sources in `tax.js`), and "Fine-tune" opens a modal with the full breakdown. Capital gains rates,
itemized deductions and state deductions are not modeled.

The Social Security field can be filled by an "Estimate Social Security…" modal: your typical earnings, the age
you started working and your claiming age go through the 2026 SSA benefit formula (sources in `socialsecurity.js`),
counting zero-earning years if you retire before 35 years of work. The formula rises with average wages, so the
estimate grows the benefit by a real wage growth (1% a year by default) until you turn 62, assuming your earnings keep
pace with average wages. An optional cut applies the 77% of benefits projected to be payable once the retirement trust
fund runs out in 2033 (2025 Trustees Report) to the whole benefit. It covers your own retirement benefit only.

Code layout: pure, unit-tested modules (`calc.js`, `retirement.js`, `limits.js`, `scenario.js`,
`montecarlo.js`, `history.js`, `tax.js`, `socialsecurity.js`, `risk.js`, `format.js`, `persist.js`) and `app.js` for all DOM, storage and URL wiring; the
Monte Carlo work runs in `mc-worker.js`.

Run `npm install` once, then:

- `npm test` runs the unit tests (Node 22+; the page itself has no runtime dependencies).
- `npm run test:e2e` runs the Playwright browser tests against a local server. Chart.js is served from
  `node_modules`, so no network is needed. Set `PW_CHROMIUM=/path/to/chrome` to use an existing Chromium
  instead of Playwright's download (`npx playwright install chromium`).
- `npm run serve` serves the site at http://localhost:8765/ (override with `PORT`).

After editing anything in `coastfire-calculator/`, run `npm run stamp` to refresh the `?v=` cache-busting
hashes on its CSS/JS URLs (CI fails if they're stale), so browsers never mix cached and new files after a deploy.
