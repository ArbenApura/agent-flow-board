// SMALL DOCUMENTS MADE IN THE TEST (AFB-20261210-1641): ZIPS, DOCX, PPTX, XLSX, PDF AND PNG BUILT FROM PLAIN TEXT
// The converters are tested on files whose every byte the test wrote, so a fixture never hides what it holds. A zip entry may
// lie about its size or carry flags, to test the reader's refusals.

// IMPORTED DEP-MODULES
import { crc32, deflateRawSync, deflateSync } from 'node:zlib';

// -- TYPES -- //

export type ZipInput = {
	name: string;
	data: string | Buffer;
	/** 0 stored, 8 deflate (default). */
	method?: number;
	/** A size to write instead of the real one. */
	size?: number;
	flags?: number;
};

// -- FUNCTIONS -- //

/** A zip of the entries, with a central directory, as an Office file is. */
export function makeZip(entries: ZipInput[]): Buffer {
	const locals: Buffer[] = [];
	const centrals: Buffer[] = [];
	let offset = 0;
	for (const e of entries) {
		const data = typeof e.data === 'string' ? Buffer.from(e.data, 'utf8') : e.data;
		const method = e.method ?? 8;
		const body = method === 8 ? deflateRawSync(data) : data;
		const name = Buffer.from(e.name, 'utf8');
		const size = e.size ?? data.length;
		const crc = crc32(data);
		const local = Buffer.alloc(30);
		local.writeUInt32LE(0x04034b50, 0);
		local.writeUInt16LE(20, 4);
		local.writeUInt16LE(e.flags ?? 0, 6);
		local.writeUInt16LE(method, 8);
		local.writeUInt32LE(crc, 14);
		local.writeUInt32LE(body.length, 18);
		local.writeUInt32LE(size, 22);
		local.writeUInt16LE(name.length, 26);
		const central = Buffer.alloc(46);
		central.writeUInt32LE(0x02014b50, 0);
		central.writeUInt16LE(20, 4);
		central.writeUInt16LE(20, 6);
		central.writeUInt16LE(e.flags ?? 0, 8);
		central.writeUInt16LE(method, 10);
		central.writeUInt32LE(crc, 16);
		central.writeUInt32LE(body.length, 20);
		central.writeUInt32LE(size, 24);
		central.writeUInt16LE(name.length, 28);
		central.writeUInt32LE(offset, 42);
		locals.push(local, name, body);
		centrals.push(central, name);
		offset += 30 + name.length + body.length;
	}
	const dir = Buffer.concat(centrals);
	const end = Buffer.alloc(22);
	end.writeUInt32LE(0x06054b50, 0);
	end.writeUInt16LE(entries.length, 8);
	end.writeUInt16LE(entries.length, 10);
	end.writeUInt32LE(dir.length, 12);
	end.writeUInt32LE(offset, 16);
	return Buffer.concat([...locals, dir, end]);
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** A DOCX whose body is the given XML of w:p and w:tbl elements. */
export function makeDocx(bodyXml: string, extra = ''): Buffer {
	return makeZip([
		{ name: '[Content_Types].xml', data: '<Types/>' },
		{
			name: 'word/document.xml',
			data: `<?xml version="1.0"?>${extra}<w:document xmlns:w="w"><w:body>${bodyXml}</w:body></w:document>`
		}
	]);
}

/** One DOCX paragraph, with an optional style (Heading1, Title) or as a list item. */
export const para = (text: string, style?: string, list = false) =>
	`<w:p><w:pPr>${style ? `<w:pStyle w:val="${style}"/>` : ''}${list ? '<w:numPr><w:ilvl w:val="0"/></w:numPr>' : ''}</w:pPr><w:r><w:t xml:space="preserve">${esc(text)}</w:t></w:r></w:p>`;

/** A DOCX table of rows of cell texts. */
export const table = (rows: string[][]) =>
	`<w:tbl>${rows.map((r) => `<w:tr>${r.map((c) => `<w:tc>${para(c)}</w:tc>`).join('')}</w:tr>`).join('')}</w:tbl>`;

/** A PPTX whose slides hold the given lines; `order` lists the slide files in presentation order (1-based). */
export function makePptx(slides: string[][], order = slides.map((_, i) => i + 1)): Buffer {
	return makeZip([
		{
			name: 'ppt/presentation.xml',
			data: `<p:presentation xmlns:p="p" xmlns:r="r"><p:sldIdLst>${order.map((n, i) => `<p:sldId id="${256 + i}" r:id="rId${n}"/>`).join('')}</p:sldIdLst></p:presentation>`
		},
		{
			name: 'ppt/_rels/presentation.xml.rels',
			data: `<Relationships>${slides.map((_, i) => `<Relationship Id="rId${i + 1}" Target="slides/slide${i + 1}.xml"/>`).join('')}</Relationships>`
		},
		...slides.map((lines, i) => ({
			name: `ppt/slides/slide${i + 1}.xml`,
			data: `<p:sld xmlns:a="a" xmlns:p="p"><p:txBody>${lines.map((l) => `<a:p><a:r><a:t>${esc(l)}</a:t></a:r></a:p>`).join('')}</p:txBody></p:sld>`
		}))
	]);
}

/** An XLSX of named sheets, each given as its raw <sheetData> rows XML, with shared strings. */
export function makeXlsx(sheets: { name: string; rows: string }[], shared: string[] = []): Buffer {
	return makeZip([
		{
			name: 'xl/workbook.xml',
			data: `<workbook xmlns:r="r"><sheets>${sheets.map((s, i) => `<sheet name="${esc(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`
		},
		{
			name: 'xl/_rels/workbook.xml.rels',
			data: `<Relationships>${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}</Relationships>`
		},
		{
			name: 'xl/sharedStrings.xml',
			data: `<sst>${shared.map((s) => `<si><t>${esc(s)}</t></si>`).join('')}</sst>`
		},
		...sheets.map((s, i) => ({
			name: `xl/worksheets/sheet${i + 1}.xml`,
			data: `<worksheet><sheetData>${s.rows}</sheetData></worksheet>`
		}))
	]);
}

/** A PDF with one page per text; an empty text makes a page with no text (as a scanned page). */
export function makePdf(texts: string[]): Buffer {
	const objs: string[] = [];
	const add = (s: string) => (objs.push(s), objs.length);
	const font = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
	const pagesId = 1 + texts.length * 2 + 1;
	const ids: number[] = [];
	for (const t of texts) {
		const s = t ? `BT /F1 12 Tf 72 720 Td (${t}) Tj ET` : '';
		const c = add(`<< /Length ${s.length} >>\nstream\n${s}\nendstream`);
		ids.push(
			add(
				`<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${font} 0 R >> >> /Contents ${c} 0 R >>`
			)
		);
	}
	const pages = add(
		`<< /Type /Pages /Kids [${ids.map((i) => `${i} 0 R`).join(' ')}] /Count ${ids.length} >>`
	);
	const cat = add(`<< /Type /Catalog /Pages ${pages} 0 R >>`);
	let out = '%PDF-1.4\n';
	const offs: number[] = [];
	objs.forEach((o, i) => {
		offs.push(out.length);
		out += `${i + 1} 0 obj\n${o}\nendobj\n`;
	});
	const xref = out.length;
	out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
	out += offs.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('');
	out += `trailer\n<< /Size ${objs.length + 1} /Root ${cat} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
	return Buffer.from(out, 'latin1');
}

/** A real PNG of the given size, one grey colour, so screen uploads can read its header. */
export function makePng(width: number, height: number): Buffer {
	const chunk = (type: string, data: Buffer) => {
		const len = Buffer.alloc(4);
		len.writeUInt32BE(data.length);
		const td = Buffer.concat([Buffer.from(type, 'latin1'), data]);
		const crc = Buffer.alloc(4);
		crc.writeUInt32BE(crc32(td));
		return Buffer.concat([len, td, crc]);
	};
	const ihdr = Buffer.alloc(13);
	ihdr.writeUInt32BE(width, 0);
	ihdr.writeUInt32BE(height, 4);
	ihdr[8] = 8;
	ihdr[9] = 0;
	const raw = Buffer.alloc((width + 1) * height, 128);
	for (let y = 0; y < height; y++) raw[y * (width + 1)] = 0;
	return Buffer.concat([
		Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
		chunk('IHDR', ihdr),
		chunk('IDAT', deflateSync(raw)),
		chunk('IEND', Buffer.alloc(0))
	]);
}
