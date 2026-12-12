// Modèle documentaire commun SYL : mêmes règles de présentation pour tous les rapports (A4) et reçus (ticket 80/58 mm).
// Les données viennent toujours de l'entreprise et de l'opération enregistrées : jamais de logo ni de coordonnées par défaut.
import PDFDocument = require('pdfkit');
import * as QRCode from 'qrcode';

// Palette commune (celle de Pain Doré). Une entreprise peut garder sa propre couleur de marque.
export const SYL_GREEN = '#14612D';
export const SYL_GREEN_LIGHT = '#4FAE62';
export const SYL_PALE = '#E8F2EB';
export const fmtMoney = (v: number | string) => Math.round(Number(v) || 0).toLocaleString('fr-FR').replace(/ | /g, ' ');

// Polices PDF standard : certains signes (flèches, espaces fines des milliers) ne s'y dessinent pas. On les remplace par des équivalents lisibles.
export const pdfClean = (v: any): any => typeof v === 'string' ? v.replace(/[\u202f\u00a0\u2009]/g, ' ').replace(/→/g, '->').replace(/←/g, '<-') : v;
function cleanDoc(doc: any) {
  for (const m of ['text', 'heightOfString', 'widthOfString']) { const f = doc[m].bind(doc); doc[m] = (t: any, ...a: any[]) => f(pdfClean(t), ...a); }
  return doc;
}

// Nom officiel de la plateforme (avec le tiret). Les anciennes écritures enregistrées s'affichent sous ce nom.
export const PLATFORM_NAME = 'SYL-LOGISTIQUE';
export const displayName = (n: string | null | undefined): string => {
  const t = (n || '').trim();
  return /^syl\s*-?\s*logistique$/i.test(t) ? PLATFORM_NAME : t;
};

export interface DocOrg { name?: string | null; address?: string | null; phone?: string | null; email?: string | null; brandColor?: string | null }
export interface DocTheme { name: string; color: string; accent: string; contact: string[] }

// Identité de l'entreprise : couleur de marque si elle est valide, sinon palette commune. Contacts vides = rien d'affiché.
export function docTheme(org: DocOrg | null | undefined): DocTheme {
  const color = /^#[0-9a-f]{6}$/i.test(org?.brandColor || '') ? (org!.brandColor as string) : SYL_GREEN;
  const contact = [org?.address, [org?.phone, org?.email].filter(Boolean).join(' · ')].filter((x): x is string => !!x && !!x.trim());
  return { name: displayName(org?.name), color, accent: SYL_GREEN_LIGHT, contact };
}

export interface DocLine { label: string; qty: number; unitPrice: number; amount?: number }

// Fiabilité : le total imprimé est recalculé depuis les lignes ; s'il diffère du total enregistré, le document est refusé.
export function verifiedTotal(lines: DocLine[], recordedTotal: number): number {
  const sum = lines.reduce((t, l) => t + Math.round(Number(l.qty) * Number(l.unitPrice)), 0);
  if (Math.abs(sum - Math.round(Number(recordedTotal))) > 1) {
    throw new Error(`Document refusé : le total enregistré (${fmtMoney(recordedTotal)}) ne correspond pas aux lignes (${fmtMoney(sum)}).`);
  }
  return sum;
}

export interface TicketInput {
  org: DocOrg | null | undefined;
  logo?: Buffer | null;
  title: string;                 // ex. « REÇU DE PAIEMENT »
  number: string;                // ex. SYL-LOG-000245
  dateText: string;
  rows?: Array<[string, string]>; // lignes d'information (servi par, client…)
  lines: DocLine[];
  total: number;
  paidText?: string;             // ex. « PAYÉ » ou « Reste à payer : 1 000 GNF »
  paid?: boolean;
  payMode?: string;
  currency?: string;
  thanks?: string;
  qrText?: string;               // contenu du QR de vérification (numéro, date, total) ; absent = pas de QR
}

