import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as nodemailer from 'nodemailer';
import { randomUUID } from 'crypto';
import { PrismaService } from '../prisma.service';

export type MailResult = {
  sent: boolean;
  simulated: boolean;
  // AUTH | SENDER_REFUSED | TIMEOUT | CONNECTION | CONFIG | UNKNOWN
  error?: string;
  message?: string;
};

const SENDER_NAME = 'Mokonzi Multi-Services';

// Tout l'envoi d'e-mails passe par ce fichier. Deux voies, choisies par les variables du serveur :
//  1. API Brevo par HTTPS (BREVO_API_KEY + MAIL_FROM) : fonctionne aussi sur un hébergement gratuit,
//     qui bloque les ports SMTP. Prioritaire quand BREVO_API_KEY est présent.
//  2. SMTP via nodemailer : SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, MAIL_FROM
//     (anciens noms acceptés : SMTP_PASSWORD, SMTP_FROM).
// Aucune valeur en dur.
// Un échec d'envoi ne lève JAMAIS d'exception : il est journalisé et renvoyé dans le résultat.
@Injectable()
export class MessagingService {
  private readonly logger = new Logger(MessagingService.name);
  private transporter: nodemailer.Transporter | null = null;
  private fromAddress = '';
  private missing: string[] = [];
  private brevoKey = '';

  constructor(private config: ConfigService, private prisma: PrismaService) {
    const brevoKey = this.config.get<string>('BREVO_API_KEY');
    if (brevoKey) {
      const from = this.config.get<string>('MAIL_FROM') || this.config.get<string>('SMTP_FROM');
      if (!from) {
        this.missing.push('MAIL_FROM');
        this.logger.error('BREVO_API_KEY présent mais MAIL_FROM manquant : aucun e-mail ne sera envoyé.');
        return;
      }
      const m = /<([^>]+)>/.exec(from);
      this.fromAddress = (m ? m[1] : from).trim();
      this.brevoKey = brevoKey.trim();
      return;
    }
    const host = this.config.get<string>('SMTP_HOST');
    const user = this.config.get<string>('SMTP_USER');
    const pass = this.config.get<string>('SMTP_PASS') || this.config.get<string>('SMTP_PASSWORD');
    const from = this.config.get<string>('MAIL_FROM') || this.config.get<string>('SMTP_FROM');
    if (!host) return; // envoi simulé (développement)
    if (!user) this.missing.push('SMTP_USER');
    if (!pass) this.missing.push('SMTP_PASS');
    if (!from) this.missing.push('MAIL_FROM');
    if (this.missing.length) {
      this.logger.error(`SMTP incomplet : variable(s) manquante(s) → ${this.missing.join(', ')}. Aucun e-mail ne sera envoyé.`);
      return;
    }
    const m = /<([^>]+)>/.exec(from as string);
    this.fromAddress = (m ? m[1] : (from as string)).trim();
    const port = Number(this.config.get('SMTP_PORT') || 587);
    this.transporter = nodemailer.createTransport({
      host,
      port,
      secure: port === 465, // 465 = SSL direct ; 587 = STARTTLS imposé ci-dessous
      requireTLS: port !== 465,
      auth: { user, pass },
      connectionTimeout: 8000,
      greetingTimeout: 8000,
      socketTimeout: 15000,
      dnsTimeout: 5000,
    });
  }

  // a***@domaine.com : l'adresse complète n'est jamais écrite dans les logs
  private mask(address: string) {
    return String(address).split(/[,;\s]+/).filter(Boolean).map((a) => {
      const [l, d] = a.split('@');
      return d ? `${l.slice(0, 1)}***@${d}` : '***';
    }).join(', ');
  }

  private classify(err: any): { error: string; message: string } {
    const code = String(err?.code || '');
    const rc = Number(err?.responseCode || 0);
    if (code === 'EAUTH' || rc === 535 || rc === 534) {
      return { error: 'AUTH', message: "Authentification refusée par le serveur d'e-mail : vérifiez SMTP_USER et SMTP_PASS (clé SMTP)." };
    }
    if (['ETIMEDOUT', 'ESOCKETTIMEDOUT'].includes(code) || /timeout|timed out/i.test(String(err?.message || ''))) {
      return { error: 'TIMEOUT', message: "Délai dépassé : le serveur d'e-mail ne répond pas (sur l'offre gratuite de Render, les ports SMTP sont bloqués)." };
    }
    if (['ECONNECTION', 'ECONNREFUSED', 'ENOTFOUND', 'ECONNRESET', 'EDNS', 'ESOCKET'].includes(code)) {
      return { error: 'CONNECTION', message: "Connexion impossible au serveur d'e-mail : vérifiez SMTP_HOST et SMTP_PORT (ou blocage du port par l'hébergeur)." };
    }
    if (code === 'EENVELOPE' || [550, 551, 553, 554].includes(rc)) {
      return { error: 'SENDER_REFUSED', message: "Expéditeur ou destinataire refusé : vérifiez que l'adresse MAIL_FROM est un expéditeur validé chez Brevo." };
    }
    return { error: 'UNKNOWN', message: "Échec d'envoi de l'e-mail (voir les logs du serveur)." };
  }

  // Journal des envois (qui / quand / statut / raison) : alimente la page « Envois » du Master. N'interrompt jamais un envoi.
  private async journal(mail: { to: string; subject: string }, r: MailResult) {
    try {
      const status = r.sent ? 'SENT' : r.simulated ? 'SIMULATED' : 'FAILED';
      await this.prisma.$executeRawUnsafe('INSERT INTO mail_log (id, recipient, subject, status, error, message) VALUES ($1,$2,$3,$4,$5,$6)', randomUUID(), this.mask(mail.to), String(mail.subject || '').slice(0, 200), status, r.error ?? null, r.message ?? null);
    } catch {
      /* journal indisponible : sans conséquence sur l'envoi */
    }
  }

