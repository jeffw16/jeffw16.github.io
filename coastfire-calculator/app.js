// UI wiring for the CoastFIRE calculator. All math lives in calc.js.
import {
  PORTFOLIOS,
  DEFAULT_PORTFOLIO_ID,
  DEFAULT_MAX_AGE,
  resolveReturn,
  resolveVolatility,
  convertContribution,
  DEFAULT_CONTRIBUTION,
  chartEndAge,
  buildSeries,
  splitAge,
} from "./calc.js?v=70d3c3c911";
import {
  requiredBalance,
  spendingFromRequired,
  benefitCoversSpending,
  earlyAccessGuidance,
  earlyAccessNeed,
  earlyPenaltyCost,
  EARLY_ACCESS_AGE,
  EARLY_ACCESS_OPTIONS,
  suggestedWithdrawalRate,
  PLAN_TO_AGE,
} from "./retirement.js?v=70d3c3c911";
import { IRS_LIMITS } from "./limits.js?v=70d3c3c911";
import { computeScenario, sensitivity } from "./scenario.js?v=70d3c3c911";
import { createRiskRunner, describeRisk, riskTitle } from "./risk.js?v=70d3c3c911";
import { SS_YEAR, EARLIEST_AGE, LATEST_AGE, COUNTED_YEARS, MIN_YEARS, TRUST_FUND, estimateBenefit } from "./socialsecurity.js?v=70d3c3c911";
import { TAX_YEAR, FILING_STATUSES, estimateRates } from "./tax.js?v=70d3c3c911";
import { parseAmount, groupDigits, formatWithCaret, deleteAcrossComma, formatAge, formatAgeParts, formatAgeOrNote, contributionLabel } from "./format.js?v=70d3c3c911";
import { STORAGE_KEY, serializeState, parseSavedState, isDefaultState, savedKeys, encodeQuery, decodeQuery, followDefaults, fillFollowers } from "./persist.js?v=70d3c3c911";

const $ = (id) => document.getElementById(id);
const form = $("inputs");

const money = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
const moneyCompact = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", notation: "compact", maximumFractionDigits: 1 });
const pct = new Intl.NumberFormat("en-US", { style: "percent", maximumFractionDigits: 1 });
const moneyCompact2 = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", notation: "compact", maximumFractionDigits: 2 });
const amountFormat = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });

let chart = null;
// Saved inputs are only overwritten once the user edits something, so opening a
// shared link doesn't replace the viewer's own remembered numbers.
let persist = true;

// ---------- Setup ----------

for (const p of PORTFOLIOS) {
  $("portfolio").add(new Option(`${p.label} (${pct.format(p.rate)})`, p.id, false, p.id === DEFAULT_PORTFOLIO_ID));
}
$("portfolio").add(new Option("Custom…", "custom"));

