/**
 * Deterministic dataset file parsing (M6 data workspace):
 *
 *   - CSV (quoted fields, embedded newlines, comma/tab/semicolon delimiters)
 *   - Excel `.xlsx` (first worksheet, shared and inline strings)
 *   - Plain-text / Markdown transcripts and Word `.docx` transcripts
 *
 * Nothing here calls an external service or guesses content: the same bytes
 * always produce the same columns and rows. The uploaded bytes themselves are
 * kept untouched as the immutable source blob; the parsed table is the
 * canonical version-1 representation used for validation and working copies.
 */

import JSZip from 'jszip';

export type DatasetKind = 'tabular' | 'transcript' | 'media';

export interface DatasetTable {
  readonly columns: readonly string[];
  readonly rows: ReadonlyArray<Readonly<Record<string, string>>>;
}

export type DatasetFileFormat =
  | 'csv'
  | 'xlsx'
  | 'transcript'
  | 'docx'
  | 'srt'
  | 'vtt'
  | 'audio'
  | 'video';

export type TimedTranscriptFormat = 'srt' | 'vtt';

/** One diarized, timestamped transcript segment (milliseconds from media start). */
export interface TimedTranscriptSegment {
  readonly speaker?: string;
  readonly text: string;
  readonly startMs: number;
  readonly endMs: number;
}

/** Columns every timed/derived transcript version carries. */
export const TIMED_TRANSCRIPT_COLUMNS = ['line', 'speaker', 'text', 'startMs', 'endMs'] as const;

/** Largest raw upload accepted (10 MiB). */
export const DATASET_MAX_BYTES = 10 * 1024 * 1024;
/** Largest number of data rows accepted. */
export const DATASET_MAX_ROWS = 20_000;
/** Largest number of columns accepted. */
export const DATASET_MAX_COLUMNS = 200;
export const DATASET_TITLE_MAX = 200;
export const DATASET_FILE_NAME_MAX = 255;

export class DatasetParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DatasetParseError';
  }
}

export interface ParsedDatasetFile {
  readonly kind: DatasetKind;
  readonly format: DatasetFileFormat;
  readonly mime: string;
  /** Absent for audio/video sources: a transcript version is derived later. */
  readonly table?: DatasetTable;
}

const MIME_BY_FORMAT: Record<DatasetFileFormat, string> = {
  csv: 'text/csv',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  transcript: 'text/plain',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  srt: 'application/x-subrip',
  vtt: 'text/vtt',
  audio: 'audio/mpeg',
  video: 'video/mp4',
};

const AUDIO_MIME_BY_EXT: Record<string, string> = {
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.oga': 'audio/ogg',
  '.opus': 'audio/opus',
  '.aac': 'audio/aac',
  '.flac': 'audio/flac',
};

const VIDEO_MIME_BY_EXT: Record<string, string> = {
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.ogv': 'video/ogg',
};

function extensionOf(fileName: string): string {
  const dot = fileName.lastIndexOf('.');
  return dot >= 0 ? fileName.slice(dot).toLowerCase() : '';
}

export function detectDatasetFormat(fileName: string): DatasetFileFormat | null {
  const ext = extensionOf(fileName);
  if (ext === '.csv') return 'csv';
  if (ext === '.xlsx') return 'xlsx';
  if (ext === '.txt' || ext === '.md' || ext === '.text') return 'transcript';
  if (ext === '.docx') return 'docx';
  if (ext === '.srt') return 'srt';
  if (ext === '.vtt') return 'vtt';
  if (ext in AUDIO_MIME_BY_EXT) return 'audio';
  if (ext in VIDEO_MIME_BY_EXT) return 'video';
  return null;
}

function mimeForFile(format: DatasetFileFormat, fileName: string): string {
  const ext = extensionOf(fileName);
  if (format === 'audio') return AUDIO_MIME_BY_EXT[ext] ?? MIME_BY_FORMAT.audio;
  if (format === 'video') return VIDEO_MIME_BY_EXT[ext] ?? MIME_BY_FORMAT.video;
  return MIME_BY_FORMAT[format];
}

function decodeXml(text: string): string {
  return text
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_m, dec: string) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

