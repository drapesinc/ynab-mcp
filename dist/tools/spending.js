import { toDollars } from "./money.js";
export const UNCATEGORIZED = "Uncategorized";
const UNKNOWN_PAYEE = "Unknown payee";
/**
 * YNAB's built-in payees for its own balance entries and corrections, which the
 * API exposes only by name. Their transactions are neither spending nor income.
 */
export const BALANCE_ADJUSTMENT_PAYEE_NAMES = new Set([
    "Starting Balance",
    "Manual Balance Adjustment",
    "Reconciliation Balance Adjustment",
]);
/**
 * Flattens transactions into lines up to untilDate, dropping deleted rows and
 * deleted split parts. A split's own amount duplicates its parts, so only the
 * parts are kept; a split whose parts are all deleted counts as a plain transaction.
 */
export function flattenTransactions(transactions, untilDate) {
    const lines = [];
    for (const transaction of transactions) {
        if (transaction.deleted)
            continue;
        if (untilDate && transaction.date > untilDate)
            continue;
        const payeeName = transaction.payee_name || UNKNOWN_PAYEE;
        const common = {
            transactionId: transaction.id,
            date: transaction.date,
            transactionPayeeName: transaction.payee_name ?? null,
            accountId: transaction.account_id,
        };
        const subtransactions = (transaction.subtransactions ?? []).filter((sub) => !sub.deleted);
        if (subtransactions.length > 0) {
            for (const sub of subtransactions) {
                lines.push({
                    ...common,
                    amountMilliunits: sub.amount,
                    categoryId: sub.category_id ?? null,
                    categoryName: sub.category_name || UNCATEGORIZED,
                    payeeName: sub.payee_name || payeeName,
                    hasPayee: Boolean(sub.payee_name || transaction.payee_name),
                    transferAccountId: sub.transfer_account_id ?? null,
                });
            }
            continue;
        }
        lines.push({
            ...common,
            amountMilliunits: transaction.amount,
            categoryId: transaction.category_id ?? null,
            categoryName: transaction.category_name || UNCATEGORIZED,
            payeeName,
            hasPayee: Boolean(transaction.payee_name),
            transferAccountId: transaction.transfer_account_id ?? null,
        });
    }
    return lines;
}
/**
 * Flattens transactions into individual outflows within [sinceDate, untilDate],
 * dropping deleted rows, transfers, starting balances and balance adjustments,
 * and anything that is money coming in.
 */
export function collectSpending(transactions, untilDate, decimalDigits) {
    return flattenTransactions(transactions, untilDate)
        .filter((line) => !line.transferAccountId &&
        line.amountMilliunits < 0 &&
        !(line.transactionPayeeName !== null && BALANCE_ADJUSTMENT_PAYEE_NAMES.has(line.transactionPayeeName)))
        .map((line) => ({
        date: line.date,
        amount: toDollars(-line.amountMilliunits, decimalDigits),
        amountMilliunits: -line.amountMilliunits,
        categoryId: line.categoryId,
        categoryName: line.categoryName,
        payeeName: line.payeeName,
        hasPayee: line.hasPayee,
        accountId: line.accountId,
    }));
}
/**
 * Totals entries by some key, largest spend first. Given a monthly window,
 * each group also carries a month-by-month series over that window.
 */
export function groupSpending(entries, keyOf, decimalDigits, window) {
    const totals = new Map();
    for (const entry of entries) {
        const key = keyOf(entry);
        const running = totals.get(key) ?? { totalMilliunits: 0, count: 0, byMonth: new Map() };
        running.totalMilliunits += entry.amountMilliunits;
        running.count += 1;
        if (window) {
            const month = monthOf(entry.date);
            running.byMonth.set(month, (running.byMonth.get(month) ?? 0) + entry.amountMilliunits);
        }
        totals.set(key, running);
    }
    const grandTotalMilliunits = entries.reduce((sum, entry) => sum + entry.amountMilliunits, 0);
    return [...totals.entries()]
        .sort(([, a], [, b]) => b.totalMilliunits - a.totalMilliunits)
        .map(([name, { totalMilliunits, count, byMonth }]) => ({
        name,
        total: toDollars(totalMilliunits, decimalDigits),
        transaction_count: count,
        average: toDollars(totalMilliunits / count, decimalDigits),
        share_of_total: grandTotalMilliunits > 0 ? round2((totalMilliunits / grandTotalMilliunits) * 100) : 0,
        ...(window ? monthlyBreakdown(byMonth, window, decimalDigits) : {}),
    }));
}
/** At most this many calendar months in a monthly breakdown. */
export const MAX_MONTHS = 24;
const DEFAULT_MONTHS = 6;
/**
 * Resolves the range of a monthly breakdown: sinceDate when given (as with
 * ynab_cash_flow, it overrides the months count), otherwise the `months`
 * calendar months ending with the month of untilDate. untilDate defaults to
 * today, so the series has a last month to end on.
 */