// Comma-group dollar inputs as the user types, keeping the caret in place.
for (const el of form.querySelectorAll("[data-amount]")) {
  // Make Backspace/Delete next to a comma remove the neighbouring digit.
  el.addEventListener("beforeinput", (e) => {
    const direction = { deleteContentBackward: "backward", deleteContentForward: "forward" }[e.inputType];
    if (!direction || el.selectionStart !== el.selectionEnd) return;
    const edit = deleteAcrossComma(el.value, el.selectionStart, direction);
    if (!edit) return;
    e.preventDefault();
    el.value = edit.value;
    el.setSelectionRange(edit.caret, edit.caret);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
  el.addEventListener("input", () => {
    const { value, caret } = formatWithCaret(el.value, el.selectionStart ?? el.value.length);
    if (value === el.value) return;
    el.value = value;
    el.setSelectionRange(caret, caret);
  });
  el.addEventListener("blur", () => { el.value = groupDigits(el.value).replace(/\.$/, ""); });
}

// Keep spending and the FIRE number in sync. The FIRE number is what the
// calculation uses; editing it directly back-fills spending. Everything that
// changes the amount needed at the traditional retirement age re-derives it.
const setAmount = (id, value) => { if (Number.isFinite(value)) $(id).value = groupDigits(String(Math.round(value))); };
const FIRE_DRIVERS = ["spending", "swr", "taxRate", "bridgeTaxRate", "bridgeReturn", "benefit", "benefitAge", "earlyAccess", "earlyAccessible", "age", "retirementAge", "portfolio", "returnModel", "customReturn", "customVolatility"];
for (const id of FIRE_DRIVERS) {
  $(id).addEventListener("input", syncFire);
  $(id).addEventListener("change", syncFire);
}
$("fire").addEventListener("input", () => {
  const spending = spendingFromRequired({ ...needAt(num("retirementAge")), required: num("fire") });
  if (Number.isFinite(spending)) setAmount("spending", spending);
});

// Switching $ <-> % converts the amounts using salary (or falls back to a typical value;
// 0 for the Mega Backdoor Roth and other-account amounts).
let lastUnit = form.elements.contributionUnit.value;
// The converted amounts describe the same plan, so the update that follows a unit
// switch refreshes the risk card without dimming it.
let unitSwitched = false;
for (const radio of form.elements.contributionUnit) {
  radio.addEventListener("change", () => {
    const to = form.elements.contributionUnit.value;
    const convert = (id, fallback) => {
      const converted = convertContribution({ amount: num(id), from: lastUnit, to, salary: num("salary") });
      const amount = Number.isFinite(converted) ? converted : fallback;
      $(id).value = groupDigits(String(to === "usd" ? Math.round(amount) : Math.round(amount * 100) / 100));
    };
    convert("contribution", DEFAULT_CONTRIBUTION[to]);
    convert("megaContribution", 0);
    convert("otherContribution", 0);
    lastUnit = to;
    unitSwitched = true;
  });
}

$("reset").addEventListener("click", () => {
  applyFormValues(DEFAULTS);
  persist = true;
  update();
});

// A unit radio fires "input" before its "change" converts the amounts; skip it so
// the old amounts are never read in the new unit. Also skip events that change
// nothing, like the "change" a text field fires on blur after its "input"s.
const onEdit = (e) => {
  if (e.type === "input" && e.target.name === "contributionUnit") return;
  if (JSON.stringify(readFormValues()) === lastRendered) return;
  persist = true;
  update();
};
form.addEventListener("input", onEdit);
form.addEventListener("change", onEdit);
form.addEventListener("submit", (e) => e.preventDefault());
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => { chart?.destroy(); chart = null; update(); });


// ---------- Saved values ----------

// Form fields remembered in localStorage, by name.
const FIELDS = ["mode", "age", "balance", "contribution", "targetAge", "retirementAge", "salary", "contributionUnit", "matchRate", "matchCap", "raise", "spending", "swr", "taxRate", "bridgeTaxRate", "bridgeReturn", "benefit", "benefitAge", "earlyAccess", "earlyAccessible", "fire", "portfolio", "returnModel", "customReturn", "customVolatility", "filingStatus", "stateTax", "rothShare", "ssEarnings", "ssStartAge", "ssWageGrowth", "ssCut", "megaBackdoor", "megaContribution", "otherContribution", "employerContribution"];
const ALLOWED = { mode: ["contribution", "target"], contributionUnit: ["usd", "pct"], megaBackdoor: ["off", "on"], ssCut: ["off", "on"], returnModel: ["fixed", "montecarlo", "historical"], earlyAccess: EARLY_ACCESS_OPTIONS.map((o) => o.id), filingStatus: FILING_STATUSES.map((s) => s.id), portfolio: [...PORTFOLIOS.map((p) => p.id), "custom"] };

// Checkboxes are saved as "on" / "off".
const isCheckbox = (name) => form.elements[name].type === "checkbox";

function defaultValueOf(name) {
  if (name === "mode" || name === "contributionUnit") return [...form.elements[name]].find((r) => r.defaultChecked).value;
  if (isCheckbox(name)) return form.elements[name].defaultChecked ? "on" : "off";
  if (name === "portfolio") return DEFAULT_PORTFOLIO_ID;
  if (form.elements[name] instanceof HTMLSelectElement) return [...form.elements[name].options].find((o) => o.defaultSelected).value;
  return form.elements[name].defaultValue;
}

const DEFAULTS = Object.freeze(Object.fromEntries(FIELDS.map((n) => [n, defaultValueOf(n)])));
// The bridge-years tax rate defaults to the main tax rate in saves and links that don't give it.
const FOLLOWS = Object.freeze({ bridgeTaxRate: "taxRate" });

// How each field's text is validated in a shared link.
const KINDS = Object.fromEntries([
  ...[...form.querySelectorAll("[data-amount]")].map((el) => [el.name, "amount"]),
  ...[...form.querySelectorAll('input[type="number"]')].map((el) => [el.name, "number"]),
]);

function readFormValues() {
  return Object.fromEntries(FIELDS.map((n) => [n, isCheckbox(n) ? (form.elements[n].checked ? "on" : "off") : form.elements[n].value]));
}

function applyFormValues(values) {
  for (const n of FIELDS) {
    if (isCheckbox(n)) form.elements[n].checked = values[n] === "on";
    else form.elements[n].value = values[n];
  }
  lastUnit = form.elements.contributionUnit.value;
}

// Storage can be unavailable (private mode, blocked site data); the page works without it.
function loadSaved() {
  try { return localStorage.getItem(STORAGE_KEY); } catch { return null; }
}

// Keep the address bar in step with the inputs (only fields that differ from the defaults).
let urlTimer = null;
function scheduleUrlSync(values) {
  clearTimeout(urlTimer);
  urlTimer = setTimeout(() => {
    try { history.replaceState(null, "", location.pathname + encodeQuery(values, followDefaults(DEFAULTS, values, FOLLOWS), KINDS) + location.hash); } catch { /* ignore */ }
  }, 300);
}

function shareUrl(values) {
  const url = new URL(location.href);
  url.search = encodeQuery(values, followDefaults(DEFAULTS, values, FOLLOWS), KINDS);
  url.hash = "";
  return url.href;
}

function legacyCopy(text) {
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.style.cssText = "position:fixed;opacity:0";
  document.body.append(area);
  area.select();
  try { return document.execCommand("copy"); } catch { return false; } finally { area.remove(); }
}

let copyTimer = null;
$("copyLink").addEventListener("click", async () => {
  const url = shareUrl(readFormValues());
  let ok = true;
  try { await navigator.clipboard.writeText(url); } catch { ok = legacyCopy(url); }
  $("copyLink").textContent = ok ? "Copied ✓" : "Copy failed";
  $("copyStatus").textContent = ok ? "Link copied" : "Couldn't copy the link";
  clearTimeout(copyTimer);
  copyTimer = setTimeout(() => { $("copyLink").textContent = "Copy link"; $("copyStatus").textContent = ""; }, 2000);
});

function saveValues(values) {
  try {
    if (isDefaultState(values, DEFAULTS)) localStorage.removeItem(STORAGE_KEY);
    else localStorage.setItem(STORAGE_KEY, serializeState(values));
  } catch { /* ignore */ }
}

// ---------- Read inputs ----------

function num(id) {
  const el = $(id);
  if ("amount" in el.dataset) return parseAmount(el.value);
  return el.value.trim() === "" ? NaN : Number(el.value);
}

const numOr0 = (id) => { const v = num(id); return Number.isFinite(v) ? v : 0; };

// Inputs that determine the balance needed to retire at a given age.
function needAt(retireAge) {
  return {
    spending: num("spending"),
    taxRate: num("taxRate") / 100,
    bridgeTaxRate: num("bridgeTaxRate") / 100,
    swr: num("swr") / 100,
    benefit: numOr0("benefit"),
    benefitAge: num("benefitAge"),
    retireAge,
    annualReturn: resolveReturn($("portfolio").value, num("customReturn") / 100),
    bridgeReturn: num("bridgeReturn") / 100,
    earlyAccess: $("earlyAccess").value,
    age: num("age"),
    accessible: numOr0("earlyAccessible"),
  };
}

/** Lock the FIRE number when a benefit that has started covers all spending. */
function setFireLock(covered, benefitAge) {
  $("fire").readOnly = covered;
  $("fireHint").textContent = covered
    ? `Your benefit covers your spending from age ${benefitAge}, so no retirement balance is needed.`
    : FIRE_HINT;
}

/** Recompute the FIRE number from spending and the other retirement inputs. */
function syncFire() {
  const need = needAt(num("retirementAge"));
  const covered = benefitCoversSpending(need);
  setFireLock(covered, need.benefitAge);
  const required = covered ? 0 : requiredBalance(need);
  if (Number.isFinite(required)) setAmount("fire", required);
}
const FIRE_HINT = $("fireHint").textContent;
const CONTRIBUTION_HINT = $("contributionHint").textContent;
const CONTRIBUTION_HINT_MEGA = "Your pre-tax or Roth deferral to your workplace plan, up to the IRS limit. Add after-tax money under Mega Backdoor Roth.";

function readInputs() {
  const portfolio = $("portfolio").value;
  return {
    mode: form.elements.mode.value,
    age: num("age"),
    balance: num("balance"),
    contribution: num("contribution"),
    contributionUnit: form.elements.contributionUnit.value,
    megaBackdoor: $("megaBackdoor").checked,
    megaContribution: num("megaContribution"),
    otherContribution: num("otherContribution"),
    salary: num("salary"),
    matchRate: numOr0("matchRate") / 100,
    matchCap: numOr0("matchCap") / 100,
    employerRate: numOr0("employerContribution") / 100,
    raise: numOr0("raise") / 100,
    retirementAge: num("retirementAge"),
    targetAge: num("targetAge"),
    spending: num("spending"),
    swr: num("swr") / 100,
    taxRate: num("taxRate") / 100,
    bridgeTaxRate: num("bridgeTaxRate") / 100,
    bridgeReturn: num("bridgeReturn") / 100,
    benefit: numOr0("benefit"),
    benefitAge: num("benefitAge"),
    fire: num("fire"),
    earlyAccessible: numOr0("earlyAccessible"),
    earlyAccess: $("earlyAccess").value,
    portfolio,
    annualReturn: resolveReturn(portfolio, num("customReturn") / 100),
    returnModel: $("returnModel").value,
    volatility: resolveVolatility(portfolio, num("customVolatility") / 100),
  };
}

/** Highest tax rate on withdrawals the calculator accepts (60%), so tax plus the 10% penalty stays below 100%. */
const MAX_TAX_RATE = 0.6;

function validate(i) {
  const problems = [];
  // `blocking: false` flags a field without stopping the calculator, for optional estimators.
  const check = (id, ok, msg, { blocking = true } = {}) => {
    $(id).setAttribute("aria-invalid", String(!ok));
    if (!ok && blocking) problems.push(msg);
  };
  check("age", Number.isFinite(i.age) && i.age >= 16 && i.age < DEFAULT_MAX_AGE, "Enter a current age between 16 and 99.");
  check("balance", Number.isFinite(i.balance) && i.balance >= 0, "Enter your current retirement balance (0 or more).");
  check("retirementAge", Number.isFinite(i.retirementAge) && i.retirementAge > i.age && i.retirementAge <= DEFAULT_MAX_AGE,
    "Retirement age must be after your current age and at most 100.");
  if (i.mode === "contribution") {
    check("contribution", Number.isFinite(i.contribution) && i.contribution >= 0, "Enter a contribution (0 or more).");
    $("targetAge").setAttribute("aria-invalid", "false");
  } else {
    check("targetAge", Number.isFinite(i.targetAge) && i.targetAge > i.age && i.targetAge <= DEFAULT_MAX_AGE,
      "Target retirement age must be after your current age and at most 100.");
    $("contribution").setAttribute("aria-invalid", "false");
  }
  check("megaContribution", !i.megaBackdoor || (Number.isFinite(i.megaContribution) && i.megaContribution >= 0),
    "Enter a Mega Backdoor Roth contribution (0 or more).");
  check("otherContribution", Number.isFinite(i.otherContribution) && i.otherContribution >= 0,
    "Enter an IRA, HSA and other accounts contribution (0 or more).");
  check("salary", i.contributionUnit !== "pct" || i.salary > 0, "Enter your annual salary to contribute a percentage of it.");
  check("matchRate", i.matchRate >= 0 && i.matchRate <= 1, "Enter an employer match from 0% to 100%.");
  check("matchCap", i.matchCap >= 0 && i.matchCap <= 1, "Enter a match limit from 0% to 100% of salary.");
  check("employerContribution", i.employerRate >= 0 && i.employerRate <= 1, "Enter an employer contribution from 0% to 100% of salary.");
  check("raise", i.raise >= -0.05 && i.raise <= 0.1, "Enter yearly raises from -5% to 10%.");
  check("spending", Number.isFinite(i.spending) && i.spending > 0, "Enter your expected annual spending in retirement.");
  check("swr", Number.isFinite(i.swr) && i.swr > 0, "Enter a withdrawal rate above 0%.");
  check("taxRate", Number.isFinite(i.taxRate) && i.taxRate >= 0 && i.taxRate <= MAX_TAX_RATE, "Enter a tax rate from 0% to 60%.");
  // The bridge tax rate only applies, and is only shown, with a benefit.
  check("bridgeTaxRate", !(i.benefit > 0) || (Number.isFinite(i.bridgeTaxRate) && i.bridgeTaxRate >= 0 && i.bridgeTaxRate <= MAX_TAX_RATE), "Enter a tax rate before your benefit starts from 0% to 60%.");
  check("bridgeReturn", Number.isFinite(i.bridgeReturn) && i.bridgeReturn >= -0.05 && i.bridgeReturn <= 0.2, "Enter a bridge return from -5% to 20%.");
  check("stateTax", Number.isFinite(num("stateTax")) && num("stateTax") >= 0 && num("stateTax") <= 20, "Enter a state tax rate from 0% to 20%.", { blocking: false });
  check("rothShare", Number.isFinite(num("rothShare")) && num("rothShare") >= 0 && num("rothShare") <= 100, "Enter a tax-free share from 0% to 100%.", { blocking: false });
  check("benefit", Number.isFinite(i.benefit) && i.benefit >= 0, "Enter a benefit of $0 or more per year.");
  check("ssWageGrowth", Number.isFinite(num("ssWageGrowth")) && num("ssWageGrowth") >= -2 && num("ssWageGrowth") <= 3, "Enter a real wage growth from -2% to 3%.", { blocking: false });
  check("benefitAge", Number.isFinite(i.benefitAge) && i.benefitAge >= 50 && i.benefitAge <= DEFAULT_MAX_AGE, "Benefit start age must be between 50 and 100.");
  const covered = benefitCoversSpending({ spending: i.spending, benefit: i.benefit, benefitAge: i.benefitAge, retireAge: i.retirementAge });
  setFireLock(covered, i.benefitAge);
  check("fire", Number.isFinite(i.fire) && (covered ? i.fire >= 0 : i.fire > 0), "Enter a FIRE number above $0.");
  check("earlyAccessible", i.earlyAccessible >= 0 && (!(i.balance >= 0) || i.earlyAccessible <= i.balance),
    "Savings you can use before 59½ are part of your current balance, so they can't be more than it.");
  check("customReturn", i.portfolio !== "custom" || (Number.isFinite(num("customReturn")) && num("customReturn") > -100),
    "Enter a custom annual return.");
  check("customVolatility", !(i.returnModel === "montecarlo" && i.portfolio === "custom") || (num("customVolatility") >= 0 && num("customVolatility") <= 60),
    "Enter a yearly volatility from 0% to 60%.");
  return problems;
}

// ---------- Formatting ----------

function setCard(id, { label, value, unit = "", sub = "", good = false }) {
  const card = $(id);
  if (label !== undefined) card.querySelector(".card-label").textContent = label;
  const v = card.querySelector(".card-value");
  v.textContent = value;
  if (unit) {
    const u = document.createElement("span");
    u.className = "unit";
    u.textContent = unit;
    v.append(u);
  }
  v.classList.toggle("is-good", good);
  card.querySelector(".card-sub").textContent = sub;
}

const cardAge = (age) => {
  const { big, unit } = formatAgeParts(age);
  return { value: big, unit };
};

// ---------- Tax estimate ----------

const STATUS_LABEL = Object.fromEntries(FILING_STATUSES.map((s) => [s.id, s.label]));
const ratePercent = (rate) => `${(rate * 100).toFixed(1)}%`;
let taxEstimate = null;

/** The estimated rates for the current retirement inputs, or null while they're incomplete. */
function currentTaxEstimate(i) {
  const stateRate = num("stateTax") / 100;
  const taxFreeShare = num("rothShare") / 100;
  const retireAge = i.mode === "target" ? i.targetAge : i.retirementAge;
  if (!(i.spending > 0) || !Number.isFinite(i.benefit) || !Number.isFinite(retireAge) || !(stateRate >= 0 && stateRate <= 0.2) || !(taxFreeShare >= 0 && taxFreeShare <= 1)) return null;
  const status = $("filingStatus").value;
  return {
    ...estimateRates({ spending: i.spending, benefit: i.benefit, benefitAge: i.benefitAge, retireAge, status, stateRate, taxFreeShare }),
    status, stateRate, taxFreeShare,
  };
}

const sameRate = (rate, id) => Math.abs(rate * 100 - num(id)) < 0.05;

function renderTax(i) {
  taxEstimate = currentTaxEstimate(i);
  const text = $("taxEstimateText");
  const use = $("useTaxEstimate");
  const apply = $("applyTax");
  if (!taxEstimate) {
    text.textContent = "";
    use.hidden = true;
    apply.disabled = true;
    $("taxRows").replaceChildren();
    $("taxBridgeRows").replaceChildren();
    return;
  }
  const { rate, bridgeRate, hasBridge, status, stateRate } = taxEstimate;
  const matches = sameRate(rate, "taxRate") && (!hasBridge || sameRate(bridgeRate, "bridgeTaxRate"));
  const where = stateRate > 0 ? ` plus ${(stateRate * 100).toFixed(1).replace(/\.0$/, "")}% state tax` : "";
  const rates = hasBridge
    ? `${ratePercent(rate)} once your benefit starts and ${ratePercent(bridgeRate)} before it`
    : ratePercent(rate);
  text.textContent = `Estimated ${rates} for ${STATUS_LABEL[status].toLowerCase()}${where}, from your spending and ${TAX_YEAR} federal rules.`;
  use.hidden = matches;
  use.textContent = hasBridge ? "Use these estimates" : `Use ${ratePercent(rate)}`;
  apply.disabled = matches;
  apply.textContent = hasBridge ? "Use these rates" : "Use this rate";
  apply.title = matches ? (hasBridge ? "These rates are already applied" : "This rate is already applied") : "";
  if ($("taxDialog").open) fillTaxRows(i);
}

function fillRows(dl, rows) {
  dl.replaceChildren(...rows.map(([label, value], k) => {
    const row = document.createElement("div");
    if (k === rows.length - 1) row.className = "total";
    const dt = document.createElement("dt");
    dt.textContent = label;
    const dd = document.createElement("dd");
    dd.textContent = value;
    row.append(dt, dd);
    return row;
  }));
}

/** Breakdown rows for one phase's estimateRate result; `benefit` is that phase's benefit. */
function phaseRows(i, phase, benefit) {
  const { breakdown: b, rate } = phase;
  const { taxFreeShare } = taxEstimate;
  return [
    ["Spending you want after tax", money.format(i.spending)],
    ...(benefit > 0 ? [["Social Security / pension", money.format(benefit)]] : []),
    ["Withdrawal needed", money.format(b.withdrawal)],
    ...(taxFreeShare > 0 ? [["Taxable part of withdrawal", money.format(b.taxableWithdrawal)]] : []),
    ...(benefit > 0 ? [["Taxable Social Security", money.format(b.taxableBenefit)]] : []),
    [`Standard deduction${phase.over65 ? " (incl. age 65+)" : ""}`, money.format(b.deduction)],
    ["Taxable income", money.format(b.taxableIncome)],
    ["Federal tax", money.format(b.federal)],
    ...(b.state > 0 ? [["State tax", money.format(b.state)]] : []),
    ["Effective rate on withdrawals", ratePercent(rate)],
  ];
}

function fillTaxRows(i) {
  if (!taxEstimate) {
    $("taxRows").replaceChildren();
    $("taxBridgeRows").replaceChildren();
    $("taxPostHeading").hidden = true;
    $("taxBridgeHeading").hidden = true;
    $("taxBridgeRows").hidden = true;
    $("taxModalIntro").textContent = "Enter your spending and retirement age to estimate a tax rate.";
    $("taxModalNote").textContent = "";
    return;
  }
  const { post, bridge, hasBridge } = taxEstimate;
  fillRows($("taxRows"), phaseRows(i, post, i.benefit));
  $("taxPostHeading").hidden = !hasBridge;
  $("taxBridgeHeading").hidden = !hasBridge;
  $("taxBridgeRows").hidden = !hasBridge;
  if (hasBridge) fillRows($("taxBridgeRows"), phaseRows(i, bridge, 0));
  else $("taxBridgeRows").replaceChildren();
  $("taxModalIntro").textContent = hasBridge
    ? `${TAX_YEAR} federal brackets and standard deduction, applied to a year after your benefit starts and to a year before it. Everything here is an estimate, not tax advice.`
    : `${TAX_YEAR} federal brackets and standard deduction, applied to the year ${i.benefit > 0 ? "after your benefit starts" : "you retire"}. Everything here is an estimate, not tax advice.`;
  $("taxModalNote").textContent = i.benefit > 0
    ? "Your benefit is treated as Social Security, so part of it can be taxable. A pension would be fully taxable."
    : "";
}

function applyTaxEstimate() {
  if (!taxEstimate) return;
  const setRate = (id, rate) => { $(id).value = String(Math.round(rate * 1000) / 10); };
  setRate("taxRate", taxEstimate.rate);
  // With no bridge the second rate follows the first, ready for when a benefit is added.
  setRate("bridgeTaxRate", taxEstimate.bridgeRate);
  $("taxRate").dispatchEvent(new Event("input", { bubbles: true }));
}

$("useTaxEstimate").addEventListener("click", applyTaxEstimate);

/** Open `dialogId` from `openId`; `closeIds` close it, as do Escape and a click on the backdrop. Hides the opener without <dialog> support. */
function wireDialog(dialogId, openId, closeIds, onOpen) {
  const dialog = $(dialogId);
  if (typeof dialog.showModal !== "function") { $(openId).hidden = true; return dialog; }
  $(openId).addEventListener("click", () => { dialog.showModal(); onOpen(); });
  for (const id of closeIds) $(id).addEventListener("click", () => dialog.close());
  dialog.addEventListener("click", (e) => { if (e.target === dialog) dialog.close(); });
  return dialog;
}

wireDialog("taxDialog", "openTaxModal", ["closeTax", "closeTaxX"], () => fillTaxRows(readInputs()));
$("applyTax").addEventListener("click", () => { applyTaxEstimate(); $("taxDialog").close(); });

// ---------- Bridge years and withdrawal rate ----------

const TAX_LABEL = $("taxRateLabel").textContent;
const SWR_HINT = $("swrHint").textContent;

/** The bridge-year fields matter only with a benefit (retiring before it starts). */
function renderBridgeFields(i) {
  const withBenefit = i.benefit > 0;
  $("bridgeTaxField").hidden = !withBenefit;
  $("bridgeReturnField").hidden = !withBenefit;
  $("taxRateLabel").textContent = withBenefit ? "Effective tax rate once your benefit starts" : TAX_LABEL;
}

let swrSuggestion = NaN;

/** Suggest a lower withdrawal rate for retirements longer than 30 years. */
function renderSwr(i) {
  const retireAge = i.mode === "target" ? i.targetAge : i.retirementAge;
  swrSuggestion = suggestedWithdrawalRate(retireAge);
  const years = Math.round(PLAN_TO_AGE - retireAge);
  const hint = $("swrHint");
  const use = $("useSwr");
  if (!Number.isFinite(swrSuggestion) || years <= 30) {
    hint.textContent = SWR_HINT;
    use.hidden = true;
    return;
  }
  const higher = i.swr > swrSuggestion + 0.0005;
  const guideline = `about ${pct.format(swrSuggestion)} is a common guideline`;
  hint.textContent = `Retiring at ${retireAge} could mean ${years} years of withdrawals (to age ${PLAN_TO_AGE}). ` +
    (higher ? `For that long, ${guideline}.` : `You're at or below the ${pct.format(swrSuggestion)} guideline for that long.`);
  use.hidden = !higher;
  use.textContent = `Use ${pct.format(swrSuggestion)}`;
}

$("useSwr").addEventListener("click", () => {
  if (!Number.isFinite(swrSuggestion)) return;
  $("swr").value = String(Math.round(swrSuggestion * 1000) / 10);
  $("swr").dispatchEvent(new Event("input", { bubbles: true }));
});

// ---------- Social Security estimate ----------

let ssEstimate = null;
const pctOne = (value) => `${amountFormat.format(value)}%`;
const signedPercent = (x) => `${x >= 0 ? "+" : "\u2212"}${(Math.abs(x) * 100).toFixed(1)}%`;

function renderSs(i) {
  const dialog = $("ssDialog");
  const earnings = Number.isFinite(num("ssEarnings")) && num("ssEarnings") > 0 ? num("ssEarnings") : num("salary");
  const wageGrowth = num("ssWageGrowth") / 100;
  const cut = $("ssCut").checked;
  const retireAge = i.mode === "target" ? i.targetAge : i.retirementAge;
  ssEstimate = !Number.isFinite(retireAge) ? null : estimateBenefit({
    annualEarnings: earnings, startAge: num("ssStartAge"), retirementAge: retireAge, claimAge: i.benefitAge,
    currentAge: i.age, realWageGrowth: Number.isFinite(wageGrowth) ? wageGrowth : 0, payableShare: cut ? TRUST_FUND.payableShare : 1,
  });
  if (!dialog.open) return;
  $("applySs").disabled = !ssEstimate || !ssEstimate.eligible;
  $("ssCutHint").textContent = `The trust fund that pays retirement benefits is projected to run out in ${TRUST_FUND.depletionYear}; after that, taxes coming in would pay about ${Math.round(TRUST_FUND.payableShare * 100)}% of benefits unless Congress acts. This applies that share to your whole benefit.`;
  $("ssIntro").textContent = `${SS_YEAR} Social Security formula for your own retirement benefit, in today's dollars. An estimate, not your actual record.`;
  const rows = [];
  let note = "";
  if (!ssEstimate) {
    note = !Number.isFinite(retireAge)
      ? `Enter a valid ${i.mode === "target" ? "target retirement age" : "retirement age"} to estimate your benefit.`
      : !(i.benefitAge >= EARLIEST_AGE && i.benefitAge <= LATEST_AGE)
      ? `Social Security can start between ${EARLIEST_AGE} and ${LATEST_AGE}. Change "Benefit starts at age" to estimate it.`
      : "Enter your typical yearly earnings (or a salary under Contributions) and the age you started working.";
  } else {
    const e = ssEstimate;
    rows.push(
      [`Years of earnings (up to ${COUNTED_YEARS} count)`, String(e.years)],
      ["Yearly earnings counted", money.format(e.countedEarnings)],
      ["Average monthly earnings", money.format(e.aime)],
      [`Monthly benefit at full retirement age (67)${e.wageFactor !== 1 ? ", today's formula" : ""}`, money.format(e.todayPia)],
      ...(e.wageFactor !== 1
        ? [[`Growth with real wages until 62 (${Math.round(Math.max(0, EARLIEST_AGE - i.age))} years at ${pctOne(num("ssWageGrowth"))})`, signedPercent(e.wageFactor - 1)]]
        : []),
      [`Adjustment for claiming at ${i.benefitAge}`, `${(e.factor * 100).toFixed(1)}%`],
      ...(e.payableShare < 1
        ? [["Monthly benefit as scheduled", money.format(e.fullMonthly)], [`Cut if the trust fund runs out (to ${Math.round(e.payableShare * 100)}%)`, money.format(e.monthly - e.fullMonthly)]]
        : []),
      ["Monthly benefit", money.format(e.monthly)],
      ["Yearly benefit", money.format(e.annual)],
    );
    note = e.eligible
      ? e.years < COUNTED_YEARS ? `Only ${e.years} years of earnings are counted; the other ${COUNTED_YEARS - e.years} of the ${COUNTED_YEARS} averaged are zeros, which lowers the benefit.` : ""
      : `Social Security needs at least ${MIN_YEARS} years of earnings, so this plan wouldn't qualify.`;
  }
  $("ssRows").replaceChildren(...rows.map(([label, value], k) => {
    const row = document.createElement("div");
    if (k === rows.length - 1) row.className = "total";
    const dt = document.createElement("dt");
    dt.textContent = label;
    const dd = document.createElement("dd");
    dd.textContent = value;
    row.append(dt, dd);
    return row;
  }));
  $("ssNote").textContent = note + (note ? " " : "") + "Assumes your earnings keep pace with average wages and a birth year of 1960 or later. Your statement at ssa.gov/myaccount is more accurate.";
}

wireDialog("ssDialog", "openSsModal", ["closeSs", "closeSsX"], () => renderSs(readInputs()));
$("applySs").addEventListener("click", () => {
  if (!ssEstimate?.eligible) return;
  setAmount("benefit", ssEstimate.annual);
  $("benefit").dispatchEvent(new Event("input", { bubbles: true }));
  $("ssDialog").close();
});

// ---------- Update ----------

let lastRendered = null; // the form values update() last ran with, as JSON

function update() {
  const quiet = unitSwitched;
  unitSwitched = false;
  const values = readFormValues();
  lastRendered = JSON.stringify(values);
  if (persist) saveValues(values);
  scheduleUrlSync(values);
  $("reset").disabled = isDefaultState(values, DEFAULTS);

  const i = readInputs();
  renderTax(i);
  renderSs(i);
  renderBridgeFields(i);
  renderSwr(i);
  const isTarget = i.mode === "target";

  document.querySelectorAll("[data-mode]").forEach((el) => { el.hidden = el.dataset.mode !== i.mode; });
  const simulated = i.returnModel !== "fixed";
  $("customReturnField").hidden = i.portfolio !== "custom";
  $("customVolatilityField").hidden = !(i.returnModel === "montecarlo" && i.portfolio === "custom");
  $("cardRisk").hidden = !simulated;
  $("riskTitle").textContent = riskTitle(i.returnModel);
  $("portfolioNote").textContent = PORTFOLIOS.find((p) => p.id === i.portfolio)?.note ?? "Enter your own expected real (after-inflation) return.";

  const pctUnit = i.contributionUnit === "pct";
  const mega = i.megaBackdoor;
  $("contributionLabel").textContent = contributionLabel({ mega, pctUnit });
  $("contributionHint").textContent = mega ? CONTRIBUTION_HINT_MEGA : CONTRIBUTION_HINT;
  $("megaField").hidden = !mega;
  $("megaLabel").textContent = pctUnit ? "Mega Backdoor Roth (after-tax, % of salary)" : "Mega Backdoor Roth (after-tax) per month";
  $("otherLabel").textContent = pctUnit ? "IRA, HSA and other accounts (% of salary)" : "IRA, HSA and other accounts per month";
  for (const id of ["contributionAffix", "megaAffix", "otherAffix"]) {
    const affix = $(id);
    if (pctUnit) { delete affix.dataset.prefix; affix.dataset.suffix = "%"; }
    else { delete affix.dataset.suffix; affix.dataset.prefix = "$"; }
  }
  $("matchHint").hidden = !((i.matchRate > 0 || i.matchCap > 0) && !(i.salary > 0));
  $("employerHint").hidden = !(i.employerRate > 0 && !(i.salary > 0));

  const problems = validate(i);
  $("error").hidden = problems.length === 0;
  $("error").textContent = problems[0] ?? "";
  if (problems.length) { cancelRisk(); return; }

  const scenario = computeScenario(i);
  if (scenario.unreachable) {
    $("error").hidden = false;
    $("error").textContent = scenario.capped
      ? `That target can't be reached within the ${IRS_LIMITS.year} workplace-plan contribution limit. Add IRA, HSA or other money under Contributions, or turn on the Mega Backdoor Roth if your plan allows it.`
      : "That target can't be reached with these assumptions.";
    cancelRisk();
    return;
  }
  const { fire, requiredAt, coastNow, alreadyCoast, amount, schedule, monthlyContribution, matchMonthly, employerMonthly, megaMonthly, otherMonthly, params, coastAge, fireAge, coastMonth, over, capped, megaRoom, overAdditions, rothShare } = scenario;
  const amountText = (value, monthly) => (pctUnit
    ? `${amountFormat.format(value)}% of salary (${money.format(monthly)}/mo)`
    : `${money.format(monthly)}/mo`);
  const megaText = amountText(i.megaContribution, megaMonthly);
  const otherText = amountText(i.otherContribution, otherMonthly);
  const hasMega = megaMonthly > 0;
  const hasOther = otherMonthly > 0;
  const contributionText = (hasMega
    ? `${amountText(amount, monthlyContribution)} basic + ${megaText} Mega Backdoor Roth`
    : amountText(amount, monthlyContribution))
    + (hasOther ? ` + ${otherText} IRA/HSA` : "");
  // Employer money on top of yours: the match, then any contribution that doesn't depend on yours.
  const employerText = [matchMonthly > 0 && `${money.format(matchMonthly)}/mo match`, employerMonthly > 0 && `${money.format(employerMonthly)}/mo employer contribution`]
    .filter(Boolean).join(" and ");

  $("limitWarning").hidden = !(over || capped);
  if (over) {
    $("limitWarning").textContent = `Your basic contributions reach ${money.format(over.annual)}/yr at age ${over.age}, above the ${IRS_LIMITS.year} workplace-plan limit (401(k), 403(b), 457(b), TSP) of ${money.format(over.limit)}/yr for that age. Consider moving the rest to Mega Backdoor Roth contributions, an IRA, HSA or taxable account (enter IRA and HSA money under IRA, HSA and other accounts).`;
  } else if (capped) {
    $("limitWarning").textContent = `Your contributions would reach ${money.format(capped.annual)}/yr at age ${capped.age}, above the ${IRS_LIMITS.year} workplace-plan limit (401(k), 403(b), 457(b), TSP) of ${money.format(capped.limit)}/yr for that age, so they're capped at the limit and the rest isn't counted. Enter money for an IRA or HSA under IRA, HSA and other accounts, or turn on the Mega Backdoor Roth if your plan allows it.`;
  }
  $("megaWarning").hidden = !overAdditions;
  if (overAdditions) {
    $("megaWarning").textContent = `Your Mega Backdoor Roth contributions reach ${money.format(overAdditions.afterTax)}/yr at age ${overAdditions.age}, above the ${money.format(overAdditions.room)}/yr left that year under the ${IRS_LIMITS.year} limit of ${money.format(overAdditions.limit)}/yr on total contributions (basic, employer and after-tax).`;
  }
  $("megaHint").textContent = megaRoom === null ? "" : megaRoom > 0
    ? `Room this year: ${money.format(megaRoom)}/yr (${money.format(megaRoom / 12)}/mo) under the ${IRS_LIMITS.year} ${money.format(IRS_LIMITS.annualAdditions)} limit, after your basic contribution and employer money. Not matched by your employer.`
    : `No room this year: your basic contribution and employer money already use the ${IRS_LIMITS.year} ${money.format(IRS_LIMITS.annualAdditions)} limit.`;

  const coastCard = alreadyCoast
    ? { label: "CoastFIRE", value: "Reached ✓", good: true, sub: `You could stop contributing today and still retire at ${i.retirementAge}.` }
    : coastAge !== null
      ? { label: "CoastFIRE age", ...cardAge(coastAge), sub: `Then stop contributing and coast to ${i.retirementAge}.` }
      : { label: "CoastFIRE age", value: `Not by ${i.retirementAge}`, sub: "Contributions aren't enough to coast before retirement." };

  if (isTarget) {
    // What reaches the goal without the solved contribution: the fixed amounts and employer money.
    const fixed = ["Your current balance", hasMega && "Mega Backdoor Roth", hasOther && "IRA/HSA contributions", employerMonthly > 0 && "employer contribution"]
      .filter(Boolean);
    const fixedText = fixed.join(", ").replace(/, ([^,]*)$/, " and $1");
    setCard("cardPrimary", {
      label: contributionLabel({ mega, pctUnit, needed: true }),
      value: pctUnit ? `${amountFormat.format(amount)}%` : money.format(amount),
      unit: pctUnit ? "of salary" : "/ mo",
      good: amount === 0,
      sub: amount === 0
        ? `${fixedText} alone reach${fixed.length > 1 ? "" : "es"} your FIRE number by ${i.targetAge}${fireAge < i.targetAge - 1e-9 ? ` (on track for ${formatAge(fireAge)})` : ""}.`
        : [`To fully retire at ${i.targetAge}.`,
            pctUnit ? `That's ${money.format(monthlyContribution)}/mo to start.` : "",
            matchMonthly > 0 ? `Plus ${money.format(matchMonthly)}/mo employer match.` : "",
            employerMonthly > 0 ? `Plus ${money.format(employerMonthly)}/mo employer contribution.` : "",
            hasMega ? `Plus your ${megaText} Mega Backdoor Roth.` : "",
            hasOther ? `Plus your ${otherText} IRA/HSA.` : "",
            i.raise !== 0 ? `Grows ${pct.format(i.raise)}/yr.` : ""].filter(Boolean).join(" "),
    });
  } else {
    setCard("cardPrimary", fireAge !== null
      ? { label: "Full retirement age", ...cardAge(fireAge), good: fireAge === i.age,
          sub: fireAge === i.age ? "You've already hit your FIRE number." : `If you keep contributing ${contributionText}${employerText ? ` plus ${employerText}` : ""}.` }
      : { label: "Full retirement age", value: `Not by ${DEFAULT_MAX_AGE}`, sub: "Try a higher contribution or lower spending." });
  }
  setCard("cardSecondary", coastCard);

  // The FIRE number depends on the retirement age only when a benefit starts later
  // or withdrawals before 59½ pay the penalty.
  const fireCardAge = isTarget ? i.targetAge : fireAge ?? i.retirementAge;
  const fireNeeded = requiredAt(fireCardAge);
  const penaltyNeeded = penaltyPart(i, fireCardAge, fireNeeded);
  setCard("cardFire", {
    label: i.benefit > 0 || fireCardAge < EARLY_ACCESS_AGE ? `FIRE number (retire at ${splitAge(fireCardAge).years})` : "FIRE number",
    value: money.format(fireNeeded),
    sub: `${money.format(i.spending)}/yr spending at a ${pct.format(i.swr)} withdrawal rate`
      + (i.taxRate > 0 ? `, ${pct.format(i.taxRate)} tax` : "")
      + (i.benefit > 0 ? ` · ${money.format(i.benefit)}/yr benefit from ${i.benefitAge}` : "")
      + (penaltyNeeded > 0 ? ` · ${money.format(penaltyNeeded)} for the early-withdrawal penalty` : "")
      + (isTarget && fireAge !== null ? ` · reached at ${formatAge(fireAge)}` : ""),
  });

  const earlyAge = isTarget ? i.targetAge : fireAge ?? Infinity;
  const guidance = earlyAccessGuidance(earlyAge, i.earlyAccess);
  $("earlyNote").hidden = guidance === "none";
  $("earlyNote").textContent = guidance === "none" ? "" : earlyNote(guidance, i.earlyAccess, earlyAge, penaltyPart(i, earlyAge, requiredAt(earlyAge)));
  renderEarlyNeed(i, earlyAge, guidance);
  setCard("cardCoast", {
    value: money.format(coastNow),
    good: alreadyCoast,
    sub: alreadyCoast
      ? `You're ${money.format(i.balance - coastNow)} ahead.`
      : `You're ${money.format(coastNow - i.balance)} short at ${pct.format(i.annualReturn)} real return.`,
  });

  $("summary").innerHTML = summaryHtml({ ...i, contributionText, fire, coastAge, fireAge, alreadyCoast, rothShare });

  const endAge = chartEndAge({ age: i.age, retirementAge: i.retirementAge, fireAge });
  const series = buildSeries({ ...params, endAge, coastMonth, afterTax: hasMega ? schedule.afterTax : null });
  const milestones = [];
  if (!alreadyCoast && coastAge !== null) milestones.push({ x: coastAge, label: "Coast" });
  if (fireAge !== null) milestones.push({ x: fireAge, label: "FIRE" });
  chartContext = { series, milestones, scenario, inputs: i };
  drawChart(series, milestones, simulated ? lastBand : null);
  fillTable(series);
  fillSensitivity(i, sensitivity(i));
  if (simulated) requestRisk(i, { quiet });
  else cancelRisk();
}

/**
 * How much the years from retirement to 59½ need in money you can reach without the
 * 10% penalty, and whether the accessible savings entered cover it. Doesn't change the FIRE number.
 */
function renderEarlyNeed(i, retireAge, guidance) {
  const el = $("earlyNeed");
  if (guidance === "none" || !Number.isFinite(retireAge)) { el.hidden = true; return; }
  const e = earlyAccessNeed({ ...i, retireAge, accessible: i.earlyAccessible });
  // Nothing to bridge when a Rule of 55 that applies, or another penalty-free route, is chosen.
  if (!(e.months > 0)) { el.hidden = true; return; }
  const { years: y, months: m } = splitAge(e.months / 12);
  const span = `${y} year${y === 1 ? "" : "s"}${m ? ` ${m} month${m === 1 ? "" : "s"}` : ""}`;
  const retireText = formatAge(retireAge);
  const unlock = String(EARLY_ACCESS_AGE).replace(".5", "½");
  const until = e.months < Math.round((EARLY_ACCESS_AGE - retireAge) * 12) ? "the Rule of 55 applies" : unlock;
  let text = `Retiring at ${retireText} leaves ${span} until ${until}. Your withdrawals over that time come to about ${money.format(e.needed)} ` +
    `(valued at retirement, in today's dollars). Taken from a 401(k), 403(b) or IRA, they'd owe the 10% penalty, which your FIRE number counts on the part your savings below don't cover.`;
  if (i.earlyAccessible > 0) {
    text += ` Your ${money.format(i.earlyAccessible)} of savings you can use before ${unlock} should grow to about ${money.format(e.accessibleAtRetirement)} by then` +
      (e.shortfall > 0 ? `, ${money.format(e.shortfall)} short.` : ", enough to cover it.");
  }
  el.textContent = text;
  el.classList.toggle("warn", retireAge < 55 && i.earlyAccessible > 0 && e.shortfall > 0);
  el.hidden = false;
}

/** Dollars of the balance needed to retire at `retireAge` that go to the early-withdrawal penalty. */
function penaltyPart(i, retireAge, needed) {
  const need = { ...i, retireAge, accessible: i.earlyAccessible };
  const cost = earlyPenaltyCost(need);
  if (!(cost > 0)) return 0;
  const total = requiredBalance(need);
  return total > 0 && Number.isFinite(needed) ? (cost / total) * needed : 0;
}

const AVOID_PENALTY = "72(t) substantially equal payments, a Roth conversion ladder, governmental 457(b) money (no early-withdrawal penalty) or taxable savings";

function earlyNote(guidance, earlyAccess, retireAge, penalty) {
  const at = formatAge(retireAge);
  const cost = penalty > 0 ? ` That adds about ${money.format(penalty)} to your FIRE number.` : "";
  switch (guidance) {
    case "penalty":
      return `Retiring at ${at}, withdrawals until 59½ are counted with the 10% early-withdrawal penalty on top of income tax.${cost}`
        + (retireAge >= 55 ? " If you leave your employer in or after the year you turn 55, the Rule of 55 waives it for that employer's 401(k) or 403(b): choose it under Withdrawals before 59½." : "")
        + ` You can also avoid it with ${AVOID_PENALTY}.`;
    case "rule-of-55":
      return `Using the Rule of 55: leaving your job at ${at}, withdrawals from that employer's 401(k) or 403(b) are penalty-free. It doesn't cover IRAs or earlier employers' plans unless you roll them in before you leave, and the plan must allow partial withdrawals.`;
    case "rule-too-early":
      return `The Rule of 55 only applies if you leave your job in or after the year you turn ${earlyAccess === "rule50" ? 50 : 55}, so retiring at ${at} the 10% penalty is counted until 59½.${cost} You could bridge with ${AVOID_PENALTY}.`;
    case "penalty-free":
      return `Withdrawals before 59½ are counted as penalty-free. Make sure you have a way to get there: ${AVOID_PENALTY}.`;
    default:
      return "";
  }
}

function summaryHtml(s) {
  const esc = (t) => String(t).replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
  const b = (t) => `<strong>${esc(t)}</strong>`;
  const coast = s.alreadyCoast
    ? `You've already reached ${b("CoastFIRE")}: even with no more contributions, your balance should grow to ${b(money.format(s.fire))} by ${b(s.retirementAge)}.`
    : s.coastAge !== null
      ? `Contributing ${b(s.contributionText)}, you hit CoastFIRE at ${b(formatAge(s.coastAge))} and could stop contributing and still reach ${b(moneyCompact2.format(s.fire))} by ${b(s.retirementAge)}.`
      : `At ${b(s.contributionText)}, you won't reach CoastFIRE before ${b(s.retirementAge)}.`;
  const full = s.fireAge === null
    ? ` You wouldn't reach your full FIRE number of ${b(money.format(s.fire))} by ${DEFAULT_MAX_AGE}.`
    : s.fireAge === s.age
      ? ` You can already fully retire.`
      : ` Keep contributing and you can fully retire at ${b(formatAge(s.fireAge))}.`;
  const roth = s.rothShare > 0
    ? ` About ${b(pct.format(s.rothShare))} of your balance by then would be Mega Backdoor Roth money, tax-free in retirement (count it in the tax-free share under Fine-tune).`
    : "";
  return coast + full + roth;
}

// ---------- Simulated ups and downs ----------

// The simulation runs in a worker (about 50-100 ms of work), debounced while the
// user types. If workers aren't available it runs on the main thread instead.
let chartContext = null;   // what the chart was last drawn from
let lastBand = null;       // last percentile band, kept while a new one computes
let riskSeq = 0;
let riskTimer = null;
let riskWorker = null;
let workerFailed = false;
let syncRunner = null;
let pendingRisk = null;    // { id, inputs } of the request the worker is computing, if any

function cancelRisk() {
  clearTimeout(riskTimer);
  riskSeq++;
  pendingRisk = null;
  lastBand = null;
  $("cardRisk").classList.remove("is-busy");
}

function requestRisk(inputs, { quiet = false } = {}) {
  clearTimeout(riskTimer);
  const id = ++riskSeq;
  if (!quiet) $("cardRisk").classList.add("is-busy");
  riskTimer = setTimeout(() => dispatchRisk(id, inputs), 150);
}

function dispatchRisk(id, inputs) {
  const worker = getWorker(id, inputs);
  if (worker) {
    pendingRisk = { id, inputs };
    worker.postMessage({ id, inputs });
    return;
  }
  try {
    syncRunner ??= createRiskRunner();
    applyRisk(id, syncRunner(inputs), inputs);
  } catch (error) {
    // Leave the chart as it is rather than the card dimmed for good.
    console.warn("Simulation failed", error);
    if (id === riskSeq) $("cardRisk").classList.remove("is-busy");
  }
}

function getWorker(id, inputs) {
  if (workerFailed) return null;
  if (riskWorker) return riskWorker;
  try {
    riskWorker = new Worker(new URL("./mc-worker.js?v=70d3c3c911", import.meta.url), { type: "module" });
    riskWorker.onmessage = (event) => applyRisk(event.data.id, event.data.risk, chartContext?.inputs);
    riskWorker.onerror = () => {
      workerFailed = true;
      riskWorker = null;
      // Rerun the request the worker dropped, unless it was cancelled or superseded meanwhile.
      const lost = pendingRisk;
      pendingRisk = null;
      if (lost && lost.id === riskSeq) dispatchRisk(lost.id, lost.inputs);
    };
  } catch {
    workerFailed = true;
    return null;
  }
  return riskWorker;
}

function applyRisk(id, risk, inputs) {
  if (pendingRisk?.id === id) pendingRisk = null;
  if (id !== riskSeq || !chartContext || risk.unreachable) return; // a newer request superseded this one
  $("cardRisk").classList.remove("is-busy");
  const { rows, hint } = describeRisk(inputs, chartContext.scenario, risk);
  const esc = (t) => String(t).replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
  $("riskList").innerHTML = rows
    .map((r) => `<div><dt>${esc(r.label)}</dt><dd>${esc(r.value)}</dd>${r.note ? `<p class="risk-note">${esc(r.note)}</p>` : ""}</div>`)
    .join("");
  $("riskHint").textContent = hint;
  lastBand = risk.band;
  drawChart(chartContext.series, chartContext.milestones, lastBand);
}

// ---------- Chart ----------

function cssVar(name) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

// Draws dashed vertical lines at milestone ages (CoastFIRE, FIRE).
const milestonePlugin = {
  id: "milestones",
  afterDatasetsDraw(c, _args, opts) {
    const { ctx, chartArea: area, scales: { x } } = c;
    for (const m of opts.items ?? []) {
      if (m.x < x.min || m.x > x.max) continue;
      const px = x.getPixelForValue(m.x);
      ctx.save();
      ctx.strokeStyle = opts.color;
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(px, area.top);
      ctx.lineTo(px, area.bottom);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = opts.textColor;
      ctx.font = `600 11px ${getComputedStyle(document.body).fontFamily}`;
      ctx.textAlign = px > area.right - 40 ? "right" : "left";
      ctx.fillText(`${m.label} · ${splitAge(m.x).years}`, px + (ctx.textAlign === "left" ? 4 : -4), area.top + 12);
      ctx.restore();
    }
  },
};

// Legend order (dataset order differs: see the comment in drawChart).
const LEGEND_ORDER = [
  "With monthly contributions",
  "With contributions (median)",
  "Current balance only",
  "Contribute until coast, then stop",
  "Mega Backdoor Roth part",
  "CoastFIRE target",
  "Likely range (10th–90th percentile)",
];

function drawChart(series, milestones, band = null) {
  $("chartError").hidden = !!window.Chart;
  document.querySelector(".chart-wrap").hidden = !window.Chart;
  if (!window.Chart) return;
  const toPoints = (ys) => series.ages.map((x, k) => ({ x, y: ys[k] }));
  const hasPath = Boolean(series.coastPath);
  const n = series.ages.length;
  // With simulated returns the contribution line is the median path, with a band around it.
  const contribLine = band ? band.p50.slice(0, n) : series.withContrib;
  // Chart.js draws the first dataset on top, so the coast path comes before the
  // current-balance line (they coincide once you've already coasted); the
  // legend sort below puts it after.
  const datasets = [
    { label: band ? "With contributions (median)" : "With monthly contributions", data: toPoints(contribLine), borderColor: cssVar("--series-contrib") },
    { label: "Contribute until coast, then stop", data: hasPath ? toPoints(series.coastPath) : [], borderColor: cssVar("--series-coastpath"), borderDash: [2, 4], borderWidth: 3, borderCapStyle: "round" },
    { label: "Current balance only", data: toPoints(series.noContrib), borderColor: cssVar("--series-current") },
    { label: "CoastFIRE target", data: toPoints(series.coastTarget), borderColor: cssVar("--series-coast"), borderDash: [6, 4] },
    { label: "Mega Backdoor Roth part", data: series.afterTaxPart ? toPoints(series.afterTaxPart) : [], borderColor: cssVar("--series-mega") },
    // Band: the 90th percentile fills down to the 10th (the next dataset). Drawn last, so under the lines.
    { label: "Likely range (10th–90th percentile)", tooltipLabel: "90th percentile", data: band ? toPoints(band.p90.slice(0, n)) : [], borderColor: "transparent", backgroundColor: cssVar("--band"), fill: "+1", borderWidth: 0 },
    { label: "10th percentile", tooltipLabel: "10th percentile", data: band ? toPoints(band.p10.slice(0, n)) : [], borderColor: "transparent", backgroundColor: "transparent", fill: false, borderWidth: 0 },
  ].map((d) => ({ borderWidth: 2, backgroundColor: d.borderColor, pointRadius: 0, pointHoverRadius: 5, pointHoverBorderWidth: 2, pointHoverBorderColor: cssVar("--surface"), tension: 0, ...d }));

  // The 90th percentile can dwarf everything else; cap the axis near the main lines (the band is clipped).
  const yMax = band ? 1.6 * Math.max(...contribLine, ...series.coastTarget, ...series.noContrib) : undefined;

  if (chart) {
    chart.options.scales.y.max = yMax;
    chart.data.datasets.forEach((d, k) => { d.data = datasets[k].data; d.label = datasets[k].label; });
    chart.options.scales.x.max = series.ages.at(-1);
    chart.options.scales.x.min = series.ages[0];
    chart.options.plugins.milestones.items = milestones;
    chart.update("none");
    return;
  }

  const text2 = cssVar("--text-2");
  const grid = cssVar("--grid");
  Chart.defaults.font.family = getComputedStyle(document.body).fontFamily;
  chart = new Chart($("chart"), {
    type: "line",
    data: { datasets },
    plugins: [milestonePlugin],
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: false,
      interaction: { mode: "index", intersect: false },
      scales: {
        x: {
          type: "linear",
          min: series.ages[0],
          max: series.ages.at(-1),
          title: { display: true, text: "Age", color: text2 },
          ticks: { color: text2, stepSize: 5, precision: 0 },
          grid: { display: false },
          border: { color: grid },
        },
        y: {
          beginAtZero: true,
          max: yMax,
          ticks: { color: text2, callback: (v) => moneyCompact.format(v), maxTicksLimit: 6 },
          grid: { color: grid },
          border: { display: false },
        },
      },
      plugins: {
        milestones: { items: milestones, color: cssVar("--text-3"), textColor: text2 },
        legend: {
          position: "top",
          align: "start",
          labels: {
            color: cssVar("--text"), usePointStyle: true, pointStyle: "line", boxWidth: 24, padding: 16,
            // Hide entries with no data (no coast path, no band) and the band's lower edge.
            filter: (item, data) => data.datasets[item.datasetIndex].data.length > 0 && item.text !== "10th percentile",
            sort: (a, b) => LEGEND_ORDER.indexOf(a.text) - LEGEND_ORDER.indexOf(b.text),
          },
        },
        tooltip: {
          backgroundColor: cssVar("--surface"),
          titleColor: cssVar("--text"),
          bodyColor: cssVar("--text"),
          borderColor: cssVar("--border"),
          borderWidth: 1,
          padding: 10,
          usePointStyle: true,
          callbacks: {
            title: (items) => `Age ${items[0].parsed.x}`,
            label: (item) => ` ${item.dataset.tooltipLabel ?? item.dataset.label}: ${money.format(item.parsed.y)}`,
            labelPointStyle: () => ({ pointStyle: "line", rotation: 0 }),
          },
        },
      },
    },
  });
}

