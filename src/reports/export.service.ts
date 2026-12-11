import { Injectable } from '@nestjs/common';
import * as ExcelJS from 'exceljs';
import { ReportsService } from './reports.service';
import { PrismaService } from '../prisma.service';
import { reportPdf, ReportLines, displayName } from '../common/doc-model';
import { orgIdentity } from '../common/pdf-doc';

// Export PDF/Excel des rapports périodiques (§23 du cahier des charges).
// Les tableaux/graphiques restent simples : l'objectif est un document
// professionnel exploitable, pas un moteur de mise en page avancé.
@Injectable()
export class ExportService {
  constructor(private reportsService: ReportsService, private prisma: PrismaService) {}

  async periodReportExcel(siteId: string, from: string, to: string, orgName = 'SYL-LOGISTIQUE'): Promise<Buffer> {
    const report = await this.reportsService.periodReport(siteId, from, to);

    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'SYL-LOGISTIQUE';
    workbook.created = new Date();

    const sheet = workbook.addWorksheet('Rapport');
    sheet.addRow([displayName(orgName)]);
    sheet.addRow([`Période : ${from} → ${to}`]);
    sheet.addRow([`Généré le : ${new Date().toLocaleString('fr-FR')}`]);
    sheet.addRow([]);

    sheet.addRow(['MISSIONS']);
    sheet.addRow(['Nombre de missions', report.trips.count]);
    sheet.addRow(['Kilomètres parcourus', report.trips.totalKm]);
    sheet.addRow([]);

    sheet.addRow(['CARBURANT']);
    sheet.addRow(['Litres consommés', report.fuel.totalLiters]);
    sheet.addRow(['Coût carburant (GNF)', report.fuel.totalCost]);
    sheet.addRow([]);

    sheet.addRow(['MAINTENANCE']);
    sheet.addRow(['Nombre d\'entretiens', report.maintenance.count]);
    sheet.addRow(['Coût maintenance (GNF)', report.maintenance.totalCost]);
    sheet.addRow(['Véhicule', 'Type', 'Date', 'Coût (GNF)']);
    for (const item of report.maintenance.items) {
      sheet.addRow([item.vehicle, item.type, item.date, item.cost ?? 0]);
    }
    sheet.addRow([]);

    sheet.addRow(['STOCK']);
    sheet.addRow(['Entrées', report.stock.entries]);
    sheet.addRow(['Sorties', report.stock.exits]);

    sheet.getColumn(1).width = 28;
    sheet.getColumn(2).width = 18;

    const buffer = await workbook.xlsx.writeBuffer();
    return Buffer.from(buffer);
  }

  async periodReportPdf(siteId: string, from: string, to: string, orgName = 'SYL-LOGISTIQUE'): Promise<Buffer> {
    const report = await this.reportsService.periodReport(siteId, from, to);
    const { org, logo } = await orgIdentity(this.prisma);
    const maint: ReportLines['lines'] = [
      `Nombre d'entretiens : ${report.maintenance.count}`, `Coût total (GNF) : ${report.maintenance.totalCost}`,
      ...report.maintenance.items.map((item) => `• ${item.vehicle} — ${item.type} — ${new Date(item.date).toLocaleDateString('fr-FR')} — ${item.cost ?? 0} GNF`),
    ];
    return reportPdf({
      org: org ?? { name: orgName }, logo, title: 'RAPPORT LOGISTIQUE', meta: [`Période : ${from} → ${to}`],
      tables: [
        { title: 'Missions', lines: [`Nombre de missions : ${report.trips.count}`, `Kilomètres parcourus : ${report.trips.totalKm}`] },
        { title: 'Carburant', lines: [`Litres consommés : ${report.fuel.totalLiters}`, `Coût carburant (GNF) : ${report.fuel.totalCost}`] },
        { title: 'Maintenance', lines: maint },
        { title: 'Stock', lines: [`Entrées : ${report.stock.entries}`, `Sorties : ${report.stock.exits}`] },
      ],
    });
  }

