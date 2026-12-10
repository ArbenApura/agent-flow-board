// THE AGENT COPY OF A DOCUMENT (AFB-20261210-1641): THE BOUNDED ZIP READER, DOCX, PPTX, XLSX AND PDF AS TEXT, THE TEXT
// BUDGET, AND THE PART, PAGE AND REPLY HELPERS OF FILE_GET

// IMPORTED DEP-MODULES
import { describe, expect, it } from 'vitest';
// IMPORTED MODULES
import { TextBudget } from '../../src/lib/server/files/budget';
import { makeAgentCopy } from '../../src/lib/server/files/agentCopy';
import { docxToText, pptxToText, xlsxToText } from '../../src/lib/server/files/ooxml';
import {
	ConvertError,
	MAX_ENTRY_BYTES,
	fileBudget,
	listZip,
	readEntry
} from '../../src/lib/server/files/zip';
import {
	ReplyBudget,
	escapedLength,
	fitEscaped,
	joinParts,
	pageOf,
	selectParts
} from '../../src/lib/server/mcp/fileDelivery';
import {
	makeDocx,
	makePdf,
	makePptx,
	makeXlsx,
	makeZip,
	para,
	table
} from '../support/officeFiles';

// -- CONSTANTS -- //

const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

// -- FUNCTIONS -- //

const reasonOf = async (p: Promise<unknown>) => {
	try {
		await p;
		return 'OK';
	} catch (e) {
		return e instanceof ConvertError ? e.reason : String(e);
	}
};

// -- TESTS -- //

describe('the zip reader', () => {
	it('lists the entries and reads stored and deflated ones', async () => {
		const zip = makeZip([
			{ name: 'a.txt', data: 'stored text', method: 0 },
			{ name: 'b.xml', data: '<x>deflated</x>' }
		]);
		const entries = listZip(zip);
		expect(entries.map((e) => e.name)).toEqual(['a.txt', 'b.xml']);
		expect((await readEntry(zip, entries[0], fileBudget())).toString()).toBe('stored text');
		expect((await readEntry(zip, entries[1], fileBudget())).toString()).toBe('<x>deflated</x>');
	});

	it('stops an entry that inflates past the size it declares (a bomb)', async () => {
		const zip = makeZip([{ name: 'bomb.xml', data: 'a'.repeat(1_000_000), size: 100 }]);
		expect(await reasonOf(readEntry(zip, listZip(zip)[0], fileBudget()))).toBe('damaged');
	});

	it('refuses an entry too large, an encrypted one, a password-protected Office file and garbage', async () => {
		const big = makeZip([{ name: 'x', data: 'x', size: MAX_ENTRY_BYTES + 1 }]);
		expect(await reasonOf(readEntry(big, listZip(big)[0], fileBudget()))).toBe('too large');
		const locked = makeZip([{ name: 'x', data: 'x', flags: 1 }]);
		expect(await reasonOf(readEntry(locked, listZip(locked)[0], fileBudget()))).toBe('encrypted');
		const cfb = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0]);
		expect(await reasonOf(Promise.resolve().then(() => listZip(cfb)))).toBe('encrypted');
		expect(
			await reasonOf(Promise.resolve().then(() => listZip(Buffer.from('not a zip at all, sorry'))))
		).toBe('damaged');
	});

	it('spends one budget across every entry of a file', async () => {
		const zip = makeZip([{ name: 'x', data: 'y'.repeat(1000) }]);
		expect(await reasonOf(readEntry(zip, listZip(zip)[0], { left: 999 }))).toBe('too large');
	});
});