function fillTable(series) {
  const cell = (v) => (v === undefined ? "—" : money.format(v));
  $("megaColumn").hidden = !series.afterTaxPart;
  const megaCell = (k) => (series.afterTaxPart ? `<td>${cell(series.afterTaxPart[k])}</td>` : "");
  const rows = series.ages.map((a, k) =>
    `<tr><td>${a}</td><td>${cell(series.noContrib[k])}</td><td>${cell(series.withContrib[k])}</td><td>${cell(series.coastPath?.[k])}</td><td>${cell(series.coastTarget[k])}</td>${megaCell(k)}</tr>`);
  $("dataTable").tBodies[0].innerHTML = rows.join("");
}

// "If returns are different": the key results at the chosen return ±1%.
function fillSensitivity(i, rows) {
  const isTarget = i.mode === "target";
  const header = rows.map((r, k) => `<th scope="col">${k === 1 ? "As chosen" : `${pct.format(Math.abs(r.delta))} ${r.delta < 0 ? "lower" : "higher"}`} (${pct.format(r.rate)})</th>`).join("");
  $("sensitivity").tHead.innerHTML = `<tr><td></td>${header}</tr>`;
  const row = (label, cellOf) => `<tr><th scope="row">${label}</th>${rows.map((r) => `<td>${r.unreachable ? "—" : cellOf(r)}</td>`).join("")}</tr>`;
  const body = isTarget
    ? [row(contributionLabel({ mega: i.megaBackdoor, pctUnit: i.contributionUnit === "pct", needed: true }),
        (r) => (i.contributionUnit === "pct" ? `${amountFormat.format(r.amount)}% of salary` : `${money.format(r.amount)}/mo`))]
    : [
        row("CoastFIRE age", (r) => (r.alreadyCoast ? "Reached ✓" : formatAgeOrNote(r.coastAge, `Not by ${i.retirementAge}`))),
        row("Full retirement age", (r) => formatAgeOrNote(r.fireAge, `Not by ${DEFAULT_MAX_AGE}`)),
      ];
  $("sensitivity").tBodies[0].innerHTML = body.join("");
}