/** Pick the delimiter used in the first physical line (outside quotes). */
function detectDelimiter(text: string): string {
  let inQuotes = false;
  const counts: Record<string, number> = { ',': 0, '\t': 0, ';': 0 };
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    if (ch === '"') {
      if (inQuotes && text[i + 1] === '"') i += 1;
      else inQuotes = !inQuotes;
    } else if (!inQuotes) {
      if (ch === '\n' || ch === '\r') break;
      if (ch in counts) counts[ch] = (counts[ch] ?? 0) + 1;
    }
  }
  const best = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
  return best && best[1] > 0 ? best[0] : ',';
}

/** RFC 4180-style CSV parser returning rows of raw cell strings. */
export function parseCsvRows(text: string): string[][] {
  const clean = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const delimiter = detectDelimiter(clean);
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  let hasField = false;

  const endField = () => {
    row.push(field);
    field = '';
    hasField = false;
  };
  const endRow = () => {
    endField();
    rows.push(row);
    row = [];
  };

  for (let i = 0; i < clean.length; i += 1) {
    const ch = clean[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (clean[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      hasField = true;
      continue;
    }
    if (ch === '"' && field.length === 0) {
      inQuotes = true;
      hasField = true;
    } else if (ch === delimiter) {
      endField();
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && clean[i + 1] === '\n') i += 1;
      // Ignore completely empty physical lines.
      if (field.length > 0 || row.length > 0 || hasField) endRow();
    } else {
      field += ch;
      hasField = true;
    }
  }
  if (field.length > 0 || row.length > 0 || hasField) endRow();
  // Drop trailing rows that are entirely empty.
  while (rows.length > 0 && rows[rows.length - 1]!.every((c) => c.trim() === '')) rows.pop();
  return rows;
}

function normaliseHeaders(rawHeaders: readonly string[], extraCount: number): string[] {
  const total = Math.max(rawHeaders.length, extraCount);
  const headers: string[] = [];
  const seen = new Map<string, number>();
  for (let i = 0; i < total; i += 1) {
    const base = (rawHeaders[i] ?? '').trim() || `Column ${i + 1}`;
    const key = base.toLowerCase();
    const count = (seen.get(key) ?? 0) + 1;
    seen.set(key, count);
    headers.push(count === 1 ? base : `${base}_${count}`);
  }
  return headers;
}

function tableFromMatrix(matrix: string[][]): DatasetTable {
  const nonEmptyRows = matrix.filter((r) => r.some((c) => c.trim() !== ''));
  if (nonEmptyRows.length === 0) throw new DatasetParseError('The file is empty.');
  const headerRow = nonEmptyRows[0]!;
  const dataRows = nonEmptyRows.slice(1);
  if (dataRows.length === 0) throw new DatasetParseError('The file has a header row but no data rows.');
  const maxRowWidth = dataRows.reduce((max, r) => Math.max(max, r.length), headerRow.length);
  if (maxRowWidth > DATASET_MAX_COLUMNS) {
    throw new DatasetParseError(`Datasets can have at most ${DATASET_MAX_COLUMNS} columns.`);
  }
  if (dataRows.length > DATASET_MAX_ROWS) {
    throw new DatasetParseError(`Datasets can have at most ${DATASET_MAX_ROWS} rows.`);
  }
  const columns = normaliseHeaders(headerRow, maxRowWidth);
  const rows = dataRows.map((raw) => {
    const record: Record<string, string> = {};
    for (let i = 0; i < columns.length; i += 1) record[columns[i]!] = (raw[i] ?? '').trim();
    return record;
  });
  return { columns, rows };
}

export function parseCsv(bytes: Uint8Array): DatasetTable {
  const text = new TextDecoder().decode(bytes);
  return tableFromMatrix(parseCsvRows(text));
}

function columnIndexFromRef(ref: string | undefined): number | null {
  if (!ref) return null;
  const letters = /^([A-Za-z]+)/.exec(ref)?.[1];
  if (!letters) return null;
  let n = 0;
  for (const ch of letters.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

function xmlAttr(attrs: string, name: string): string | undefined {
  const match = new RegExp(`(?:^|\\s)${name}\\s*=\\s*"([^"]*)"`).exec(attrs) ??
    new RegExp(`(?:^|\\s)${name}\\s*=\\s*'([^']*)'`).exec(attrs);
  return match?.[1];
}

function parseSharedStrings(xml: string): string[] {
  const out: string[] = [];
  for (const si of xml.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)) {
    const inner = si[1] ?? '';
    const parts = [...inner.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map((m) => decodeXml(m[1] ?? ''));
    out.push(parts.join(''));
  }
  return out;
}

async function firstWorksheetPath(zip: JSZip): Promise<string> {
  const workbook = zip.file('xl/workbook.xml');
  const rels = zip.file('xl/_rels/workbook.xml.rels');
  if (workbook && rels) {
    const workbookXml = await workbook.async('string');
    const relsXml = await rels.async('string');
    const sheet = /<sheet\b([^>]*?)\/?>/.exec(workbookXml)?.[1] ?? '';
    const relId = xmlAttr(sheet, 'r:id');
    if (relId) {
      const rel = /<Relationship\b([^>]*?)\/?>/.exec(relsXml.match(new RegExp(`<Relationship\\b[^>]*Id="${relId}"[^>]*?\\/?>`))?.[0] ?? '');
      const target = xmlAttr(rel?.[1] ?? '', 'Target') ?? new RegExp(`Id="${relId}"[^>]*Target="([^"]+)"`).exec(relsXml)?.[1];
      if (target) {
        const clean = target.replace(/^\/+/, '');
        const candidate = clean.startsWith('xl/') ? clean : `xl/${clean}`;
        if (zip.file(candidate)) return candidate;
      }
    }
  }
  if (zip.file('xl/worksheets/sheet1.xml')) return 'xl/worksheets/sheet1.xml';
  const fallback = Object.keys(zip.files).find((name) => /^xl\/worksheets\/.+\.xml$/i.test(name));
  if (!fallback) throw new DatasetParseError('The workbook has no worksheet.');
  return fallback;
}

async function parseXlsxMatrix(bytes: Uint8Array): Promise<string[][]> {
  if (bytes.length < 2 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) {
    throw new DatasetParseError('The file is not a valid .xlsx workbook.');
  }
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(bytes);
  } catch {
    throw new DatasetParseError('The file is not a valid .xlsx workbook.');
  }
  const sheetPath = await firstWorksheetPath(zip);
  const sheetFile = zip.file(sheetPath);
  if (!sheetFile) throw new DatasetParseError('The workbook has no worksheet.');
  const sharedFile = zip.file('xl/sharedStrings.xml');
  const sharedStrings = sharedFile ? parseSharedStrings(await sharedFile.async('string')) : [];
  const xml = await sheetFile.async('string');

  const matrix: string[][] = [];
  let fallbackRowIndex = 0;
  for (const rowMatch of xml.matchAll(/<row\b([^>]*)>([\s\S]*?)<\/row>/g)) {
    const rowAttrs = rowMatch[1] ?? '';
    const rowBody = rowMatch[2] ?? '';
    const rowRef = Number(xmlAttr(rowAttrs, 'r'));
    const rowIdx = Number.isInteger(rowRef) && rowRef > 0 ? rowRef - 1 : fallbackRowIndex;
    fallbackRowIndex = rowIdx + 1;
    const cells: string[] = [];
    let fallbackCol = 0;
    for (const cellMatch of rowBody.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = cellMatch[1] ?? '';
      const body = cellMatch[2] ?? '';
      const ref = xmlAttr(attrs, 'r');
      const col = columnIndexFromRef(ref) ?? fallbackCol;
      fallbackCol = col + 1;
      const type = xmlAttr(attrs, 't') ?? '';
      let value = '';
      if (type === 'inlineStr') {
        const parts = [...body.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map((m) => decodeXml(m[1] ?? ''));
        value = parts.join('');
      } else {
        const rawValue = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(body)?.[1];
        if (rawValue !== undefined) {
          const decoded = decodeXml(rawValue);
          if (type === 's') value = sharedStrings[Number(decoded)] ?? '';
          else if (type === 'b') value = decoded === '1' ? 'TRUE' : 'FALSE';
          else value = decoded;
        }
      }
      while (cells.length < col) cells.push('');
      cells[col] = value;
    }
    if (cells.some((c) => c.trim() !== '')) matrix[rowIdx] = cells;
  }
  return matrix.flatMap((r) => (r ? [r] : []));
}

export async function parseXlsx(bytes: Uint8Array): Promise<DatasetTable> {
  const matrix = await parseXlsxMatrix(bytes);
  return tableFromMatrix(matrix);
}

/** Extract paragraph text from a Word document (`.docx`). */
async function extractDocxText(bytes: Uint8Array): Promise<string> {
  if (bytes.length < 2 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) {
    throw new DatasetParseError('The file is not a valid .docx document.');
  }
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(bytes);
  } catch {
    throw new DatasetParseError('The file is not a valid .docx document.');
  }
  const documentFile = zip.file('word/document.xml');
  if (!documentFile) throw new DatasetParseError('The document has no readable text.');
  const xml = await documentFile.async('string');
  const paragraphs: string[] = [];
  for (const p of xml.matchAll(/<w:p\b[^>]*>([\s\S]*?)<\/w:p>/g)) {
    const inner = p[1] ?? '';
    let text = '';
    for (const token of inner.matchAll(/<w:t\b[^>]*>([\s\S]*?)<\/w:t>|<w:tab\b[^>]*\/>|<w:br\b[^>]*\/>/g)) {
      if (token[1] !== undefined) text += decodeXml(token[1]);
      else if (token[0].startsWith('<w:tab')) text += '\t';
      else text += '\n';
    }
    paragraphs.push(text);
  }
  return paragraphs.join('\n');
}

export function parseTranscriptText(text: string): DatasetTable {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const raw: Array<{ line: string; speaker: string; text: string }> = [];
  let hasSpeaker = false;
  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i]!.trim();
    if (!trimmed) continue;
    const match = /^([A-Za-z][A-Za-z0-9 _.'-]{0,40}):\s+(.+)$/.exec(trimmed);
    if (match) {
      hasSpeaker = true;
      raw.push({ line: String(i + 1), speaker: match[1]!.trim(), text: match[2]!.trim() });
    } else {
      raw.push({ line: String(i + 1), speaker: '', text: trimmed });
    }
  }
  if (raw.length === 0) throw new DatasetParseError('The transcript is empty.');
  if (raw.length > DATASET_MAX_ROWS) {
    throw new DatasetParseError(`Datasets can have at most ${DATASET_MAX_ROWS} rows.`);
  }
  const columns = hasSpeaker ? ['line', 'speaker', 'text'] : ['line', 'text'];
  const rows = raw.map((r) =>
    hasSpeaker ? { line: r.line, speaker: r.speaker, text: r.text } : { line: r.line, text: r.text },
  );
  return { columns, rows };
}

/**
 * Turn validated diarized segments into the transcript table shared by
 * sidecar imports and AI transcription. Rows carry:
 *   line (1-based), speaker, text, startMs, endMs
 */
export function timedTranscriptTable(segments: readonly TimedTranscriptSegment[]): DatasetTable {
  if (segments.length === 0) throw new DatasetParseError('The transcript has no timed segments.');
  if (segments.length > DATASET_MAX_ROWS) {
    throw new DatasetParseError(`Datasets can have at most ${DATASET_MAX_ROWS} rows.`);
  }
  const rows: Array<Record<string, string>> = [];
  let previousStart = -1;
  for (let i = 0; i < segments.length; i += 1) {
    const segment = segments[i]!;
    const text = String(segment.text ?? '').replace(/\r\n?/g, '\n').trim();
    if (!text) throw new DatasetParseError(`Segment ${i + 1} has no text.`);
    const { startMs, endMs } = segment;
    if (
      !Number.isSafeInteger(startMs) ||
      !Number.isSafeInteger(endMs) ||
      startMs < 0 ||
      endMs <= startMs
    ) {
      throw new DatasetParseError(
        `Segment ${i + 1} has an invalid timestamp range (${startMs}–${endMs} ms).`,
      );
    }
    if (startMs < previousStart) {
      throw new DatasetParseError(
        `Segment ${i + 1} starts before segment ${i} in time; timestamps must be chronological.`,
      );
    }
    previousStart = startMs;
    const speaker = String(segment.speaker ?? '').replace(/\s+/g, ' ').trim().slice(0, 120);
    rows.push({
      line: String(i + 1),
      speaker,
      text,
      startMs: String(startMs),
      endMs: String(endMs),
    });
  }
  return { columns: [...TIMED_TRANSCRIPT_COLUMNS], rows };
}

const SRT_TIMING_RE =
  /^\s*(\d{1,3}):(\d{2}):(\d{2})[,.](\d{1,3})\s*-->\s*(\d{1,3}):(\d{2}):(\d{2})[,.](\d{1,3})(?:\s+.*)?$/;
const VTT_TIMING_RE =
  /^\s*(?:(\d{1,3}):)?(\d{2}):(\d{2})\.(\d{1,3})\s*-->\s*(?:(\d{1,3}):)?(\d{2}):(\d{2})\.(\d{1,3})(?:\s+.*)?$/;

function clockMs(
  hours: string | undefined,
  minutes: string,
  seconds: string,
  fraction: string,
): number | null {
  const h = hours === undefined ? 0 : Number(hours);
  const m = Number(minutes);
  const s = Number(seconds);
  if (!Number.isInteger(h) || !Number.isInteger(m) || !Number.isInteger(s)) return null;
  if (m > 59 || s > 59) return null;
  const ms = Number(fraction.padEnd(3, '0').slice(0, 3));
  if (!Number.isInteger(ms)) return null;
  return ((h * 60 + m) * 60 + s) * 1000 + ms;
}

function parseTimingLine(
  line: string,
  format: TimedTranscriptFormat,
): { startMs: number; endMs: number } | null {
  if (format === 'srt') {
    const match = SRT_TIMING_RE.exec(line);
    if (!match) return null;
    const startMs = clockMs(match[1], match[2]!, match[3]!, match[4]!);
    const endMs = clockMs(match[5], match[6]!, match[7]!, match[8]!);
    if (startMs === null || endMs === null) return null;
    return { startMs, endMs };
  }
  const match = VTT_TIMING_RE.exec(line);
  if (!match) return null;
  const startMs = clockMs(match[1], match[2]!, match[3]!, match[4]!);
  const endMs = clockMs(match[5], match[6]!, match[7]!, match[8]!);
  if (startMs === null || endMs === null) return null;
  return { startMs, endMs };
}

function decodeCueEntities(text: string): string {
  return decodeXml(text)
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lrm;|&rlm;/gi, '');
}

function cleanCueLine(line: string): { speaker: string; text: string } {
  let speaker = '';
  let out = line.replace(
    /<v(?:\.[^\s>]+)*\s+([^>]+)>([\s\S]*?)<\/v>/gi,
    (_match, name: string, inner: string) => {
      if (!speaker) speaker = decodeCueEntities(name.trim());
      return inner;
    },
  );
  const openVoice = /<v(?:\.[^\s>]+)*\s+([^>]+)>/i.exec(out);
  if (openVoice && !speaker) speaker = decodeCueEntities(openVoice[1]!.trim());
  out = decodeCueEntities(out.replace(/<[^>]+>/g, '')).trim();
  return { speaker, text: out };
}

function cueTextLines(rawLines: readonly string[]): { speaker: string; lines: string[] } {
  let voiceSpeaker = '';
  const cleaned: string[] = [];
  for (const rawLine of rawLines) {
    const cleanedLine = cleanCueLine(rawLine.trim());
    if (cleanedLine.speaker && !voiceSpeaker) voiceSpeaker = cleanedLine.speaker;
    if (cleanedLine.text) cleaned.push(cleanedLine.text);
  }
  if (cleaned.length === 0) return { speaker: voiceSpeaker, lines: [] };
  const speakerRe = /^([A-Za-z][A-Za-z0-9 _.'-]{0,40}):\s+(.+)$/;
  let speaker = voiceSpeaker;
  const first = speakerRe.exec(cleaned[0]!);
  if (first) {
    const colonSpeaker = first[1]!.trim();
    if (!speaker) speaker = colonSpeaker;
    if (speaker.toLowerCase() === colonSpeaker.toLowerCase()) {
      cleaned[0] = first[2]!.trim();
    }
  }
  if (!speaker) return { speaker: '', lines: cleaned.filter(Boolean) };
  const normalized = cleaned
    .map((line) => {
      const match = speakerRe.exec(line);
      if (match && match[1]!.trim().toLowerCase() === speaker.toLowerCase()) return match[2]!.trim();
      return line;
    })
    .filter(Boolean);
  return { speaker, lines: normalized };
}

/**
 * Parse a deterministic `.srt` or `.vtt` sidecar transcript into rows with
 * speaker, text and millisecond timestamps. Supports VTT voice spans (`<v Name>`),
 * colon-prefixed speakers (`P1: …`), cue identifiers, NOTE/STYLE/REGION blocks
 * and common inline tags/entities.
 */
export function parseTimedTranscriptText(
  format: TimedTranscriptFormat,
  text: string,
): DatasetTable {
  const clean = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  if (!clean.trim()) throw new DatasetParseError('The transcript is empty.');
  const blocks = clean
    .replace(/\r\n?/g, '\n')
    .split(/\n\s*\n/)
    .map((block) => block.split('\n'))
    .filter((lines) => lines.some((line) => line.trim() !== ''));
  const segments: TimedTranscriptSegment[] = [];
  for (let blockIndex = 0; blockIndex < blocks.length; blockIndex += 1) {
    const lines = blocks[blockIndex]!;
    const firstLine = lines[0]!.trim();
    if (format === 'vtt') {
      if (/^WEBVTT(?:\s|$)/.test(firstLine)) continue;
      if (/^(NOTE|STYLE|REGION)(?:\s|$)/.test(firstLine)) continue;
    }
    let timingIndex = -1;
    let timing: { startMs: number; endMs: number } | null = null;
    for (let i = 0; i < Math.min(lines.length, 2); i += 1) {
      const parsed = parseTimingLine(lines[i]!.trim(), format);
      if (parsed) {
        timingIndex = i;
        timing = parsed;
        break;
      }
    }
    if (!timing || timingIndex < 0) {
      if (format === 'vtt' && /^WEBVTT(?:\s|$)/.test(firstLine)) continue;
      throw new DatasetParseError(
        `Cue ${blockIndex + 1} in the .${format} transcript has no valid timing line.`,
      );
    }
    if (timing.endMs <= timing.startMs) {
      throw new DatasetParseError(
        `Cue ${blockIndex + 1} ends before it starts (${timing.startMs}–${timing.endMs} ms).`,
      );
    }
    const parsedText = cueTextLines(lines.slice(timingIndex + 1));
    const textValue = parsedText.lines.join('\n').trim();
    if (!textValue) continue;
    segments.push({
      ...(parsedText.speaker ? { speaker: parsedText.speaker } : {}),
      text: textValue,
      startMs: timing.startMs,
      endMs: timing.endMs,
    });
  }
  return timedTranscriptTable(segments);
}

export async function parseDatasetFile(
  format: DatasetFileFormat,
  bytes: Uint8Array,
  fileName = '',
): Promise<ParsedDatasetFile> {
  if (bytes.byteLength === 0) throw new DatasetParseError('The file is empty.');
  if (bytes.byteLength > DATASET_MAX_BYTES) {
    throw new DatasetParseError('Datasets can be at most 10 MB.');
  }
  const mime = mimeForFile(format, fileName);
  if (format === 'csv') return { kind: 'tabular', format, mime, table: parseCsv(bytes) };
  if (format === 'xlsx') return { kind: 'tabular', format, mime, table: await parseXlsx(bytes) };
  if (format === 'docx') {
    const text = await extractDocxText(bytes);
    return { kind: 'transcript', format, mime, table: parseTranscriptText(text) };
  }
  if (format === 'srt' || format === 'vtt') {
    const text = new TextDecoder().decode(bytes);
    return { kind: 'transcript', format, mime, table: parseTimedTranscriptText(format, text) };
  }
  if (format === 'audio' || format === 'video') {
    return { kind: 'media', format, mime };
  }
  const text = new TextDecoder().decode(bytes);
  return { kind: 'transcript', format, mime, table: parseTranscriptText(text) };
}

export function serializeTable(table: DatasetTable): string {
  return JSON.stringify({ columns: table.columns, rows: table.rows });
}

export function deserializeTable(json: string): DatasetTable {
  const parsed: unknown = JSON.parse(json);
  if (
    !parsed ||
    typeof parsed !== 'object' ||
    !Array.isArray((parsed as { columns?: unknown }).columns) ||
    !Array.isArray((parsed as { rows?: unknown }).rows)
  ) {
    throw new DatasetParseError('The stored dataset version is unreadable.');
  }
  const columns = (parsed as { columns: unknown[] }).columns.filter((c): c is string => typeof c === 'string');
  const rows = (parsed as { rows: unknown[] }).rows.filter(
    (r): r is Record<string, string> => r !== null && typeof r === 'object' && !Array.isArray(r),
  );
  return { columns, rows };
}
