// Auto-Fill: turn a screenshot (or pasted text) of an agent's message into
// lead fields. Everything happens on this device: the screenshot is read by
// Tesseract running in the browser, from files S1 serves itself (see
// vite.config.ts). Nothing is sent to any outside service.

// note: only what the message adds beyond the contact details (for a new lead).
// text: the whole message, tidied (for a call note, where the message is the note).
// company: an agency or firm named in the message, if one is.
// website: a web address written in it ("https://www.tooheypm.com.au/" gives tooheypm.com.au).
export type Found = { website: string; firstName: string; lastName: string; mobile: string; phone: string; email: string; company: string; note: string; text: string; birthday: string; title: string; guess: Guess };   // title: their job title, from a signature ("Buyers Agent & Director"); guess: see Guess
// Best guesses, shown as guesses: the company and website from a work email (never a personal one like
// Gmail), and from the job title whether they run the business, and what industry and role they're in.
export type Guess = { company: string; website: string; position: string; industry: string; role: string };   // birthday: yyyy-mm-dd or ''

// ---- Reading the screenshot ----
// Read twice: once tuned for dark text on a light background, once for light
// text on a dark or coloured one (message bubbles, contact cards over a
// photo). Both readings go to the parser.
// The reader's code is fetched once, a few seconds after S1 opens (warmReader), so a tab left open across a
// release still has it: a release replaces S1's files, and the old ones it would ask for later are gone.
let reader: Promise<typeof import('tesseract.js')> | null = null;
const loadReader = () => (reader ??= import('tesseract.js').catch((e) => { reader = null; throw e; }));
export const warmReader = () => { loadReader().catch(() => { /* tried again when a picture is read */ }); };
// A release happened since this page opened, and the reader wasn't fetched yet: a refresh fixes it.
export const isStaleBuild = (e: unknown) => /dynamically imported module|importing a module script failed|error loading dynamically imported/i.test(String((e as Error)?.message ?? e));

export async function readImage(file: Blob, onProgress?: (p: number) => void): Promise<string> {
  const { createWorker } = await loadReader();
  const base = `${location.origin}/ocr`;
  let pass = 0;
  const worker = await createWorker('eng', 1, {
    workerPath: `${base}/worker.min.js`, corePath: `${base}/`, langPath: base,
    workerBlobURL: false, gzip: true,
    logger: (m: { status: string; progress: number }) => { if (m.status === 'recognizing text') onProgress?.((pass + m.progress) / 2); },
  });
  try {
    // "Sparse text": find text wherever it sits (contact cards, app screens), not just in paragraphs.
    await worker.setParameters({ tessedit_pageseg_mode: '11' as any });
    const [dark, light] = await prepare(file);
    const a = (await worker.recognize(dark)).data;
    pass = 1;
    const b = (await worker.recognize(light)).data;
    // The more confident reading leads; the other only adds lines it doesn't already have.
    return a.confidence >= b.confidence ? mergeReadings(a.text, b.text) : mergeReadings(b.text, a.text);
  } finally { await worker.terminate(); }
}

// Lines from both readings: all of the first, then any line of the second
// that isn't a misreading of one already there (one sharing a longer word or
// a run of digits with it, e.g. "Surlp Agrawal" beside "Suri Agrawal").
export function mergeReadings(first: string, second: string): string {
  const key = (l: string) => l.toLowerCase().replace(/[^a-z0-9@]/g, '');
  const tokens = (l: string) => (l.toLowerCase().match(/[a-z]{5,}|\d{3,}|[\w.+-]+@[\w.-]+/g) ?? []);
  const keep = first.split('\n').filter((l) => key(l).length >= 2);
  const seenKeys = new Set(keep.map(key)), seenTok = new Set(keep.flatMap(tokens));
  for (const l of second.split('\n')) {
    const k = key(l);
    if (k.length < 2 || seenKeys.has(k) || tokens(l).some((t) => seenTok.has(t))) continue;
    keep.push(l); seenKeys.add(k); tokens(l).forEach((t) => seenTok.add(t));
  }
  return keep.join('\n');
}

