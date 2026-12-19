// @vitest-environment node
import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';

import {
  detectDatasetFormat,
  DatasetParseError,
  parseCsv,
  parseCsvRows,
  parseDatasetFile,
  parseTranscriptText,
  parseXlsx,
} from '../dataset-parse';

const enc = (text: string) => new TextEncoder().encode(text);

describe('dataset parsing', () => {
  it('detects supported file types', () => {
    expect(detectDatasetFormat('survey.CSV')).toBe('csv');
    expect(detectDatasetFormat('responses.xlsx')).toBe('xlsx');
    expect(detectDatasetFormat('interview.txt')).toBe('transcript');
    expect(detectDatasetFormat('notes.md')).toBe('transcript');
    expect(detectDatasetFormat('transcript.docx')).toBe('docx');
    expect(detectDatasetFormat('archive.zip')).toBeNull();
  });

  it('parses quoted CSV cells, embedded newlines, duplicate and blank headers', () => {
    const rows = parseCsvRows('id,name,note,name\r\n1,"Ada","line one\nline two",A\r\n2,Bob,"He said ""hi""",B\r\n');
    expect(rows).toEqual([
      ['id', 'name', 'note', 'name'],
      ['1', 'Ada', 'line one\nline two', 'A'],
      ['2', 'Bob', 'He said "hi"', 'B'],
    ]);

    const table = parseCsv(enc('\ufeffid,name,,name\n1,Ada,x,A\n2,Bob,y,B\n'));
    expect(table.columns).toEqual(['id', 'name', 'Column 3', 'name_2']);
    expect(table.rows[0]).toEqual({ id: '1', name: 'Ada', 'Column 3': 'x', name_2: 'A' });
  });

  it('detects tab and semicolon delimiters outside quotes', () => {
    const table = parseCsv(enc('id;score\n1;4\n2;5\n'));
    expect(table.columns).toEqual(['id', 'score']);
    expect(table.rows).toHaveLength(2);
  });

  it('rejects empty files, header-only files, and files over the limits', () => {
    expect(() => parseCsv(enc(''))).toThrow(DatasetParseError);
    expect(() => parseCsv(enc('id,score\n'))).toThrow(DatasetParseError);
    expect(() => parseCsv(enc(`${Array.from({ length: 201 }, (_, i) => `c${i}`).join(',')}\n${Array.from({ length: 201 }, () => '1').join(',')}\n`))).toThrow(
      /at most 200 columns/,
    );
  });

  it('parses an Excel workbook first worksheet with shared, inline and numeric strings', async () => {
    const zip = new JSZip();
    zip.file(
      'xl/workbook.xml',
      '<workbook><sheets><sheet name="Data" sheetId="1" r:id="rId1"/></sheets></workbook>',
    );
    zip.file(
      'xl/_rels/workbook.xml.rels',
      '<Relationships><Relationship Id="rId1" Type="worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
    );
    zip.file(
      'xl/sharedStrings.xml',
      '<sst><si><t>id</t></si><si><t>group</t></si><si><t>Score</t></si><si><t>Control</t></si></sst>',
    );
    zip.file(
      'xl/worksheets/sheet1.xml',
      `<worksheet><sheetData>
        <row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c></row>
        <row r="2"><c r="A2"><v>1</v></c><c r="B2" t="s"><v>3</v></c><c r="C2"><v>4.5</v></c></row>
        <row r="3"><c r="A3"><v>2</v></c><c r="B3" t="inlineStr"><is><t>Treatment</t></is></c><c r="C3"><v>5</v></c></row>
      </sheetData></worksheet>`,
    );
    const bytes = await zip.generateAsync({ type: 'uint8array' });
    const table = await parseXlsx(bytes);
    expect(table.columns).toEqual(['id', 'group', 'Score']);
    expect(table.rows).toEqual([
      { id: '1', group: 'Control', Score: '4.5' },
      { id: '2', group: 'Treatment', Score: '5' },
    ]);
    const parsed = await parseDatasetFile('xlsx', bytes);
    expect(parsed.kind).toBe('tabular');
    expect(parsed.format).toBe('xlsx');
  });

  it('rejects files that are not valid workbooks', async () => {
    await expect(parseXlsx(enc('not a zip'))).rejects.toThrow(/valid \.xlsx/);
  });

  it('parses speaker-labelled transcripts and plain paragraphs', () => {
    const table = parseTranscriptText('Interviewer: How was the course?\nParticipant: It was clear.\n\nFollow-up note without speaker.\n');
    expect(table.columns).toEqual(['line', 'speaker', 'text']);
    expect(table.rows).toEqual([
      { line: '1', speaker: 'Interviewer', text: 'How was the course?' },
      { line: '2', speaker: 'Participant', text: 'It was clear.' },
      { line: '4', speaker: '', text: 'Follow-up note without speaker.' },
    ]);

    const plain = parseTranscriptText('First paragraph.\nSecond paragraph.\n');
    expect(plain.columns).toEqual(['line', 'text']);
    expect(plain.rows).toHaveLength(2);
    expect(() => parseTranscriptText('   \n')).toThrow(/empty/);
  });

  it('parses a Word transcript into speaker rows', async () => {
    const zip = new JSZip();
    zip.file(
      'word/document.xml',
      '<w:document><w:body><w:p><w:r><w:t>Interviewer: Tell me more.</w:t></w:r></w:p><w:p><w:r><w:t>Participant: I enjoyed </w:t><w:t>&amp; learned.</w:t></w:r></w:p></w:body></w:document>',
    );
    const bytes = await zip.generateAsync({ type: 'uint8array' });
    const parsed = await parseDatasetFile('docx', bytes);
    expect(parsed.kind).toBe('transcript');
    expect(parsed.table.rows[0]).toEqual({ line: '1', speaker: 'Interviewer', text: 'Tell me more.' });
    expect(parsed.table.rows[1]).toEqual({ line: '2', speaker: 'Participant', text: 'I enjoyed & learned.' });
  });
});
