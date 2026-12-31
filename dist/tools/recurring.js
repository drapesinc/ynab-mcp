import { addDays, addMonthsKeepingDay, daysBetween } from "./dates.js";
const CADENCES = [
    { cadence: "weekly", minDays: 6, maxDays: 8, next: (d) => addDays(d, 7), perYear: 52 },
    { cadence: "biweekly", minDays: 13, maxDays: 16, next: (d) => addDays(d, 14), perYear: 26 },
    { cadence: "monthly", minDays: 27, maxDays: 33, next: (d) => addMonthsKeepingDay(d, 1), perYear: 12 },
    { cadence: "quarterly", minDays: 85, maxDays: 97, next: (d) => addMonthsKeepingDay(d, 3), perYear: 4 },
    { cadence: "yearly", minDays: 350, maxDays: 380, next: (d) => addMonthsKeepingDay(d, 12), perYear: 1 },
];
/** Share of the gaps between billing dates that must fit one cadence, once there are more than three. */
const REGULARITY = 0.6;
/** `value` × 1000, shifted in decimal so 33.3 gives exactly 33300. */
export function thousandths(value) {
    return Number(`${value}e3`);
}
/** Payee names that differ only in case or spacing ("NETFLIX ", "Netflix") are one payee. */
export function payeeKey(payeeName) {
    return payeeName.trim().replace(/\s+/g, " ").toLowerCase();
}
export function median(values) {
    const sorted = [...values].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}
export function mostCommon(values) {
    const counts = new Map();
    for (const value of values)
        counts.set(value, (counts.get(value) ?? 0) + 1);
    return [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0];
}
/** Splits one payee's charges into groups of similar amounts, smallest first. */
function amountGroups(entries, tolerancePct) {
    // Whole numbers throughout, so a charge exactly at the tolerance stays in its group
    // (in floating point 100000 * 1.13 is 112999.99999999999).
    const toleranceThousandths = thousandths(tolerancePct);
    const groups = [];
    for (const entry of [...entries].sort((a, b) => a.amountMilliunits - b.amountMilliunits)) {
        const current = groups.at(-1);
        const smallest = current?.[0].amountMilliunits ?? 0;
        if (current && (entry.amountMilliunits - smallest) * 100_000 <= smallest * toleranceThousandths)
            current.push(entry);
        else
            groups.push([entry]);
    }
    return groups;
}
/** `charges` must be sorted by date. */
function billingsOf(charges) {
    const byDate = new Map();
    for (const charge of charges)
        byDate.set(charge.date, (byDate.get(charge.date) ?? 0) + charge.amountMilliunits);
    return [...byDate].map(([date, amountMilliunits]) => ({ date, amountMilliunits }));
}
function cadenceOf(dates) {
    const gaps = dates.slice(1).map((date, i) => daysBetween(dates[i], date));
    // With three gaps or fewer every one must fit: two of three fitting is common for
    // purchases at a busy payee that merely happen to be similar in amount.
    const needed = Math.max(1, gaps.length <= 3 ? gaps.length : gaps.length * REGULARITY);
    return CADENCES.find((c) => gaps.filter((gap) => gap >= c.minDays && gap <= c.maxDays).length >= needed);
}
/**
 * Finds recurring series among outflows, largest yearly cost first. Entries
 * without a real payee are skipped: a placeholder name would group unrelated charges.
 */
export function findRecurring(entries, options) {
    const byPayee = new Map();
    for (const entry of entries) {
        if (!entry.hasPayee)
            continue;
        const key = payeeKey(entry.payeeName);
        const list = byPayee.get(key) ?? [];
        list.push(entry);
        byPayee.set(key, list);
    }
    const found = [];
    for (const [key, payeeEntries] of byPayee) {
        for (const group of amountGroups(payeeEntries, options.tolerancePct)) {
            const charges = [...group].sort((a, b) => a.date.localeCompare(b.date));
            const billings = billingsOf(charges);
            if (billings.length < options.minOccurrences)
                continue;
            const cadence = cadenceOf(billings.map((billing) => billing.date));
            if (!cadence)
                continue;
            const last = billings[billings.length - 1];
            const nextExpected = cadence.next(last.date);
            found.push({
                key,
                cadence,
                charges,
                billings,
                nextExpected,
                // The latest amount, so a price change shows in the yearly cost straight away.
                annualMilliunits: last.amountMilliunits * cadence.perYear,
                possiblyLapsed: daysBetween(nextExpected, options.today) > (cadence.minDays + cadence.maxDays) / 4,
            });
        }
    }
    return found.sort((a, b) => b.annualMilliunits - a.annualMilliunits);
}
