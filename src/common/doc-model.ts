// Modèle documentaire commun SYL : mêmes règles de présentation pour tous les rapports (A4) et reçus (ticket 80/58 mm).
// Les données viennent toujours de l'entreprise et de l'opération enregistrées : jamais de logo ni de coordonnées par défaut.
import PDFDocument = require('pdfkit');
import * as QRCode from 'qrcode';

// Palette commune (celle de Pain Doré). Une entreprise peut garder sa propre couleur de marque.
export const SYL_GREEN = '#14612D';
export const SYL_GREEN_LIGHT = '#4FAE62';
export const SYL_PALE = '#E8F2EB';
export const fmtMoney = (v: number | string) => Math.round(Number(v) || 0).toLocaleString('fr-FR').replace(/ | /g, ' ');

export interface DocOrg { name?: string | null; address?: string | null; phone?: string | null; email?: string | null; brandColor?: string | null }
export interface DocTheme { name: string; color: string; accent: string; contact: string[] }

// Identité de l'entreprise : couleur de marque si elle est valide, sinon palette commune. Contacts vides = rien d'affiché.
export function docTheme(org: DocOrg | null | undefined): DocTheme {
  const color = /^#[0-9a-f]{6}$/i.test(org?.brandColor || '') ? (org!.brandColor as string) : SYL_GREEN;
  const contact = [org?.address, [org?.phone, org?.email].filter(Boolean).join(' · ')].filter((x): x is string => !!x && !!x.trim());
  return { name: (org?.name || '').trim(), color, accent: SYL_GREEN_LIGHT, contact };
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
    const doc = new PDFDocument({ size: [W, height], margin: M });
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
    rule(); pair('TOTAL', `${fmtMoney(total)} ${cur}`, fs + 2, true);
    if (t.payMode) doc.fontSize(fs).fillColor('#000').text(`Paiement : ${t.payMode}`, M, doc.y + 2, { width: inner });
    if (t.paidText) { doc.moveDown(0.4); doc.font('Helvetica-Bold'); center(t.paidText, fs + 2, t.paid ? SYL_GREEN : '#B86E00'); doc.font('Helvetica'); }
    if (qr) { const q = width === 80 ? 80 : 64; doc.moveDown(0.5); doc.image(qr, (W - q) / 2, doc.y, { width: q }); doc.y += q + 2; }
    doc.moveDown(0.4); center(t.thanks || 'Merci de votre confiance.', fs, th.color);
    endY = doc.y + M; doc.end();
  });
  const first = await render(4000);
  return (await render(Math.ceil(first.endY) + 4)).buf;
}
