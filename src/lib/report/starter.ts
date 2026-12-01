// THE TWO STARTERS OF A REPORT (AFB-20261201-0048)
// `report init` writes one of these, filled from the plan. Every sentence is a placeholder that passes every check as it is,
// so a starter builds at once and the agent replaces the words; nothing about the work is invented.

// IMPORTED TYPES
import type { REPORT_LAYOUTS, ReportBlockInput, ReportSpecInput } from './spec';

// -- TYPES -- //

export type ReportTemplate = (typeof REPORT_LAYOUTS)[number];
type Section = { id: string; title: string; blocks: ReportBlockInput[] };
/** What the plan gives a starter: its title, today's date, its screens and its test counts. */
export type StarterFacts = {
	title: string;
	date: string;
	figures: { screen: string; caption?: string }[];
	tests: { total: number; passed: number; failed: number; notRun: number } | null;
};

// -- FUNCTIONS -- //

/**
 * The sample report a theme is judged by (`theme preview` and the preview in Project settings): a callout, a table, a
 * status table and a list, so every part a theme styles shows on its first page.
 */
export function themeSampleSpec(projectName: string): ReportSpecInput {
	return {
		title: `${projectName.slice(0, 80)}: sample report`,
		summary: 'A short sample that shows how every report of this project will look.',
		date: '1 December 2026',
		sections: [
			{
				id: 'summary',
				title: 'Summary',
				blocks: [
					{
						type: 'callout',
						tone: 'takeaway',
						title: 'Where things stand',
						text: 'The move to the new system is ready. Two points are still open and are listed below.'
					},
					{
						type: 'p',
						text: 'This page uses the colours, fonts and logo of the report theme, so a theme can be judged before any real report is built.'
					}
				]
			},
			{
				id: 'checklist',
				title: 'Checklist',
				blocks: [
					{
						type: 'status-table',
						rows: [
							{
								label: 'Backups taken and restored once',
								status: 'done',
								evidence: 'Restored to a test copy on the day.'
							},
							{
								label: 'Staff trained',
								status: 'done-differently',
								evidence: 'Two short sessions instead of one long one.'
							},
							{
								label: 'Old system switched off',
								status: 'not-done',
								evidence: 'Kept for one more month on request.'
							},
							{
								label: 'Printed forms updated',
								status: 'open',
								evidence: 'Waiting for the new logo files.'
							}
						]
					},
					{
						type: 'table',
						headers: ['Step', 'What happened'],
						rows: [
							['Data moved', 'Every record was moved and counted on both sides.'],
							['Access checked', 'Each person signed in once and saw only their own work.']
						]
					}
				]
			},
			{
				id: 'notes',
				title: 'Good to know',
				blocks: [
					{
						type: 'points',
						items: ['Questions go to the project team.', 'The next review is in one month.']
					}
				]
			}
		]
	};
}

/** A spec to start from in the shape of the template asked for. */
export function reportStarter(template: ReportTemplate, facts: StarterFacts): ReportSpecInput {
	const looks: Section[] = facts.figures.length
		? [
				{
					id: 'looks',
					title: 'How it looks',
					blocks: facts.figures.slice(0, 8).map((f) => ({
						type: 'figure' as const,
						screen: f.screen,
						...(f.caption ? { caption: f.caption.slice(0, 200) } : {}),
						marks: []
					}))
				}
			]
		: [];
	const t = facts.tests;
	const checked: Section[] = t
		? [
				{
					id: 'checked',
					title: 'How it was checked',
					blocks: [
						{
							type: 'table',
							headers: ['Check', 'Result'],
							rows: [
								['Test cases for this work', String(t.total)],
								['Passed', String(t.passed)],
								['Did not pass', String(t.failed)],
								['Not run yet', String(t.notRun)]
							]
						}
					]
				}
			]
		: [];
	const sections: Section[] =
		template === 'checklist'
			? [
					{
						id: 'summary',
						title: 'Summary',
						blocks: [
							{
								type: 'callout',
								tone: 'takeaway',
								title: 'Where things stand',
								text: 'Replace this with two plain sentences: what was checked, and whether it is ready.'
							}
						]
					},
					{
						id: 'checklist',
						title: 'Checklist',
						blocks: [
							{
								type: 'status-table',
								rows: [
									{
										label: 'Replace with the first thing that was checked',
										status: 'open',
										evidence: 'Replace with how it was checked and what was seen.'
									}
								]
							}
						]
					},
					...looks
				]
			: [
					{
						id: 'summary',
						title: 'Summary',
						blocks: [
							{
								type: 'p',
								text: 'Replace this with two or three plain sentences on what the work was and why it matters.'
							}
						]
					},
					{
						id: 'changed',
						title: 'What changed',
						blocks: [
							{
								type: 'p',
								text: 'Replace this with what a person now sees or can do that they could not before.'
							}
						]
					},
					...looks,
					...checked
				];
	return {
		title: facts.title.slice(0, 120),
		summary: 'Replace this with one plain sentence on the result of the work.',
		date: facts.date,
		layout: template,
		sections
	};
}
