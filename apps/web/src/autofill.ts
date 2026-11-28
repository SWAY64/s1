// Auto-Fill: turn a screenshot (or pasted text) of an agent's message into
// lead fields. Everything happens on this device: the screenshot is read by
// Tesseract running in the browser, from files S1 serves itself (see
// vite.config.ts). Nothing is sent to any outside service.

// note: only what the message adds beyond the contact details (for a new lead).
// text: the whole message, tidied (for a call note, where the message is the note).
// company: an agency or firm named in the message, if one is.
export type Found = { firstName: string; lastName: string; mobile: string; phone: string; email: string; company: string; note: string; text: string };

// ---- Reading the screenshot ----
export async function readImage(file: Blob, onProgress?: (p: number) => void): Promise<string> {
  const { createWorker } = await import('tesseract.js');
  const base = `${location.origin}/ocr`;
  const worker = await createWorker('eng', 1, {
    workerPath: `${base}/worker.min.js`, corePath: `${base}/`, langPath: base,
    workerBlobURL: false, gzip: true,
    logger: (m: { status: string; progress: number }) => { if (m.status === 'recognizing text') onProgress?.(m.progress); },
  });
  try {
    const { data } = await worker.recognize(await prepare(file));
    return data.text;
  } finally { await worker.terminate(); }
}

// Phone screenshots read better larger and in plain grey; light text on a
// coloured message bubble is flipped to dark-on-light so it reads too.
async function prepare(file: Blob): Promise<HTMLCanvasElement> {
  const img = await createImageBitmap(file);
  const scale = img.width < 1200 ? 2 : 1;
  const c = document.createElement('canvas');
  c.width = img.width * scale; c.height = img.height * scale;
  const g = c.getContext('2d', { willReadFrequently: true })!;
  g.imageSmoothingQuality = 'high';
  g.drawImage(img, 0, 0, c.width, c.height);
  const px = g.getImageData(0, 0, c.width, c.height);
  const d = px.data;
  // Work in rows of 8px bands: a band whose background is dark gets flipped.
  const W = c.width, band = 8 * scale;
  for (let y0 = 0; y0 < c.height; y0 += band) {
    const y1 = Math.min(c.height, y0 + band);
    let sum = 0, n = 0;
    for (let y = y0; y < y1; y++) for (let x = 0; x < W; x += 4) { const i = (y * W + x) * 4; sum += lum(d, i); n++; }
    const flip = sum / n < 110;
    for (let y = y0; y < y1; y++) for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4; let v = lum(d, i); if (flip) v = 255 - v;
      d[i] = d[i + 1] = d[i + 2] = v;
    }
  }
  g.putImageData(px, 0, 0);
  return c;
}
const lum = (d: Uint8ClampedArray, i: number) => 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];