  // PDF du rapport journalier (en-tête, indicateurs, détails, émetteur/signataire)
  async dailyReportPdf(
    report: Awaited<ReturnType<ReportsService['dailyReport']>>,
    issuer: { name: string; phone: string; service: string },
  ): Promise<Buffer> {
    const { org, logo } = await orgIdentity(this.prisma);
    const [y, m, d] = report.date.split('-');
    const n = (v: number) => Math.round(v).toLocaleString('fr-FR');
    const tables: ReportLines[] = [];
    let cur: ReportLines['lines'] = [];
    const sec = (t: string) => { cur = []; tables.push({ title: t, lines: cur }); };
    const push = (t: string) => { cur.push(t); };
    const bold = (t: string) => { cur.push({ t, b: true }); };
    const f = report.fleet;
    sec(report.kindLabel);
    push(`${f.available}/${f.total} disponibles — ${f.onMission} en mission — ${f.maintenance} en maintenance — ${f.immobilized} immobilisés`);
    for (const v of report.fleet.unavailable) push(`• ${v.vehicle} (${v.registration}) — ${v.status}`);

    sec('Missions');
    push(`${report.trips.count} mission(s) — ${n(report.trips.totalKm)} km`);
    if (report.trips.totalVoyages) push(`Mouvements : ${report.trips.totalVoyages}${report.trips.totalTons ? ' — ' + report.trips.totalTons + ' t' : ''}`);
    const hh = (d: Date | null) => (d ? new Date(d).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }) : '…');
    for (const x of report.trips.list) {
        bold(`${x.plate}${x.plateIT ? ' (plaque IT)' : ''} — ${x.brand || x.vehicle} — ${x.driver}${x.phone ? ' — ' + x.phone : ''}`);
      push(`   Destination : ${x.destination || x.regions.join(', ') || '—'}${x.cargo ? ' — ' + x.cargo : ''}${x.purposeType ? ' — ' + x.purposeType.toLowerCase() : ''}`);
      if (x.operationSites.length) push(`   Sites d'opération : ${x.operationSites.join(', ')}`);
      if (x.loadPlaces.length) push(`   Chargement : ${x.loadPlaces.join(', ')} → déchargement : ${x.unloadPlaces.join(', ')}${x.tons ? ' — ' + x.tons + ' t (' + x.voyages + ' × ' + x.tonnagePerTrip + ' t)' : ''}`);
      if (x.pauseMileage !== null) push(`   Pause : ${n(x.pauseMileage)} km${x.pauseAt ? ' à ' + hh(x.pauseAt) : ''}`);
      push(`   Horaires : ${hh(x.startTime)} → ${hh(x.endTime)}${x.voyages ? ' — ' + x.voyages + ' voyage(s)' : ''}`);
      push(`   Compteur : ${n(x.startMileage)} → ${x.endMileage !== null ? n(x.endMileage) : 'en cours'}${x.fuelMileages.length ? ' (plein à ' + x.fuelMileages.map(n).join(', ') + ')' : ''} — ${n(x.km)} km`);
      push(`   Réservoir : ${x.tankStart ?? '?'} L au départ → ${x.tankEnd ?? '?'} L à l'arrivée${x.tankUsed !== null ? ' — ' + x.tankUsed + ' L utilisés' : ''}`);
      push(`   Pleins : ${x.liters} L — ${n(x.fuelCost)} GNF${x.consumption !== null ? ' — ' + x.consumption + ' L/100 km' : ''}`);
      if (x.condition === 'ANOMALIE') push(`   Anomalie avant départ : ${x.anomalies}`);
      if (x.maintenanceNeeded) push(`   Maintenance : OUI — ${x.maintenanceReason}`);
    }

    sec('Carburant (pleins)');
    push(`Jour : ${n(report.fuel.liters)} L — ${n(report.fuel.cost)} GNF`);
    push(`Cumul semaine (lundi → vendredi, depuis le ${report.fuel.week.from}) : ${n(report.fuel.week.liters)} L — ${n(report.fuel.week.cost)} GNF`);
    for (const x of report.fuel.byVehicle) push(`• ${x.vehicle} — ${n(x.liters)} L — ${n(x.cost)} GNF`);

    sec('Chauffeurs');
    push(`En service : ${report.drivers.onDuty} — Absents / indisponibles : ${report.attendance.absences.length}`);
    for (const a of report.attendance.absences) push(`• ${a.driver} — ${a.status}${a.reason ? ' : ' + a.reason : ''}`);

    return reportPdf({
      org: org ?? { name: report.organization }, logo, title: `Rapport du jour — ${report.kindLabel}`, meta: [`${report.site} — ${d}/${m}/${y}`],
      tables, signature: { label: 'Établi par', lines: [issuer.name, issuer.service, issuer.phone ? `Tél. : ${issuer.phone}` : ''] },
    });
  }

  // Rapport global des missions (PDF) signé par le responsable logistique
  async missionsReportPdf(
    report: Awaited<ReturnType<ReportsService['missionsReport']>>,
    signer: { name: string; firstNames: string; phone: string; title: string },
  ): Promise<Buffer> {
    const { org, logo } = await orgIdentity(this.prisma);
    const fr = (d: string) => d.split('-').reverse().join('/');
    const n = (v: number) => Math.round(v).toLocaleString('fr-FR');
    const tables: ReportLines[] = [];
    let cur: ReportLines['lines'] = [];
    const sec = (t: string) => { cur = []; tables.push({ title: t, lines: cur }); };
    const push = (t: string) => { cur.push(t); };
    const T = report.totals;
    sec('Synthèse');
    push(`${T.missions} mission(s) — ${n(T.km)} km — ${n(T.movements)} mouvement(s)${T.tons ? ' — ' + T.tons + ' t' : ''}`);
    push(`Carburant : ${n(T.liters)} L — ${n(T.cost)} GNF`);
    sec('Par véhicule');
    for (const v of report.vehicles) push(`• ${v.plate} (${v.vehicle}) — ${v.missions} mission(s) — ${n(v.km)} km${v.movements ? ' — ' + v.movements + ' mouv.' : ''}${v.tons ? ' — ' + v.tons + ' t' : ''} — ${v.liters} L — ${n(v.cost)} GNF`);
    sec('Détail des missions');
    for (const t of report.trips) push(`${fr(new Date(t.date).toISOString().slice(0, 10))} — ${t.reference || '—'} — ${t.vehicle} — ${t.driver} — ${t.destination || '—'}${t.cargo ? ' (' + t.cargo + ')' : ''} — ${n(t.km)} km${t.tons ? ' — ' + t.tons + ' t' : ''}`);
    return reportPdf({
      org: org ?? { name: report.organization }, logo, title: `Rapport global des missions — ${report.kindLabel}`, meta: [`${report.site} — du ${fr(report.from)} au ${fr(report.to)}`],
      tables, signature: { label: 'Établi et validé par', lines: [`${signer.name} ${signer.firstNames}`.trim(), signer.title, signer.phone ? `Tél. de service : ${signer.phone}` : ''], signLine: true },
    });
  }
}