// Grey, enlarged if small, and each pixel compared with its surroundings
// (local contrast), so faint text on a gradient or photo still stands out.
// Some browsers can't decode every pasted picture with createImageBitmap; an <img> from a data: URL is the fallback.
async function decode(file: Blob): Promise<ImageBitmap | HTMLImageElement> {
  try { return await createImageBitmap(file); }
  catch {
    const url = await new Promise<string>((ok, no) => { const r = new FileReader(); r.onload = () => ok(String(r.result)); r.onerror = () => no(new Error('couldn’t open the picture')); r.readAsDataURL(file); });
    const im = new Image(); im.src = url;
    await im.decode().catch(() => { throw new Error(`picture type ${file.type || 'unknown'} not supported`); });
    return im;
  }
}
export async function prepare(file: Blob): Promise<[HTMLCanvasElement, HTMLCanvasElement]> {
  const img = await decode(file);
  // Small crops (a name on a card) are enlarged more, so the letters are big enough to read.
  const scale = img.width < 600 ? 3 : img.width < 1200 ? 2 : 1;
  const W = img.width * scale, H = img.height * scale;
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const g = c.getContext('2d', { willReadFrequently: true })!;
  g.imageSmoothingQuality = 'high';
  g.drawImage(img, 0, 0, W, H);
  const px = g.getImageData(0, 0, W, H).data;
  const grey = new Float32Array(W * H);
  for (let i = 0; i < W * H; i++) grey[i] = 0.299 * px[i * 4] + 0.587 * px[i * 4 + 1] + 0.114 * px[i * 4 + 2];
  // Local average over a square window, via a summed-area table.
  const sum = new Float64Array((W + 1) * (H + 1));
  for (let y = 0; y < H; y++) { let row = 0; for (let x = 0; x < W; x++) { row += grey[y * W + x]; sum[(y + 1) * (W + 1) + x + 1] = sum[y * (W + 1) + x + 1] + row; } }
  const r = 24 * scale, K = 4;
  const mk = (sign: 1 | -1) => {
    const out = document.createElement('canvas'); out.width = W; out.height = H;
    const og = out.getContext('2d')!; const im = og.createImageData(W, H); const d = im.data;
    for (let y = 0; y < H; y++) {
      const y0 = Math.max(0, y - r), y1 = Math.min(H, y + r + 1);
      for (let x = 0; x < W; x++) {
        const x0 = Math.max(0, x - r), x1 = Math.min(W, x + r + 1);
        const mean = (sum[y1 * (W + 1) + x1] - sum[y0 * (W + 1) + x1] - sum[y1 * (W + 1) + x0] + sum[y0 * (W + 1) + x0]) / ((x1 - x0) * (y1 - y0));
        const v = Math.max(0, Math.min(255, 255 + sign * (grey[y * W + x] - mean) * K));
        const i = (y * W + x) * 4; d[i] = d[i + 1] = d[i + 2] = v; d[i + 3] = 255;
      }
    }
    og.putImageData(im, 0, 0);
    return out;
  };
  return [mk(1), mk(-1)];   // dark text becomes black on white; light text becomes black on white
}