// ---- Picking out the details ----
// Phone-screen clutter that isn't part of the message.
const CLUTTER = /^(today|yesterday|delivered|read|seen|imessage|text message|sms|mms|edited|reply|copy|\d{1,2}:\d{2}\s*(am|pm)?|(today|yesterday|mon|tue|wed|thu|fri|sat|sun)\w*,?\s*(at\s*)?\d{1,2}:\d{2}.*|\d{1,2}\s+\w{3}\s+\d{4}.*|[<>«»|•·\-–—_=+*#~^%()[\]{}\s]*)$/i;
const NOT_NAMES = new Set(('hi hey hello dear thanks thank cheers regards kind best warm mate team sam samuel way group broker finance loan home mobile phone email ' +
  'email: mob tel ph name client buyer buyers vendor purchaser today tomorrow yesterday monday tuesday wednesday thursday friday saturday sunday january february march april may june july august ' +
  'september october november december street st road rd avenue ave drive dr court ct place pl lane crescent parade unit level suite nsw vic qld wa sa tas act nt australia ' +
  'please could can would will just also they he she we i the a an and or to for of re fwd ok yes no new lead referral pre approval preapproval property house apartment auction contract sold').split(' '));

const WORD = "[A-Z][a-zA-Z'’-]+";
const isName = (w: string) => /^[A-Z][a-zA-Z'’-]+$/.test(w) && !NOT_NAMES.has(w.toLowerCase()) && w.length > 1;

export function parseMessage(raw: string): Found {
  const lines = raw.replace(/\r/g, '').split('\n').map((l) => l.replace(/\s+/g, ' ').trim()).filter((l) => l && !CLUTTER.test(l));
  const text = lines.join('\n');

  // Email and Australian mobile.
  const email = (text.match(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/) ?? [''])[0].replace(/[.,;]+$/, '').toLowerCase();
  let mobile = '';
  const m = text.replace(/[Oo](?=\d)|(?<=\d)[Oo]/g, '0').match(/(?:\+?61[\s-]?|0)4(?:[\s-]?\d){8}/);
  if (m) { const digits = m[0].replace(/\D/g, '').replace(/^61/, '0'); mobile = `${digits.slice(0, 4)} ${digits.slice(4, 7)} ${digits.slice(7)}`; }

  // The client's name, from the strongest clue to the weakest.
  let name: string[] = [];
  const tryPattern = (re: RegExp) => {
    if (name.length) return;
    for (const hit of text.matchAll(re)) {
      const words = hit[1].split(/\s+/).filter(isName);
      // A couple ("John and Mary Smith"): the first person, with the shared surname.
      if (/\s(and|&)\s/.test(hit[1]) && words.length >= 3) { name = [words[0], words[words.length - 1]]; return; }
      if (words.length) { name = words.slice(0, 3); return; }
    }
  };
  tryPattern(new RegExp(`(?:name|client|buyer|purchaser|vendor|customer)s?(?: name)?\\s*(?:is|:|-|–)\\s*(${WORD}(?: ${WORD}){0,2})`, 'g'));
  tryPattern(new RegExp(`(?:refer(?:ring|red)?|introduc(?:e|ing)|intro|meet|call|contact|ring|speak (?:to|with)|chat (?:to|with)|in touch with|details for|number for|this is)\\s+(?:you\\s+(?:to\\s+)?)?(?:my\\s+|our\\s+|a\\s+)?(?:(?:client|buyer|purchaser|friend|customer)s?,?\\s+)?(${WORD}(?:\\s+(?:and|&)\\s+${WORD})?(?: ${WORD}){0,2})`, 'g'));
  if (!name.length) {
    // A name written next to the phone or email on the same line.
    for (const l of lines) if ((mobile && /\d{3}/.test(l) && /4\d/.test(l)) || (email && l.toLowerCase().includes(email))) {
      // Only capitalised words that sit together ("Mike from the Bondi…" gives Mike, not Mike Bondi).
      const run: string[] = [];
      for (const w of l.split(/\s+/).map((x) => x.replace(/[,;:.!?]+$/, ''))) {
        if (isName(w)) { run.push(w); if (run.length === 2) break; }
        else if (run.length) break;
      }
      if (run.length) { name = run; break; }
    }
  }
  // Only when no name is written in the message: a guess from the email address
  // (john.smith@… gives John Smith; a single word like jsmith@… gives nothing).
  if (!name.length && email) {
    const parts = email.split('@')[0].split(/[._-]/).filter((p) => /^[a-z]{2,}$/.test(p));
    if (parts.length >= 2) name = parts.slice(0, 2).map((p) => p[0].toUpperCase() + p.slice(1));
  }

  // A business number for companies: the mobile, or else a landline or 13/1300/1800 number.
  let phone = mobile;
  const land = !phone && text.match(/(?:\(0[2378]\)|0[2378])[\s-]?\d{4}[\s-]?\d{4}|1[38]00[\s-]?\d{3}[\s-]?\d{3}|13[\s-]?\d{2}[\s-]?\d{2}\b/);
  if (land) phone = land[0].replace(/[()]/g, '').replace(/\s+/g, ' ').trim();
  return { firstName: name[0] ?? '', lastName: name.slice(1).join(' '), mobile, phone, email, company: companyFrom(text), note: noteFrom(lines, name, mobile, email), text: lines.filter((l, i) => !(i === 0 && /^([A-Z][a-zA-Z'’-]+\s?){1,3}$/.test(l))).join('\n') };
}

// An agency or firm: capitalised words ending in a business word ("Harbour
// Property Co", "Ray White Bondi Real Estate"), or a known agency brand.
const BIZ_END = "Real Estate|Realty|Property(?: Co| Group)?|Properties|Estate Agents|Agents|Agency|Group|Partners|Finance|Financial|Legal|Lawyers|Law|Conveyancing|Accounting|Accountants|Advisory|Pty Ltd|Co";
const BRANDS = /\b(Ray ?White|LJ ?Hooker|McGrath|Belle Property|Harcourts|Century 21|Raine (?:&|and) Horne|First National|PRD|Place Estate Agents|Coronis|Remax|RE\/MAX)(?:[ -–]+[A-Z][a-zA-Z]+(?: [A-Z][a-zA-Z]+)?)?/;
function companyFrom(text: string): string {
  const brand = text.match(BRANDS);
  if (brand) return brand[0].trim();
  const m = text.match(new RegExp(`\\b((?:[A-Z][\\w&'’-]*\\s+){1,4}(?:${BIZ_END}))\\b`));
  return m ? m[1].replace(/^(Hi|Hey|From|At|With|The)\s+/, '').trim() : '';
}

// The note keeps only what the message says beyond the contact details: the
// name, mobile and email (and lines like "Mob: …") are left out, as are
// greetings, sign-offs, the sender's name at the top and short replies.
const FILLER = new Set(('hi hey hello dear thanks thank you cheers regards kind best warm mate sam name client clients buyer buyers purchaser vendor customer ' +
  'mobile mob phone ph tel cell number no email e m is are on at and or the my his her their our a an to for of please can could would you me him them it ' +
  'call ring give contact details below here his hers new one lead from re fwd fw s').split(' '));
function noteFrom(lines: string[], name: string[], mobile: string, email: string): string {
  const own = new Set(name.map((n) => n.toLowerCase()));
  const digits = mobile.replace(/\D/g, '');
  // The sender's name shown at the top of a phone screenshot: a short line of only capitalised words.
  const body = lines.filter((l, i) => !(i === 0 && /^([A-Z][a-zA-Z'’-]+\s?){1,3}$/.test(l)));
  // Sentences, also broken where a phone number or email sits (messages often run on without full stops).
  const sentences = body.join(' ')
    .replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+|(?:\+?61[\s-]?|0)4(?:[\s-]?[\dOo]){8}/g, '\n')
    .split(/(?<=[.!?])\s+|\s*\n\s*/).map((x) => x.replace(/^[\s,;:–-]+/, ''));
  const keep: string[] = [];
  for (let s of sentences) {
    s = s.replace(/^(hi|hey|hello|dear|morning|afternoon)\b[^,.!?]*[,!]\s*/i, '');   // "Hi Sam, …"
    const plain = s
      .replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, ' ')
      .replace(/(?:\+?61[\s-]?|0)4(?:[\s-]?[\dOo]){8}/g, (m) => (digits && m.replace(/\D/g, '').replace(/^61/, '0').length >= 9 ? ' ' : m));
    const words = plain.toLowerCase().replace(/[’']s\b/g, '').match(/[a-z][a-z-]+/g) ?? [];
    const meaning = words.filter((w) => !FILLER.has(w) && !own.has(w));
    if (meaning.length < 2) continue;                                                     // just contact details or a label
    if (/^(thanks|thank you|cheers|regards|kind regards|talk soon|speak soon)\b/i.test(s) && words.length <= 6) continue;   // sign-off or a short reply
    keep.push(s.trim());
  }
  return keep.join(' ').trim();
}

// For a call note: every pair of capitalised words that could be a person's
// name ("Chloe Bennett called back…"), to look up in S1. At most five.
export function nameCandidates(text: string, found?: Found): string[] {
  const out = new Set<string>();
  if (found?.firstName && found.lastName) out.add(`${found.firstName} ${found.lastName}`);
  const words = text.split(/\s+/).map((w) => w.replace(/[,;:.!?)(]+$|^[("']+/g, '').replace(/[’']s$/, ''));
  for (let i = 0; i < words.length - 1 && out.size < 5; i++) if (isName(words[i]) && isName(words[i + 1])) out.add(`${words[i]} ${words[i + 1]}`);
  return [...out];
}
