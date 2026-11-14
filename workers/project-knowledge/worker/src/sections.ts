// Cut a markdown document into sections by heading.
// One section = the text between a heading and the next heading of any level, labelled with the
// full heading path ("Part 1 — Product Bets > Number of bets"). A section longer than MAX_PART is
// split on paragraph boundaries into parts, because the embedding only reads ~2,000 characters.

export const MAX_PART = 1800;

export interface Provenance {
  source: string | null;      // 'confluence' | 'pdf' | 'deck' | null
  space: string | null;
  page_id: string | null;
  author: string | null;
  fetched_at: string | null;  // YYYY-MM-DD
  note: string | null;        // the provenance line itself, trimmed
}

export interface Section {
  heading_path: string;       // '' for text before the first sub-heading
  ord: number;                // position of the section in the document
  part: number;               // 0 unless the section was split
  body: string;
}

export interface ParsedDoc {
  title: string;
  provenance: Provenance;
  sections: Section[];
}

const clean = (h: string) => h.replace(/\*\*|__/g, '').replace(/\s+/g, ' ').trim();

export function parseProvenance(text: string): Provenance {
  const head = text.split('\n').slice(0, 12).join('\n');
  const p: Provenance = { source: null, space: null, page_id: null, author: null, fetched_at: null, note: null };
  const line = head.split('\n').find((l) => /^>\s*\*\*(Fetched from|Transcribed from|Source)/i.test(l) || /^>\s*\*\*Source\*\*/i.test(l));
  if (line) p.note = line.replace(/^>\s*/, '').replace(/\*\*/g, '').trim().slice(0, 400);
  let m = /Fetched from Confluence (\d{4}-\d{2}-\d{2})/i.exec(head);
  if (m) { p.source = 'confluence'; p.fetched_at = m[1]; }
  m = /Transcribed from .*? on (\d{4}-\d{2}-\d{2})/i.exec(head);
  if (m) { p.source = /deck/i.test(head) ? 'deck' : 'pdf'; p.fetched_at = m[1]; }
  if (!p.source && /Source\*?\*?:\s*Confluence/i.test(head)) p.source = 'confluence';
  m = /space `([^`]+)`/.exec(head); if (m) p.space = m[1];
  m = /page `(\d+)`/.exec(head); if (m) p.page_id = m[1];
  m = /author ([^,.\n*]+)/.exec(head); if (m) p.author = m[1].trim();
  return p;
}

function splitLong(body: string): string[] {
  if (body.length <= MAX_PART) return [body];
  const paras = body.split(/\n{2,}/);
  const out: string[] = [];
  let cur = '';
  for (const para of paras) {
    // a single paragraph longer than MAX_PART is cut on line, then on hard length
    const pieces = para.length <= MAX_PART ? [para]
      : para.split('\n').flatMap((l) => (l.length <= MAX_PART ? [l] : l.match(new RegExp(`[\\s\\S]{1,${MAX_PART}}`, 'g')) ?? []));
    for (const piece of pieces) {
      if (cur && cur.length + piece.length + 2 > MAX_PART) { out.push(cur); cur = ''; }
      cur = cur ? `${cur}\n\n${piece}` : piece;
    }
  }
  if (cur) out.push(cur);
  return out;
}

/** Drop a leading YAML frontmatter block (--- … ---), which project documents carry and company documents do not. */
export function stripFrontmatter(text: string): string {
  const t = text.replace(/\r\n?/g, '\n');
  const m = /^---\n[\s\S]*?\n---[ \t]*(\n|$)/.exec(t);
  return m ? t.slice(m[0].length) : text;
}

export function parseDoc(text: string, fallbackTitle: string): ParsedDoc {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  let title = fallbackTitle;
  const stack: { level: number; text: string }[] = [];
  const raw: { path: string; lines: string[] }[] = [{ path: '', lines: [] }];
  let inFence = false;
  let titleTaken = false;

  for (const line of lines) {
    if (/^\s*(```|~~~)/.test(line)) inFence = !inFence;
    const h = inFence ? null : /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
    if (!h) { raw[raw.length - 1].lines.push(line); continue; }
    const level = h[1].length;
    const text2 = clean(h[2]);
    if (level === 1 && !titleTaken && stack.length === 0 && raw.length === 1 && raw[0].lines.join('').trim() === '') {
      title = text2; titleTaken = true; continue;   // the document's own H1 is its title, not a section
    }
    while (stack.length && stack[stack.length - 1].level >= level) stack.pop();
    stack.push({ level, text: text2 });
    raw.push({ path: stack.map((s) => s.text).join(' > '), lines: [] });
  }

  const sections: Section[] = [];
  let ord = 0;
  for (const r of raw) {
    const body = r.lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
    if (!body) continue;                            // heading directly followed by a sub-heading
    const parts = splitLong(body);
    parts.forEach((b, part) => sections.push({ heading_path: r.path, ord, part, body: b }));
    ord++;
  }
  return { title, provenance: parseProvenance(text), sections };
}