// ---------- Start ----------

// A link with parameters defines the whole scenario; otherwise use saved inputs, then defaults.
/**
 * Saves and links from before the bridge return existed hold a FIRE number that
 * priced the bridge years at the portfolio return, and those from before the
 * early-withdrawal penalty was counted hold one without it. When `fire` is exactly
 * such an old figure (so it wasn't typed by hand), re-derive it.
 */
function refreshOldFire(presentKeys) {
  const noBridgeReturn = !presentKeys.includes("bridgeReturn");
  const noEarlyAccess = !presentKeys.includes("earlyAccess");
  if (!noBridgeReturn && !noEarlyAccess) return;
  const need = needAt(num("retirementAge"));
  // Old figures predate the "savings you can use" field, so none of it counted then.
  const olds = [need.earlyAccess, ...(noEarlyAccess ? ["none"] : [])]
    .map((earlyAccess) => requiredBalance({ ...need, earlyAccess, accessible: 0, ...(noBridgeReturn ? { bridgeReturn: undefined } : {}) }));
  if (olds.some((old) => Number.isFinite(old) && Math.abs(Math.round(old) - num("fire")) <= 1)) syncFire();
}

const linkKeys = [...new URLSearchParams(location.search).keys()];
const fromLink = decodeQuery(location.search, DEFAULTS, ALLOWED, KINDS);
if (fromLink) {
  persist = false;
  applyFormValues(fillFollowers(fromLink, linkKeys, FOLLOWS));
  if (!linkKeys.includes("fire")) syncFire();
  else refreshOldFire(linkKeys);
} else {
  const saved = loadSaved();
  const keys = savedKeys(saved);
  applyFormValues(fillFollowers(parseSavedState(saved, DEFAULTS, ALLOWED), keys, FOLLOWS));
  // Data saved before taxes/benefits existed holds a FIRE number that ignores them; re-derive it.
  if (saved !== null && !keys.includes("taxRate")) syncFire();
  else if (saved !== null) refreshOldFire(keys);
}
if (window.Chart) update();
else window.addEventListener("load", update, { once: true });
