import { readUpload } from '../uploads/file-links';
import { currentOrganizationId } from './tenant-scope';
import PDFDocument = require('pdfkit');
import { docTheme, pdfClean, DocOrg, displayName } from './doc-model';
import { readFile } from 'fs/promises';
import { join, basename } from 'path';

export const NAVY = '#14612D';
export const GOLD = '#CDEBD3';
export const fmtN = (v: number) => Math.round(Number(v) || 0).toLocaleString('fr-FR');

export interface Issuer { name: string; phone: string; service: string }

// Document A4 avec bandeau d'en-tête (organisation + titre) : socle commun des documents imprimables
// Logo de l'entreprise cliente (fichier envoyé, image intégrée ou adresse web). Indisponible = document sans logo, jamais d'erreur.
// L'entreprise est celle de l'utilisateur connecté (jamais la première entreprise de la plateforme).
export async function orgLogo(prisma: { organization: { findFirst: (a: any) => Promise<{ logoUrl?: string | null } | null> } }): Promise<Buffer | null> {
  try {
    const orgId = currentOrganizationId();
    const org = await prisma.organization.findFirst({ where: orgId ? { id: orgId } : undefined, orderBy: { createdAt: 'asc' }, select: { logoUrl: true } });
    const url = org?.logoUrl;
    if (!url) return null;
    if (url.startsWith('data:image/')) return Buffer.from(url.split(',')[1] || '', 'base64');
    if (url.includes('/uploads/')) return await readUpload(prisma, url);
    if (/^https?:\/\//i.test(url)) {
      const r = await fetch(url, { signal: AbortSignal.timeout(5000) });
      return r.ok ? Buffer.from(await r.arrayBuffer()) : null;
    }
  } catch { /* logo indisponible */ }
  return null;
}

// Modèle documentaire commun (A4) : bandeau aux couleurs de l'entreprise (logo, nom, coordonnées), filet vert,
// pied de page numéroté « Page x / y ». Aucune signature « by SYL » sur les documents administratifs.
export function startDoc(orgName: string, title: string, logo?: Buffer | null, org?: DocOrg | null) {
  const th = docTheme(org ?? { name: orgName });
  const name = th.name || displayName(orgName) || '';
  const doc = new PDFDocument({ size: 'A4', margin: 50, bufferPages: true });
  // Mêmes remplacements de signes non dessinables que le modèle commun (flèches, espaces fines).
  for (const m of ['text', 'heightOfString', 'widthOfString'] as const) { const f = (doc as any)[m].bind(doc); (doc as any)[m] = (t: any, ...a: any[]) => f(pdfClean(t), ...a); }
  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });
  doc.rect(0, 0, doc.page.width, 74).fill(th.color);
  doc.rect(0, 74, doc.page.width, 4).fill(th.accent);
  let textX = 50;
  if (logo) {
    try {
      doc.roundedRect(50, 11, 66, 52, 5).fill('#FFFFFF');
      doc.image(logo, 54, 14, { fit: [58, 46], align: 'center', valign: 'center' });
      textX = 128;
    } catch { /* format non pris en charge (ex. SVG) : en-tête sans logo */ }
  }
  const w = doc.page.width - 50 - textX;
  doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(17).text(name, textX, 14, { width: w, lineBreak: false });
  doc.font('Helvetica').fillColor('#E8F2EB').fontSize(11.5).text(title, textX, 36, { width: w, lineBreak: false });
  if (th.contact.length) doc.fontSize(8).text(th.contact.join('  ·  '), textX, 55, { width: w, lineBreak: false });
  doc.fillColor('#000000').fontSize(10);
  doc.y = 92;
  // Pied de page numéroté sur toutes les pages, posé juste avant la fermeture du document.
  const end = doc.end.bind(doc);
  (doc as any).end = () => {
    const range = doc.bufferedPageRange();
    for (let i = range.start; i < range.start + range.count; i++) {
      doc.switchToPage(i); doc.page.margins.bottom = 0;
      doc.moveTo(50, 800).lineTo(545, 800).lineWidth(0.5).strokeColor('#BBBBBB').stroke();
      doc.font('Helvetica').fontSize(8).fillColor('#666666');
      doc.text(`${name} — édité le ${new Date().toLocaleDateString('fr-FR')}`, 50, 806, { width: 380, lineBreak: false });
      doc.text(`Page ${i - range.start + 1} / ${range.count}`, 445, 806, { width: 100, align: 'right', lineBreak: false });
    }
    return end();
  };
  return { doc, done };
}

export function keyValues(doc: PDFKit.PDFDocument, rows: Array<[string, string]>) {
  for (const [k, v] of rows) {
    doc.fillColor(NAVY).text(k + ' : ', { continued: true }).fillColor('#000000').text(v || '—');
  }
}

// Bloc signatures : « Établi par » (automatique) + « Reçu / approuvé par » (à signer)
export function signatures(doc: PDFKit.PDFDocument, issuer: Issuer, rightLabel: string) {
  const y = Math.min(doc.y + 30, 680);
  doc.fillColor(NAVY).text('Établi par', 50, y, { underline: true });
  doc.fillColor('#000000').text(issuer.name, 50, y + 14);
  if (issuer.service) doc.text(issuer.service);
  if (issuer.phone) doc.text('Tél. : ' + issuer.phone);
  doc.fillColor(NAVY).text(rightLabel, 330, y, { underline: true });
}

// Identité complète de l'entreprise de l'utilisateur connecté (nom, adresse, téléphone, e-mail, couleur) + logo. Jamais d'autre entreprise.
export async function orgIdentity(prisma: any): Promise<{ org: { name?: string | null; address?: string | null; phone?: string | null; email?: string | null; brandColor?: string | null } | null; logo: Buffer | null }> {
  let org: any = null;
  try { const orgId = currentOrganizationId(); org = await prisma.organization.findFirst({ where: orgId ? { id: orgId } : undefined, orderBy: { createdAt: 'asc' } }); } catch { /* identité indisponible */ }
  return { org, logo: await orgLogo(prisma) };
}