// Ticket continu 80 mm ou 58 mm : la hauteur s'ajuste au contenu (une première passe mesure, la seconde imprime).
export async function ticketPdf(width: 80 | 58, t: TicketInput): Promise<Buffer> {
  const th = docTheme(t.org);
  const W = width === 80 ? 226.77 : 164.4, M = width === 80 ? 10 : 6, inner = W - 2 * M;
  const cur = t.currency || 'GNF';
  const total = verifiedTotal(t.lines, t.total);
  const qr = t.qrText ? await QRCode.toBuffer(t.qrText, { margin: 1, width: 240, errorCorrectionLevel: 'M' }) : null;
  const render = (height: number) => new Promise<{ buf: Buffer; endY: number }>((resolve, reject) => {
    const doc = cleanDoc(new PDFDocument({ size: [W, height], margin: M }));
    const chunks: Buffer[] = []; doc.on('data', (c: Buffer) => chunks.push(c)); doc.on('error', reject);
    doc.on('end', () => resolve({ buf: Buffer.concat(chunks), endY }));
    let endY = 0;
    const fs = width === 80 ? 8.5 : 7.5;
    const center = (s: string, size: number, color = '#000') => doc.fontSize(size).fillColor(color).text(s, M, doc.y, { width: inner, align: 'center' });
    const pair = (l: string, r: string, size: number, bold = false, color = '#000') => {
      doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(size).fillColor(color);
      const y = doc.y, rw = doc.widthOfString(r), lw = inner - rw - 4;
      doc.text(r, M + inner - rw, y, { lineBreak: false });
      doc.text(l, M, y, { width: lw });
      doc.font('Helvetica');
    };
    const rule = () => { doc.moveDown(0.3); doc.moveTo(M, doc.y).lineTo(W - M, doc.y).dash(1, { space: 2 }).strokeColor('#777').stroke().undash(); doc.moveDown(0.3); };
    doc.y = M;
    if (t.logo) { try { const h = width === 80 ? 36 : 28; doc.image(t.logo, (W - inner) / 2, doc.y, { fit: [inner, h], align: 'center' }); doc.y += h + 4; } catch { /* format non pris en charge : ticket sans logo */ } }
    if (th.name) { doc.font('Helvetica-Bold'); center(th.name, fs + 3, th.color); doc.font('Helvetica'); }
    th.contact.forEach((l) => center(l, fs - 1, '#444'));
    rule(); doc.font('Helvetica-Bold'); center(t.title, fs + 1); doc.font('Helvetica');
    center(`N° ${t.number}`, fs); center(t.dateText, fs, '#444');
    (t.rows || []).forEach(([k, v]) => { if (v) doc.fontSize(fs).fillColor('#000').text(`${k} : ${v}`, M, doc.y, { width: inner }); });
    rule();
    for (const l of t.lines) {
      doc.fontSize(fs).fillColor('#000').text(l.label, M, doc.y, { width: inner });
      const amount = Math.round(Number(l.qty) * Number(l.unitPrice));
      pair(`${l.qty} x ${fmtMoney(l.unitPrice)}`, fmtMoney(amount), fs, false, '#333');
      doc.moveDown(0.2);
    }
    rule(); doc.font('Helvetica-Bold'); center(cur === 'GNF' ? `TOTAL : ${fmtMoney(total)} francs guinéens` : `TOTAL : ${fmtMoney(total)} ${cur}`, fs + 2); doc.font('Helvetica');
    if (cur === 'GNF') center(montantEnLettres(total), fs - 0.5, '#333');
    if (t.payMode) doc.fontSize(fs).fillColor('#000').text(`Paiement : ${t.payMode}`, M, doc.y + 2, { width: inner });
    if (t.paidText) { doc.moveDown(0.4); doc.font('Helvetica-Bold'); center(t.paidText, fs + 2, t.paid ? SYL_GREEN : '#B86E00'); doc.font('Helvetica'); }
    if (qr) { const q = width === 80 ? 80 : 64; doc.moveDown(0.5); doc.image(qr, (W - q) / 2, doc.y, { width: q }); doc.y += q + 2; }
    doc.moveDown(0.4); center(t.thanks || 'Merci de votre confiance.', fs, th.color);
    endY = doc.y + M; doc.end();
  });
  const first = await render(4000);
  return (await render(Math.ceil(first.endY) + 4)).buf;
}

export interface ReportCol { h: string; w: number; right?: boolean }
export interface ReportTable { title: string; cols: ReportCol[]; rows: string[][]; totals?: string[]; empty?: string }
export interface ReportLines { title: string; lines: Array<string | { t: string; b?: boolean }>; empty?: string }
export interface ReportSignature { label: string; lines: string[]; signLine?: boolean }
export interface ReportInput { org: DocOrg | null | undefined; logo?: Buffer | null; title: string; meta: string[]; tables: Array<ReportTable | ReportLines>; signature?: ReportSignature }