  private async deliver(mail: { to: string; subject: string; text: string; attachments?: any[] }): Promise<MailResult> {
    const r = await this.deliverRaw(mail);
    await this.journal(mail, r);
    return r;
  }

  // Envoi par l'API HTTPS de Brevo (https://api.brevo.com/v3/smtp/email). La clé n'est jamais journalisée.
  private async deliverBrevo(mail: { to: string; subject: string; text: string; attachments?: any[] }): Promise<MailResult> {
    const to = String(mail.to).split(/[,;\s]+/).filter(Boolean).map((email) => ({ email }));
    const body: any = { sender: { name: SENDER_NAME, email: this.fromAddress }, to, subject: mail.subject, textContent: mail.text };
    if (mail.attachments?.length) {
      body.attachment = mail.attachments.map((a: any) => ({ name: a.filename, content: Buffer.from(a.content).toString('base64') }));
    }
    try {
      const res = await fetch('https://api.brevo.com/v3/smtp/email', {
        method: 'POST',
        headers: { 'api-key': this.brevoKey, 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(15000),
      });
      if (res.ok) return { sent: true, simulated: false };
      const c = res.status === 401 || res.status === 403
        ? { error: 'AUTH', message: "Clé Brevo refusée : vérifiez BREVO_API_KEY." }
        : res.status === 400
          ? { error: 'SENDER_REFUSED', message: "Envoi refusé par Brevo : vérifiez que l'adresse MAIL_FROM est un expéditeur validé." }
          : { error: 'UNKNOWN', message: "Échec d'envoi de l'e-mail (voir les logs du serveur)." };
      this.logger.error(`Envoi Brevo échoué vers ${this.mask(mail.to)} : ${c.error} (HTTP ${res.status})`);
      return { sent: false, simulated: false, ...c };
    } catch (err: any) {
      const timeout = /timeout|abort/i.test(String(err?.name || err?.message || ''));
      const c = timeout
        ? { error: 'TIMEOUT', message: "Délai dépassé : Brevo ne répond pas." }
        : { error: 'CONNECTION', message: 'Connexion impossible à Brevo.' };
      this.logger.error(`Envoi Brevo échoué vers ${this.mask(mail.to)} : ${c.error}`);
      return { sent: false, simulated: false, ...c };
    }
  }

  private async deliverRaw(mail: { to: string; subject: string; text: string; attachments?: any[] }): Promise<MailResult> {
    if (this.brevoKey) return this.deliverBrevo(mail);
    if (!this.transporter) {
      if (this.missing.length) {
        return { sent: false, simulated: true, error: 'CONFIG', message: `Configuration e-mail incomplète : ${this.missing.join(', ')} manquant(e).` };
      }
      this.logger.warn(`SMTP non configuré — e-mail simulé vers ${this.mask(mail.to)} : "${mail.subject}"`);
      return { sent: false, simulated: true, error: 'CONFIG', message: 'E-mail non configuré sur le serveur (SMTP).' };
    }
    try {
      await this.transporter.sendMail({
        from: { name: SENDER_NAME, address: this.fromAddress },
        to: mail.to,
        subject: mail.subject,
        text: mail.text,
        attachments: mail.attachments,
      });
      return { sent: true, simulated: false };
    } catch (err: any) {
      const c = this.classify(err);
      this.logger.error(`Envoi e-mail échoué vers ${this.mask(mail.to)} : ${c.error} (${err?.code || ''} ${err?.responseCode || ''})`);
      return { sent: false, simulated: false, error: c.error, message: c.message };
    }
  }

  async sendEmailWithAttachment(params: {
    to: string;
    subject: string;
    text: string;
    filename: string;
    buffer: Buffer;
    contentType: string;
  }): Promise<MailResult> {
    return this.deliver({
      to: params.to,
      subject: params.subject,
      text: params.text,
      attachments: [{ filename: params.filename, content: params.buffer, contentType: params.contentType }],
    });
  }

  /** L'envoi d'e-mails est-il configuré (API Brevo ou SMTP complet) ? */
  get configured(): boolean {
    return !!this.brevoKey || !!this.transporter;
  }

  /** E-mail texte simple (ex. code de récupération du mot de passe). Journalisé comme les autres envois. */
  sendText(to: string, subject: string, text: string): Promise<MailResult> {
    return this.deliver({ to, subject, text });
  }

  // Route de test (administrateur)
  async sendTest(to: string): Promise<MailResult> {
    const r = await this.deliver({
      to,
      subject: 'Test e-mail — SYL LOGISTIQUE',
      text: "Ceci est un e-mail de test envoyé par SYL LOGISTIQUE. Si vous le lisez, l'envoi d'e-mails fonctionne.",
    });
    return r.sent ? { ...r, message: 'E-mail de test envoyé. Vérifiez la boîte de réception (et les spams).' } : r;
  }

  // WhatsApp : pas d'envoi automatique sans compte WhatsApp Business API (payant/à valider par Meta).
  // On génère un lien wa.me pré-rempli — le client l'ouvre et envoie en un tap,
  // en joignant lui-même le PDF téléchargé au préalable.
  buildWhatsAppLink(phone: string, message: string) {
    const cleanPhone = phone.replace(/[^\d]/g, '');
    return `https://wa.me/${cleanPhone}?text=${encodeURIComponent(message)}`;
  }
}