describe('Office files as text', () => {
	it('writes a DOCX as Markdown, one part per top heading', async () => {
		const docx = makeDocx(
			para('Brief', 'Title') +
				para('The client wants X.') +
				para('Scope', 'Heading2') +
				para('First thing', undefined, true) +
				table([
					['Name', 'Price'],
					['Pro | plan', '9']
				])
		);
		const out = await docxToText(docx, new TextBudget());
		expect(out.parts.map((p) => p.label)).toEqual(['Brief', 'Scope']);
		expect(out.parts[0].text).toBe('# Brief\n\nThe client wants X.');
		expect(out.parts[1].text).toContain('## Scope\n\n- First thing');
		expect(out.parts[1].text).toContain('| Name | Price |\n| --- | --- |\n| Pro \\| plan | 9 |');
		expect(out.truncated).toBe(false);
	});

	it('refuses a part that declares a document type (no entity expansion)', async () => {
		const docx = makeDocx(para('&lol;'), '<!DOCTYPE x [<!ENTITY lol "lol">]>');
		expect(await makeAgentCopy(docx, DOCX)).toEqual({ ok: false, reason: 'unsupported' });
	});

	it('writes a PPTX one part per slide in presentation order, an empty slide listed', async () => {
		const pptx = makePptx([['Second'], ['First', 'Point a & b'], []], [2, 1, 3]);
		const out = await pptxToText(pptx, new TextBudget());
		expect(out.parts).toEqual([
			{ label: 'Slide 1', text: 'First\nPoint a & b' },
			{ label: 'Slide 2', text: 'Second' }
		]);
		expect(out.emptyParts).toEqual(['Slide 3']);
	});

	it('writes an XLSX one CSV per sheet with shared, inline and boolean values and column gaps', async () => {
		const xlsx = makeXlsx(
			[
				{
					name: 'Budget',
					rows:
						'<row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="s"><v>1</v></c></row>' +
						'<row r="2"><c r="A2"><v>12.5</v></c><c r="B2" t="b"><v>1</v></c><c r="C2" t="inlineStr"><is><t>a, b</t></is></c></row>'
				},
				{ name: 'Empty', rows: '' }
			],
			['Item', 'Note']
		);
		const out = await xlsxToText(xlsx, new TextBudget());
		expect(out.parts).toEqual([{ label: 'Budget', text: 'Item,,Note\n12.5,TRUE,"a, b"' }]);
		expect(out.emptyParts).toEqual(['Empty']);
	});

	it('reads parts full of unclosed tags in linear time (code review blocker)', async () => {
		const started = Date.now();
		const xlsx = makeXlsx([{ name: 'S', rows: '<row><c>'.repeat(200_000) }], []);
		const bombShared = makeZip([
			{ name: 'xl/workbook.xml', data: '<workbook/>' },
			{ name: 'xl/sharedStrings.xml', data: '<si>'.repeat(1_000_000) }
		]);
		const pptx = makeZip([
			{ name: 'ppt/presentation.xml', data: '<p:sldId '.repeat(500_000) },
			{ name: 'ppt/_rels/presentation.xml.rels', data: '<Relationship '.repeat(500_000) }
		]);
		const docx = makeDocx('<w:p '.repeat(500_000));
		// One < before a long run of name characters with no end of tag (code review pass 2)
		await docxToText(makeDocx(`<${'a'.repeat(1_000_000)}`), new TextBudget());
		await docxToText(makeDocx(`</${'a'.repeat(1_000_000)}`), new TextBudget());
		await xlsxToText(xlsx, new TextBudget());
		await xlsxToText(bombShared, new TextBudget());
		await pptxToText(pptx, new TextBudget());
		await docxToText(docx, new TextBudget());
		expect(Date.now() - started).toBeLessThan(3000);
	});

	it('keeps the text around a DOCX text box once, and skips a tracked style change', async () => {
		const box =
			'<w:r><mc:AlternateContent><mc:Choice><w:txbxContent>' +
			para('In the box') +
			'</w:txbxContent></mc:Choice><mc:Fallback><w:txbxContent>' +
			para('In the box') +
			'</w:txbxContent></mc:Fallback></mc:AlternateContent></w:r>';
		const docx = makeDocx(
			'<w:p><w:pPr><w:pPrChange><w:pPr><w:pStyle w:val="Heading1"/></w:pPr></w:pPrChange></w:pPr>' +
				'<w:r><w:t>Before</w:t></w:r>' +
				box +
				'<w:r><w:t xml:space="preserve"> after</w:t></w:r></w:p>'
		);
		const out = await docxToText(docx, new TextBudget());
		expect(out.parts).toEqual([{ label: 'Document', text: 'In the box\n\nBefore after' }]);
	});

	it('keeps sheet row numbers, empty shared strings, and slide line breaks', async () => {
		const xlsx = makeXlsx(
			[
				{
					name: '2024',
					rows:
						'<row r="1"><c r="A1" t="s"><v>1</v></c></row>' +
						'<row r="4"><c r="A4" t="str"><f>A1</f><v>x</v></c><c r="B4" t="e"><v>#N/A</v></c></row>'
				}
			],
			['', 'Second']
		);
		const sheets = await xlsxToText(xlsx, new TextBudget());
		expect(sheets.parts).toEqual([{ label: '2024', text: 'Second\n\n\nx,#N/A' }]);
		expect(selectParts(sheets.parts, '2024', 'xlsx')?.map((p) => p.label)).toEqual(['2024']);
		const pptx = makeZip([
			{ name: 'ppt/presentation.xml', data: '<p:sldId r:id="rId1"/>' },
			{
				name: 'ppt/_rels/presentation.xml.rels',
				data: '<Relationship Id="rId1" Target="slides/slide1.xml"/>'
			},
			{
				name: 'ppt/slides/slide1.xml',
				data: '<a:p><a:r><a:t/></a:r><a:r><a:t>Line one</a:t></a:r><a:br/><a:r><a:t>Line two</a:t></a:r></a:p>'
			}
		]);
		expect((await pptxToText(pptx, new TextBudget())).parts[0].text).toBe('Line one\nLine two');
	});

	it('stops at the budget while a long shared string repeats in many cells', async () => {
		const cells = Array.from({ length: 200 }, (_, i) => `<c r="A${i + 1}" t="s"><v>0</v></c>`);
		const rows = cells.map((c, i) => `<row r="${i + 1}">${c}</row>`).join('');
		const xlsx = makeXlsx([{ name: 'S', rows }], ['x'.repeat(32_000)]);
		const out = await xlsxToText(xlsx, new TextBudget(100_000));
		expect(out.truncated).toBe(true);
		expect(out.parts.reduce((n, p) => n + p.text.length, 0)).toBeLessThanOrEqual(100_000);
	});
});