// Rapport A4 commun : bandeau d'entreprise (logo, nom, coordonnées), titre, tableaux adaptés au métier, pied de page numéroté.
// Largeur utile : 515 pt (A4, marges 40). La somme des largeurs de colonnes d'un tableau ne doit pas la dépasser.
export function reportPdf(r: ReportInput): Promise<Buffer> {
  const th = docTheme(r.org);
  return new Promise((resolve, reject) => {
    const doc = cleanDoc(new PDFDocument({ size: 'A4', margin: 40, bufferPages: true }));
    const chunks: Buffer[] = []; doc.on('data', (c: Buffer) => chunks.push(c)); doc.on('error', reject);
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    const L = 40, R = 555, LIM = 770;
    doc.rect(0, 0, doc.page.width, 78).fill(th.color); doc.rect(0, 78, doc.page.width, 4).fill(th.accent);
    let tx = L;
    if (r.logo) { try { doc.roundedRect(L, 11, 66, 56, 6).fill('#FFFFFF'); doc.image(r.logo, L + 4, 15, { fit: [58, 48], align: 'center', valign: 'center' }); tx = L + 80; } catch { /* format non pris en charge : bandeau sans logo */ } }
    doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(17).text(th.name, tx, 16, { width: R - tx, lineBreak: false });
    doc.font('Helvetica').fontSize(8.5).fillColor('#E8F2EB');
    th.contact.forEach((l, i) => doc.text(l, tx, 40 + i * 12, { width: R - tx, lineBreak: false }));
    doc.fillColor(th.color).font('Helvetica-Bold').fontSize(15).text(r.title, L, 96);
    doc.font('Helvetica').fontSize(9).fillColor('#444');
    r.meta.filter(Boolean).forEach((m) => doc.text(m, L, doc.y + 2, { width: R - L }));
    doc.y += 6;
    const heading = (t: string) => {
      if (doc.y > LIM - 70) doc.addPage();
      doc.y += 8; const y = doc.y; doc.rect(L, y, 4, 14).fill(th.accent);
      doc.font('Helvetica-Bold').fontSize(11.5).fillColor(th.color).text(t, L + 10, y + 1); doc.y = y + 22;
    };
    const head = (cols: ReportCol[]) => {
      const y = doc.y; doc.rect(L, y, R - L, 18).fill(SYL_PALE);
      let x = L; doc.font('Helvetica-Bold').fontSize(8.5).fillColor(th.color);
      cols.forEach((c) => { doc.text(c.h, x + 3, y + 5, { width: c.w - 6, align: c.right ? 'right' : 'left', lineBreak: false }); x += c.w; });
      doc.y = y + 20;
    };
    for (const t of r.tables) {
      if ('lines' in t) {
        heading(t.title);
        if (!t.lines.length) { doc.font('Helvetica').fontSize(9).fillColor('#777').text(t.empty || 'Aucune donnée.', L + 3, doc.y); doc.y += 4; continue; }
        for (const ln of t.lines) {
          const o = typeof ln === 'string' ? { t: ln, b: false } : ln;
          const ind = /^\s{2,}/.test(o.t) ? 18 : /^•/.test(o.t) ? 6 : 0;
          doc.font(o.b ? 'Helvetica-Bold' : 'Helvetica').fontSize(9.2).fillColor(o.b ? th.color : '#17231B');
          const h = doc.heightOfString(o.t.trim(), { width: R - L - 6 - ind }) + 3;
          if (doc.y + h > LIM) doc.addPage();
          doc.text(o.t.trim(), L + 3 + ind, doc.y, { width: R - L - 6 - ind }); doc.y += 2;
        }
        doc.y += 4; continue;
      }
      heading(t.title); head(t.cols);
      if (!t.rows.length) { doc.font('Helvetica').fontSize(9).fillColor('#777').text(t.empty || 'Aucune donnée sur la période.', L + 3, doc.y + 2); doc.y += 10; continue; }
      const line = (vals: string[], bold: boolean, fill?: string) => {
        doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(8.8);
        const h = Math.max(12, ...vals.map((v, i) => doc.heightOfString(v, { width: t.cols[i].w - 6 }))) + 5;
        if (doc.y + h > LIM) { doc.addPage(); head(t.cols); doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(8.8); }
        const y = doc.y; if (fill) doc.rect(L, y, R - L, h).fill(fill);
        let x = L; doc.fillColor('#17231B');
        vals.forEach((v, i) => { doc.text(v, x + 3, y + 3, { width: t.cols[i].w - 6, align: t.cols[i].right ? 'right' : 'left' }); x += t.cols[i].w; });
        doc.moveTo(L, y + h).lineTo(R, y + h).lineWidth(0.4).strokeColor('#DCE8DE').stroke(); doc.y = y + h;
      };
      t.rows.forEach((row) => line(row, false));
      if (t.totals) line(t.totals, true, '#CDEBD3');
      doc.y += 4;
    }
    if (r.signature) {
      if (doc.y > LIM - 90) doc.addPage();
      doc.y += 16; doc.font('Helvetica-Bold').fontSize(10).fillColor(th.color).text(r.signature.label, L, doc.y, { underline: true });
      doc.font('Helvetica').fillColor('#17231B').fontSize(9.5);
      r.signature.lines.filter(Boolean).forEach((l) => doc.text(l, L, doc.y + 2));
      if (r.signature.signLine) doc.text('Signature : ______________________', L, doc.y + 14);
    }
    const n = doc.bufferedPageRange().count;
    for (let i = 0; i < n; i++) {
      doc.switchToPage(i); doc.page.margins.bottom = 0;
      doc.moveTo(L, 800).lineTo(R, 800).lineWidth(0.5).strokeColor('#BBB').stroke();
      doc.font('Helvetica').fontSize(8).fillColor('#666');
      doc.text(`${th.name} — édité le ${new Date().toLocaleDateString('fr-FR')}`, L, 806, { width: 380, lineBreak: false });
      doc.text(`Page ${i + 1} / ${n}`, R - 100, 806, { width: 100, align: 'right', lineBreak: false });
    }
    doc.end();
  });
}