export function monthlyWindow(input) {
    const untilDate = input.untilDate || daysAgo(0);
    const sinceDate = input.sinceDate || addMonths(monthOf(untilDate), 1 - (input.months ?? DEFAULT_MONTHS));
    if (sinceDate > untilDate) {
        throw new Error(`sinceDate ${sinceDate} is after untilDate ${untilDate}.`);
    }
    const months = [];
    for (let month = monthOf(sinceDate); month <= untilDate; month = addMonths(month, 1)) {
        months.push(month);
    }
    if (months.length > MAX_MONTHS) {
        throw new Error(`A monthly breakdown covers at most ${MAX_MONTHS} months; ${sinceDate} to ${untilDate} spans ${months.length}.`);
    }
    // A month is over once its last day is in the range and has passed: today is
    // still running, even when it is the month's last day.
    const today = daysAgo(0);
    const fullMonths = months.filter((month) => month >= sinceDate && lastDayOf(month) <= untilDate && lastDayOf(month) < today);
    return { sinceDate, untilDate, months, fullMonths };
}
/** Top-level fields describing a monthly window in a report. */
export function describeWindow(window) {
    const { months, fullMonths } = window;
    const lastFullMonth = fullMonths.length > 0 ? fullMonths[fullMonths.length - 1] : null;
    const earlierCount = fullMonths.length - 1;
    return {
        months,
        full_month_count: fullMonths.length,
        last_full_month: lastFullMonth,
        change_compares: !lastFullMonth
            ? "no full month in range"
            : earlierCount === 0
                ? "no earlier full month to compare with"
                : `${lastFullMonth} against the mean of ${earlierCount} earlier full month(s)`,
    };
}
function monthlyBreakdown(byMonth, window, decimalDigits) {
    const totalIn = (month) => byMonth.get(month) ?? 0;
    const mean = (months) => months.reduce((sum, month) => sum + totalIn(month), 0) / months.length;
    const { fullMonths } = window;
    const earlier = fullMonths.slice(0, -1);
    const earlierMean = earlier.length > 0 ? mean(earlier) : 0;
    const last = fullMonths[fullMonths.length - 1];
    return {
        average_monthly: fullMonths.length > 0 ? toDollars(mean(fullMonths), decimalDigits) : null,
        change_pct: earlierMean > 0 ? round2(((totalIn(last) - earlierMean) / earlierMean) * 100) : null,
        monthly_totals: window.months.map((month) => toDollars(totalIn(month), decimalDigits)),
    };
}
/** Returns an ISO date `days` before today, for defaulting report windows. */
export function daysAgo(days) {
    const date = new Date();
    date.setUTCDate(date.getUTCDate() - days);
    return date.toISOString().slice(0, 10);
}
export function round2(value) {
    return Math.round(value * 100) / 100;
}
/** First day of the month containing `date`. */
function monthOf(date) {
    return `${date.slice(0, 7)}-01`;
}
/** First day of the month `count` months after the month containing `date`. */
function addMonths(date, count) {
    const moved = new Date(`${monthOf(date)}T00:00:00Z`);
    moved.setUTCMonth(moved.getUTCMonth() + count);
    return moved.toISOString().slice(0, 10);
}
/** Last day of the month containing `date`. */
function lastDayOf(date) {
    const day = new Date(`${addMonths(date, 1)}T00:00:00Z`);
    day.setUTCDate(day.getUTCDate() - 1);
    return day.toISOString().slice(0, 10);
}