describe('PDF as text', () => {
	it('reads one part per page and lists the page with no text', async () => {
		const r = await makeAgentCopy(makePdf(['Hello page one', '', 'Third page']), 'application/pdf');
		expect(r.ok).toBe(true);
		if (!r.ok) return;
		expect(r.copy.parts).toEqual([
			{ label: 'Page 1', text: 'Hello page one' },
			{ label: 'Page 3', text: 'Third page' }
		]);
		expect(r.copy.emptyParts).toEqual(['Page 2']);
		expect(r.copy.format).toBe('pdf');
	}, 30_000);

	it('answers a reason, never an error, for a damaged PDF or an unknown type', async () => {
		expect(await makeAgentCopy(new TextEncoder().encode('%PDF-1.7'), 'application/pdf')).toEqual({
			ok: false,
			reason: 'damaged'
		});
		expect(await makeAgentCopy(new Uint8Array([1, 2]), XLSX)).toEqual({
			ok: false,
			reason: 'damaged'
		});
		expect(await makeAgentCopy(new Uint8Array([1]), 'video/mp4')).toEqual({
			ok: false,
			reason: 'unsupported'
		});
	}, 30_000);
});

describe('parts, pages and the reply budget', () => {
	const parts = [
		{ label: 'Page 1', text: 'one' },
		{ label: 'Page 3', text: 'three' },
		{ label: 'Page 4', text: 'four' }
	];

	it('selects pages by number, range and list, and sheets by name', () => {
		expect(selectParts(parts, '3', 'pdf')?.map((p) => p.label)).toEqual(['Page 3']);
		expect(selectParts(parts, '1-3', 'pdf')?.map((p) => p.label)).toEqual(['Page 1', 'Page 3']);
		expect(selectParts(parts, '1, 4', 'pdf')?.map((p) => p.label)).toEqual(['Page 1', 'Page 4']);
		expect(selectParts(parts, '2', 'pdf')).toBeNull();
		const sheets = [
			{ label: 'Budget', text: 'a' },
			{ label: 'Notes', text: 'b' }
		];
		expect(selectParts(sheets, 'notes', 'xlsx')?.map((p) => p.label)).toEqual(['Notes']);
		expect(selectParts(sheets, '2', 'xlsx')?.map((p) => p.label)).toEqual(['Notes']);
	});

	it('joins parts under heading lines with an outline of where each starts', () => {
		const j = joinParts(parts.slice(0, 2), 'pdf');
		expect(j.text).toBe('--- Page 1 ---\none\n\n--- Page 3 ---\nthree');
		expect(j.outline).toEqual([
			{ label: 'Page 1', at: 0, chars: 3 },
			{ label: 'Page 3', at: 20, chars: 5 }
		]);
	});

	it('pages a text by its JSON length and points at the next offset', () => {
		const p1 = pageOf('abcdefghij', 0, 4);
		expect(p1).toEqual({ text: 'abcd', offset: 0, total: 10, next: 4 });
		expect(pageOf('abcdefghij', 8, 4)).toEqual({ text: 'ij', offset: 8, total: 10, next: null });
		const quoted = '"'.repeat(10);
		expect(escapedLength(fitEscaped(quoted, 6))).toBeLessThanOrEqual(6);
		// A page always moves on, and never splits an emoji
		expect(pageOf('\n\n\n', 0, 1).next).toBe(1);
		expect(pageOf('ab😀cd', 0, 3)).toMatchObject({ text: 'ab', next: 2 });
	});

	it('shares one picture budget across a reply', () => {
		const b = new ReplyBudget();
		const big = 3 * 1024 * 1024;
		expect(b.takePicture(big)).toBe(true);
		expect(b.takePicture(big)).toBe(false);
		b.spendText('x'.repeat(59_990));
		expect(b.textFor(20_000)).toBe(10);
	});
});