// ---- Picking out the details ----
// Phone-screen clutter that isn't part of the message.
const CLUTTER = /^(today|yesterday|delivered|read|seen|imessage|text message|sms|mms|edited|reply|copy|\d{1,2}:\d{2}\s*(am|pm)?|(today|yesterday|mon|tue|wed|thu|fri|sat|sun)\w*,?\s*(at\s*)?\d{1,2}:\d{2}.*|\d{1,2}\s+\w{3}\s+\d{4}.*|[<>«»|•·\-–—_=+*#~^%()[\]{}\s]*)$/i;
const NOT_NAMES = new Set(('hi hey hello dear thanks thank cheers regards kind best warm mate team sam samuel way group broker finance loan home mobile phone email ' +
  'email: mob tel ph name client buyer buyers vendor purchaser today tomorrow yesterday monday tuesday wednesday thursday friday saturday sunday january february march april may june july august ' +
  'september october november december street st road rd avenue ave drive dr court ct place pl lane crescent parade unit level suite nsw vic qld wa sa tas act nt australia ' +
  'please could can would will just also they he she we i the a an and or to for of re fwd ok yes no new lead referral pre approval preapproval property house apartment auction contract sold ' +
  'contact contacts photo poster notes note message video mail edit share add favourites favorites ringtone directions call ring text sms phoned called').split(' '));

const WORD = "[A-Z][a-zA-Z'’-]+";
// A web address: https://…, www.…, or a bare domain with a known ending (tooheypm.com.au, raywhite.com/bondi).
const SITE = /\b(?:https?:\/\/)?(?:www\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|net|org|biz|info|io|co|au|nz|uk)(?:\.[a-z]{2})?(?:\/[^\s]*)?/gi;
// Words that make the second half of a signature line a job title.
const ROLE = /\b(agent|director|manager|principal|broker|partner|sales|buyers?|property|consultant|advis[eo]r|lawyer|solicitor|conveyancer|accountant|associate|head|ceo|cfo|coo|founder|owner|specialist|officer|coordinator|executive|assistant|planner|valuer|inspector|builder|realtor|licensee|auctioneer|leasing|lending|mortgage|finance|analyst|engineer|architect)\b/i;
// "FOKAS" → "Fokas", "O'NEIL" → "O'Neil", "SMITH-JONES" → "Smith-Jones"; mixed case ("McDonald") is kept as written.
const normalCase = (w: string) => (w === w.toUpperCase() || w === w.toLowerCase() ? w.toLowerCase().replace(/(^|['’-])([a-z])/g, (_, a: string, b: string) => a + b.toUpperCase()) : w);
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
  let title = '', sigLine = -1;
  // A signature line: name, then their job title after a slash, bar or dash ("LILY FOKAS / BUYERS AGENT & DIRECTOR",
  // "Tom Nguyen | Sales Agent"). Often all in capitals, which is put into normal case.
  lines.forEach((l, i) => {
    const parts = l.split(/\s+[/|–—·•]\s+|\s+-\s+/);
    if (parts.length < 2) return;
    const who = parts[0].split(/\s+/).filter(Boolean), role = parts.slice(1).join(' ').trim();
    // In capitals only two words count ("RAY WHITE BONDI / SALES" is a firm, not a person).
    const named = who.length >= 2 && who.length <= (parts[0] === parts[0].toUpperCase() ? 2 : 3) && who.every((w) => /^[A-Za-z][A-Za-z'’-]+$/.test(w) && !NOT_NAMES.has(w.toLowerCase()));
    if (!named || !(ROLE.test(role) || l === l.toUpperCase())) return;
    if (!name.length) { name = who.map(normalCase); sigLine = i; }
    if (!title && name.length && who.map(normalCase).join(' ') === name.join(' ')) title = role.split(/\s+/).map((w, j) => (j > 0 && /^(and|of|the|for|in)$/i.test(w) ? w.toLowerCase() : normalCase(w))).join(' ');
  });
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
  // A contact card or signature: a line that is just a name ("Suri 👔 Agrawal").
  let nameLine = -1;
  if (!name.length) {
    lines.forEach((l, i) => {
      if (name.length) return;
      const words = l.split(/\s+/).map((w) => w.replace(/^[^A-Za-z]+|[^A-Za-z'’-]+$/g, '')).filter(Boolean);
      if (words.length >= 2 && words.length <= 3 && words.every(isName) && l !== l.toUpperCase()) { name = words; nameLine = i; }
    });
  } else nameLine = sigLine >= 0 ? sigLine : lines.findIndex((l) => l.includes(name[0]) && (!name[1] || l.includes(name[1])));
  // A name line all in capitals ("LILY FOKAS") counts when the email is theirs (lily@…).
  if (!name.length && email) {
    const local = email.split('@')[0].split(/[._-]/)[0];
    lines.forEach((l, i) => {
      if (name.length) return;
      const words = l.split(/\s+/);
      if (l === l.toUpperCase() && words.length >= 2 && words.length <= 3 && words.every((w) => /^[A-Z][A-Z'’-]+$/.test(w)) && words[0].toLowerCase() === local) { name = words.map(normalCase); nameLine = sigLine = i; }
    });
  }
  // A card or signature with the job title on the line under the name ("Chester Toohey" / "Managing Director").
  let titleLine = -1;
  if (!title && nameLine >= 0) {
    const next = lines[nameLine + 1] ?? '';
    // Written like a title (each word capitalised: "Managing Director", "BUYERS AGENT"), not a sentence that mentions property.
    if (next && next.split(/\s+/).length <= 6 && !/[\d@]/.test(next) && ROLE.test(next) && next.split(/\s+/).every((w) => /^[A-Z&/+-]/.test(w) || /^(and|of|the|for|in)$/i.test(w))) {
      title = next.split(/\s+/).map((w, j) => (j > 0 && /^(and|of|the|for|in)$/i.test(w) ? w.toLowerCase() : normalCase(w))).join(' ');
      titleLine = nameLine + 1;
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
  // A web address: written with https:// or www., or a bare domain like tooheypm.com.au (never the email's own).
  const site = (text.replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, ' ').match(SITE) ?? [])[0];
  const website = site ? site.replace(/^https?:\/\//i, '').replace(/^www\./i, '').replace(/[/.,;:)]+$/, '').toLowerCase().slice(0, 200) : '';
  return { website, guess: guessFrom(email, title, text), title, birthday: birthdayFrom(text), firstName: name[0] ?? '', lastName: name.slice(1).join(' '), mobile, phone, email, company: companyFrom(text) || cardCompany(lines, nameLine), note: noteFrom(lines.filter((_, i) => i !== sigLine && i !== titleLine), name, mobile, email), text: lines.filter((l, i) => !(i === 0 && /^([A-Z][a-zA-Z'’-]+\s?){1,3}$/.test(l))).join('\n') };
}

// Email domains that belong to everyone (no company in them).
const PERSONAL = /^(gmail|googlemail|outlook|hotmail|live|msn|yahoo|ymail|icloud|me|mac|aol|bigpond|optusnet|iinet|tpg|internode|westnet|dodo|protonmail|proton|zoho|gmx|mail|fastmail|hey)\./i;
// What a job title says about the business they work for (its industry, and what the company does),
// from the most specific words to the least: a Buyers Agent works at a Buyers Agency.
const ROLES: [RegExp, string, string][] = [
  [/buyers?'?\s*agen/i, 'Real Estate', 'Buyers Agency'], [/property\s*manag|leasing/i, 'Real Estate', 'Property Management'],
  [/commercial\s*(agent|sales|leasing)/i, 'Real Estate', 'Commercial Agency'],
  [/sales\s*(agent|associate|consultant|executive)|real\s*estate|licensee|auctioneer|principal\b.*(estate|realty)/i, 'Real Estate', 'Sales Agency'],
  [/building\s*(&|and)?\s*pest|pest\s*inspect|building\s*inspect/i, 'Property', 'Building & Pest'], [/valuer|valuation/i, 'Property', 'Valuation'],
  [/developer|development/i, 'Property', 'Development'], [/strata/i, 'Property', 'Strata Management'],
  [/conveyanc/i, 'Legal', 'Conveyancing'], [/solicitor|lawyer|legal/i, 'Legal', 'Law Firm'],
  [/mortgage|lending|broker/i, 'Finance', 'Mortgage Broking'], [/financial\s*(planner|advis)|wealth/i, 'Finance', 'Financial Planning'],
  [/accountant|accounting|tax\s*agent/i, 'Accounting', 'Accounting Firm'], [/bookkeep/i, 'Accounting', 'Bookkeeping'], [/insurance/i, 'Insurance', 'Insurance Broking'],
  [/builder|construction/i, 'Building & Trades', 'Builder'],
];
function guessFrom(email: string, title: string, text: string): Guess {
  const domain = email.split('@')[1] ?? '';
  const work = !!domain && !PERSONAL.test(domain);
  // "kalohaus.com" → "Kalohaus", "ray-white.com.au" → "Ray White".
  const company = work ? domain.split('.')[0].split(/[-_]/).map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ') : '';
  const position = /director|principal|owner|founder|partner\b|ceo|managing/i.test(title) ? 'Director / Principal' : '';
  const r = ROLES.find(([re]) => re.test(title)) ?? ROLES.find(([re]) => re.test(text));
  return { company, website: work ? domain : '', position, industry: r?.[1] ?? '', role: r?.[2] ?? '' };
}

// A birthday, only where the message says it is one ("DOB 12/03/1985",
// "birthday: 12 March 1985", "born 3rd of June 92"). Needs the year.
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
export function birthdayFrom(text: string): string {
  const cue = text.match(/(?:d\.?o\.?b\.?|date of birth|birth ?day|born(?: on)?)\s*(?:is|was|:|-|–)?\s*(.{4,40})/i);
  if (!cue) return '';
  const s = cue[1];
  let d = 0, m = 0, y = 0, hit: RegExpMatchArray | null;
  if ((hit = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/))) [y, m, d] = [+hit[1], +hit[2], +hit[3]];
  else if ((hit = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})\b/))) [d, m, y] = [+hit[1], +hit[2], +hit[3]];
  else if ((hit = s.match(/^(\d{1,2})(?:st|nd|rd|th)?(?: of)? ([a-z]{3,9})[ ,]+(\d{2}|\d{4})\b/i))) [d, m, y] = [+hit[1], MONTHS.indexOf(hit[2].slice(0, 3).toLowerCase()) + 1, +hit[3]];
  else if ((hit = s.match(/^([a-z]{3,9}) (\d{1,2})(?:st|nd|rd|th)?,? (\d{2}|\d{4})\b/i))) [m, d, y] = [MONTHS.indexOf(hit[1].slice(0, 3).toLowerCase()) + 1, +hit[2], +hit[3]];
  else return '';
  const now = new Date();
  if (y < 100) y += y > now.getFullYear() % 100 ? 1900 : 2000;
  const date = new Date(y, m - 1, d);
  if (!m || date.getMonth() !== m - 1 || date.getDate() !== d || date > now || y < 1900) return '';
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

// On a phone contact card the company sits just above the name in capitals
// ("BUY BUILD HOMES"). Shown in normal case: "Buy Build Homes".
function cardCompany(lines: string[], nameLine: number): string {
  const l = nameLine > 0 ? lines[nameLine - 1].replace(/[^A-Za-z0-9&' -]/g, '').trim() : '';
  if (!l || l !== l.toUpperCase() || !/[A-Z]{2}/.test(l) || l.split(/\s+/).length > 6) return '';
  return l.toLowerCase().replace(/\b([a-z])/g, (c) => c.toUpperCase()).replace(/\bPty Ltd\b/i, 'Pty Ltd');
}

// An agency or firm: capitalised words ending in a business word ("Harbour
// Property Co", "Ray White Bondi Real Estate"), or a known agency brand.
const BIZ_END = "Real Estate|Realty|Property(?: Co| Group)?|Properties|Estate Agents|Agents|Agency|Group|Partners|Finance|Financial|Legal|Lawyers|Law|Conveyancing|Accounting|Accountants|Advisory|Homes|Builders|Constructions?|Developments|Mortgages?|Brokers|Pty Ltd|Co";
const BRANDS = /\b(Ray ?White|LJ ?Hooker|McGrath|Belle Property|Harcourts|Century 21|Raine (?:&|and) Horne|First National|PRD|Place Estate Agents|Coronis|Remax|RE\/MAX)(?:[ -–]+[A-Z][a-zA-Z]+(?: [A-Z][a-zA-Z]+)?)?/;
function companyFrom(text: string): string {
  const brand = text.match(BRANDS);
  if (brand) return brand[0].trim();
  const m = text.match(new RegExp(`\\b((?:[A-Z][\\w&'’-]*[ \\t]+){1,4}(?:${BIZ_END}))\\b`));   // within one line
  return m ? m[1].replace(/^(Hi|Hey|From|At|With|The)\s+/, '').trim() : '';
}

// The note keeps only what the message says beyond the contact details: the
// name, mobile and email (and lines like "Mob: …") are left out, as are
// greetings, sign-offs, the sender's name at the top and short replies.
const FILLER = new Set(('hi hey hello dear thanks thank you cheers regards kind best warm mate sam name client clients buyer buyers purchaser vendor customer ' +
  'mobile mob phone ph tel cell number no email e m is are on at and or the my his her their our a an to for of please can could would you me him them it ' +
  'call ring give contact contacts details below here his hers new one lead from re fwd fw s photo poster notes sa message video mail favourites').split(' '));
function noteFrom(lines: string[], name: string[], mobile: string, email: string): string {
  const own = new Set(name.map((n) => n.toLowerCase()));
  const digits = mobile.replace(/\D/g, '');
  // The sender's name shown at the top of a phone screenshot: a short line of only capitalised words.
  const body = lines.filter((l, i) => !(i === 0 && /^([A-Z][a-zA-Z'’-]+\s?){1,3}$/.test(l)));
  // Sentences, also broken where a phone number or email sits (messages often run on without full stops).
  const sentences = body.join(' ')
    .replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+|(?:\+?61[\s-]?|0)4(?:[\s-]?[\dOo]){8}|\b(?:https?:\/\/)?(?:www\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|net|org|biz|info|io|co|au|nz|uk)(?:\.[a-z]{2})?(?:\/[^\s]*)?/gi, '\n')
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
