// THE PDF REPORT OF ONE PLAN FOR ITS PAGE: WHETHER IT HAS ONE ON EVERY LOAD, SO THE REPORT TAB SHOWS ONLY THEN (AFB-20261128-1144)

// IMPORTED TYPES
import type { Ctx } from '../ops/context';
// IMPORTED MODULES
import { getReport } from '../ops/reports';

// -- TYPES -- //

export type ReportView = NonNullable<Awaited<ReturnType<typeof getReport>>['report']>;
export type ItemReport = { shown: boolean; view: ReportView | null };

// -- FUNCTIONS -- //

/** The report of a plan, read through the same visibility check as the plan itself. A plan with none shows no tab. */
export async function itemReport(ctx: Ctx, itemRef: string): Promise<ItemReport> {
	const { report } = await getReport(ctx, itemRef);
	return { shown: report !== null, view: report };
}