// Montant final écrit en toutes lettres (règle du 10/12/2026 : chiffres + « francs guinéens », puis le montant en lettres).
const UNITS = ['zéro', 'un', 'deux', 'trois', 'quatre', 'cinq', 'six', 'sept', 'huit', 'neuf', 'dix', 'onze', 'douze', 'treize', 'quatorze', 'quinze', 'seize'];
const TENS = ['', 'dix', 'vingt', 'trente', 'quarante', 'cinquante', 'soixante'];
function below100(n: number): string {
  if (n <= 16) return UNITS[n];
  if (n < 20) return 'dix-' + UNITS[n - 10];
  if (n < 70) { const t = Math.floor(n / 10), u = n % 10; return TENS[t] + (u === 0 ? '' : u === 1 ? ' et un' : '-' + UNITS[u]); }
  if (n < 80) return n === 71 ? 'soixante et onze' : 'soixante-' + below100(n - 60);
  if (n === 80) return 'quatre-vingts';
  return 'quatre-vingt-' + below100(n - 80);
}
function below1000(n: number, final: boolean): string {
  const h = Math.floor(n / 100), r = n % 100;
  let s = h === 0 ? '' : h === 1 ? 'cent' : UNITS[h] + (r === 0 && final ? ' cents' : ' cent');
  if (r) s += (s ? ' ' : '') + (r === 80 && !final ? 'quatre-vingt' : below100(r));
  return s;
}
export function nombreEnLettres(value: number): string {
  let n = Math.round(Math.abs(Number(value) || 0));
  if (n === 0) return 'zéro';
  const parts: string[] = [];
  const scales: Array<[number, string, string]> = [[1e9, 'milliard', 'milliards'], [1e6, 'million', 'millions']];
  for (const [size, one, many] of scales) {
    const q = Math.floor(n / size);
    if (q) { parts.push(below1000(q, true) + ' ' + (q > 1 ? many : one)); n %= size; }
  }
  const k = Math.floor(n / 1000);
  if (k) { parts.push(k === 1 ? 'mille' : below1000(k, false) + ' mille'); n %= 1000; }
  if (n) parts.push(below1000(n, true));
  return parts.join(' ');
}
// Ex. : 125000 -> « 125 000 francs guinéens (cent vingt-cinq mille francs guinéens) »
export const montantComplet = (v: number) => `${fmtMoney(v)} francs guinéens`;
export const montantEnLettres = (v: number) => { const s = nombreEnLettres(v); return s.charAt(0).toUpperCase() + s.slice(1) + ' francs guinéens'; };
