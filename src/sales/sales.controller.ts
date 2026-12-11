import { Body, Controller, Get, Param, Post, Query, Res, UseGuards, BadRequestException } from '@nestjs/common';
import { ApiTags, ApiBearerAuth } from '@nestjs/swagger';
import { Response } from 'express';
import { RoleName } from '@prisma/client';
import { SalesService } from './sales.service';
import { SalesDocumentsService } from './sales-documents.service';
import { SalesPdfsService } from './sales-pdfs.service';
import { SalesDashboardService } from './sales-dashboard.service';
import { SalesReportsService } from './sales-reports.service';
import { CreateSalesOrderDto, DeliverSalesOrderDto, CreateSalesInvoiceDto } from './dto/sale.dto';
import { Roles } from '../common/decorators/roles.decorator';
import { RolesGuard } from '../common/guards/roles.guard';
import { Departments } from '../common/decorators/departments.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { MessagingService } from '../messaging/messaging.service';
import { SalesReturnsService } from './sales-returns.service';
import { CancelInvoiceDto, CreateSalesReturnDto, RejectSalesReturnDto } from './dto/return.dto';

@ApiTags('sales')
@ApiBearerAuth()
@UseGuards(RolesGuard)
@Departments('STOCK')
@Controller('sales')
export class SalesController {
  constructor(
    private salesService: SalesService,
    private salesDocuments: SalesDocumentsService,
    private pdfs: SalesPdfsService,
    private dash: SalesDashboardService,
    private reports: SalesReportsService,
    private messaging: MessagingService,
    private returns: SalesReturnsService,
  ) {}

  @Get('dashboard')
  @Roles(RoleName.SUPER_ADMIN, RoleName.ADMIN_LOGISTIQUE, RoleName.RESPONSABLE_COMMERCIAL, RoleName.COMPTABLE, RoleName.DIRECTEUR_GENERAL)
  dashboard(@Query() q: any, @CurrentUser() actor: any) {
    return this.dash.summary({ from: q.from, to: q.to, siteId: q.siteId, agentId: q.agentId, customerId: q.customerId, productId: q.productId }, actor);
  }

  // Catalogue et tarifs de vente
  @Get('tariffs')
  @Roles(RoleName.SUPER_ADMIN, RoleName.ADMIN_LOGISTIQUE, RoleName.RESPONSABLE_COMMERCIAL, RoleName.COMPTABLE, RoleName.DIRECTEUR_GENERAL, RoleName.CAISSIER, RoleName.MAGASINIER)
  tariffs(@Query('siteId') siteId: string, @CurrentUser() actor: any) { return this.salesService.tariffs(siteId, actor); }

  @Post('tariffs/:itemId')
  @Roles(RoleName.SUPER_ADMIN, RoleName.ADMIN_LOGISTIQUE, RoleName.RESPONSABLE_COMMERCIAL)
  setTariff(@Param('itemId') itemId: string, @Body() dto: any, @CurrentUser() actor: any) { return this.salesService.setSalePrice(itemId, Number(dto && dto.salePrice), dto && dto.reason, actor); }

  // Rapport commercial d'une période : PDF ou Excel
  @Get('reports/pdf')
  @Roles(RoleName.SUPER_ADMIN, RoleName.ADMIN_LOGISTIQUE, RoleName.RESPONSABLE_COMMERCIAL, RoleName.COMPTABLE, RoleName.DIRECTEUR_GENERAL)
  async reportPdf(@Query() q: any, @CurrentUser() actor: any, @Res() res: Response) {
    const buf = await this.reports.pdf({ from: q.from, to: q.to, siteId: q.siteId }, actor);
    res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': 'attachment; filename="rapport_commercial.pdf"' });
    res.send(buf);
  }

  @Get('reports/xlsx')
  @Roles(RoleName.SUPER_ADMIN, RoleName.ADMIN_LOGISTIQUE, RoleName.RESPONSABLE_COMMERCIAL, RoleName.COMPTABLE, RoleName.DIRECTEUR_GENERAL)
  async reportXlsx(@Query() q: any, @CurrentUser() actor: any, @Res() res: Response) {
    const buf = await this.reports.xlsx({ from: q.from, to: q.to, siteId: q.siteId }, actor);
    res.set({ 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': 'attachment; filename="rapport_commercial.xlsx"' });
    res.send(buf);
  }

  @Post('orders')
  @Roles(RoleName.SUPER_ADMIN, RoleName.ADMIN_LOGISTIQUE, RoleName.MAGASINIER, RoleName.RESPONSABLE_COMMERCIAL, RoleName.CAISSIER)
  createOrder(@Body() dto: CreateSalesOrderDto, @CurrentUser() actor: any) {
    return this.salesService.createOrder(dto, actor);
  }

  @Get('orders')
  @Roles(RoleName.SUPER_ADMIN, RoleName.ADMIN_LOGISTIQUE, RoleName.MAGASINIER, RoleName.RESPONSABLE_COMMERCIAL, RoleName.CAISSIER, RoleName.COMPTABLE, RoleName.DIRECTEUR_GENERAL, RoleName.LECTEUR)
    findAllOrders(@Query('siteId') siteId?: string, @Query('status') status?: string) {
    return this.salesService.findAllOrders({ siteId, status });
  }

  @Get('orders/:id')
  @Roles(RoleName.SUPER_ADMIN, RoleName.ADMIN_LOGISTIQUE, RoleName.MAGASINIER, RoleName.RESPONSABLE_COMMERCIAL, RoleName.CAISSIER, RoleName.COMPTABLE, RoleName.DIRECTEUR_GENERAL, RoleName.LECTEUR)
    findOrder(@Param('id') id: string) {
    return this.salesService.findOrder(id);
  }

  @Post('orders/:id/confirm')
  @Roles(RoleName.SUPER_ADMIN, RoleName.ADMIN_LOGISTIQUE, RoleName.MAGASINIER, RoleName.RESPONSABLE_COMMERCIAL, RoleName.CAISSIER)
  confirm(@Param('id') id: string, @CurrentUser() actor: any) {
    return this.salesService.confirm(id, actor.userId);
  }

  @Post('orders/:id/deliver')
  @Roles(RoleName.SUPER_ADMIN, RoleName.ADMIN_LOGISTIQUE, RoleName.MAGASINIER, RoleName.RESPONSABLE_COMMERCIAL, RoleName.CAISSIER)
  deliver(@Param('id') id: string, @Body() dto: DeliverSalesOrderDto, @CurrentUser() actor: any) {
    return this.salesService.deliver(id, dto, actor.userId, actor.role);
  }

  @Post('orders/:id/invoice')
  @Roles(RoleName.SUPER_ADMIN, RoleName.ADMIN_LOGISTIQUE, RoleName.RESPONSABLE_COMMERCIAL, RoleName.CAISSIER)
  createInvoice(@Param('id') id: string, @Body() dto: CreateSalesInvoiceDto, @CurrentUser() actor: any) {
    return this.salesService.createInvoiceFromOrder(id, dto, actor);
  }

  @Get('invoices')
  @Roles(RoleName.SUPER_ADMIN, RoleName.ADMIN_LOGISTIQUE, RoleName.MAGASINIER, RoleName.RESPONSABLE_COMMERCIAL, RoleName.CAISSIER, RoleName.COMPTABLE, RoleName.DIRECTEUR_GENERAL, RoleName.LECTEUR)
    findAllInvoices(@Query('siteId') siteId?: string, @Query('status') status?: string) {
    return this.salesService.findAllInvoices({ siteId, status });
  }

  @Get('invoices/:id')
  @Roles(RoleName.SUPER_ADMIN, RoleName.ADMIN_LOGISTIQUE, RoleName.MAGASINIER, RoleName.RESPONSABLE_COMMERCIAL, RoleName.CAISSIER, RoleName.COMPTABLE, RoleName.DIRECTEUR_GENERAL, RoleName.LECTEUR)
    findInvoice(@Param('id') id: string) {
    return this.salesService.findInvoice(id);
  }

  // PDF prêt pour email / WhatsApp / impression + signature-tampon manuscrite
  @Get('invoices/:id/pdf')
  @Roles(RoleName.SUPER_ADMIN, RoleName.ADMIN_LOGISTIQUE, RoleName.MAGASINIER, RoleName.RESPONSABLE_COMMERCIAL, RoleName.CAISSIER, RoleName.COMPTABLE, RoleName.DIRECTEUR_GENERAL, RoleName.LECTEUR)
    async invoicePdf(@Param('id') id: string, @Res() res: Response) {
    const buffer = await this.salesDocuments.invoicePdf(id);
    res.set({
      'Content-Type': 'application/pdf',
      'Content-Disposition': `attachment; filename="facture.pdf"`,
    });
    res.send(buffer);
  }

  // Devis / commande, bon de livraison et reçu en PDF (mêmes droits que la facture)
  @Get('orders/:id/pdf')
  @Roles(RoleName.SUPER_ADMIN, RoleName.ADMIN_LOGISTIQUE, RoleName.MAGASINIER, RoleName.RESPONSABLE_COMMERCIAL, RoleName.CAISSIER, RoleName.COMPTABLE, RoleName.DIRECTEUR_GENERAL, RoleName.LECTEUR)
  async orderPdf(@Param('id') id: string, @CurrentUser() actor: any, @Res() res: Response) {
    res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': 'attachment; filename="devis-commande.pdf"' });
    res.send(await this.pdfs.orderPdf(id, actor));
  }

  @Get('orders/:id/delivery-note')
  @Roles(RoleName.SUPER_ADMIN, RoleName.ADMIN_LOGISTIQUE, RoleName.MAGASINIER, RoleName.RESPONSABLE_COMMERCIAL, RoleName.CAISSIER, RoleName.COMPTABLE, RoleName.DIRECTEUR_GENERAL, RoleName.LECTEUR)
  async deliveryNote(@Param('id') id: string, @CurrentUser() actor: any, @Res() res: Response) {
    res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': 'attachment; filename="bon-de-livraison.pdf"' });
    res.send(await this.pdfs.deliveryNotePdf(id, actor));
  }

  @Get('orders/:id/delivery-notes')
  @Roles(RoleName.SUPER_ADMIN, RoleName.ADMIN_LOGISTIQUE, RoleName.MAGASINIER, RoleName.RESPONSABLE_COMMERCIAL, RoleName.CAISSIER, RoleName.COMPTABLE, RoleName.DIRECTEUR_GENERAL, RoleName.LECTEUR)
  deliveryNotes(@Param('id') id: string, @CurrentUser() actor: any) { return this.pdfs.deliveryNotesOf(id, actor); }

  @Get('delivery-notes/:id/pdf')
  @Roles(RoleName.SUPER_ADMIN, RoleName.ADMIN_LOGISTIQUE, RoleName.MAGASINIER, RoleName.RESPONSABLE_COMMERCIAL, RoleName.CAISSIER, RoleName.COMPTABLE, RoleName.DIRECTEUR_GENERAL, RoleName.LECTEUR)
  async deliveryNotePdfById(@Param('id') id: string, @CurrentUser() actor: any, @Res() res: Response) {
    res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': 'attachment; filename="bon-de-livraison.pdf"' });
    res.send(await this.pdfs.deliveryNoteById(id, actor));
  }

  @Get('payments/:id/receipt')
  @Roles(RoleName.SUPER_ADMIN, RoleName.ADMIN_LOGISTIQUE, RoleName.RESPONSABLE_COMMERCIAL, RoleName.CAISSIER, RoleName.COMPTABLE, RoleName.DIRECTEUR_GENERAL)
  async receipt(@Param('id') id: string, @Query() q: any, @CurrentUser() actor: any, @Res() res: Response) {
    const fmt = String(q?.format || 'a4');
    const buf = fmt === '80' || fmt === '58' ? await this.pdfs.receiptTicket(id, actor, fmt === '80' ? 80 : 58) : await this.pdfs.receiptPdf(id, actor);
    res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `${q?.inline ? 'inline' : 'attachment'}; filename="recu${fmt === 'a4' ? '' : '-' + fmt + 'mm'}.pdf"` });
    res.send(buf);
  }

  // Envoie la facture PDF par email (SMTP à configurer dans .env — sinon envoi simulé/loggé)
  @Post('invoices/:id/send-email')
  @Roles(RoleName.SUPER_ADMIN, RoleName.ADMIN_LOGISTIQUE, RoleName.RESPONSABLE_COMMERCIAL, RoleName.CAISSIER, RoleName.COMPTABLE)
  async sendInvoiceEmail(@Param('id') id: string, @Body('to') to: string) {
    if (!/^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/.test(String(to ?? '').trim())) throw new BadRequestException('Adresse e-mail invalide.');
    const invoice = await this.salesService.findInvoice(id);
    const buffer = await this.salesDocuments.invoicePdf(id);
    return this.messaging.sendEmailWithAttachment({
      to,
      subject: `Facture ${invoice.reference} — SYL LOGISTIQUE`,
      text: `Bonjour,\n\nVeuillez trouver ci-joint la facture ${invoice.reference} d'un montant de ${Number(invoice.totalAmount).toLocaleString('fr-FR')} GNF.\n\nCordialement,\nSYL LOGISTIQUE`,
      filename: `facture_${invoice.reference}.pdf`,
      buffer,
      contentType: 'application/pdf',
    });
  }

  // Lien WhatsApp pré-rempli (à ouvrir depuis le téléphone — le PDF téléchargé est à joindre manuellement)
  @Get('invoices/:id/whatsapp-link')
  @Roles(RoleName.SUPER_ADMIN, RoleName.ADMIN_LOGISTIQUE, RoleName.MAGASINIER, RoleName.RESPONSABLE_COMMERCIAL, RoleName.CAISSIER, RoleName.COMPTABLE, RoleName.DIRECTEUR_GENERAL, RoleName.LECTEUR)
    async whatsappLink(@Param('id') id: string, @Query('phone') phone: string) {
    const invoice = await this.salesService.findInvoice(id);
    const message = `Bonjour ${invoice.customer.name}, voici votre facture ${invoice.reference} d'un montant de ${Number(invoice.totalAmount).toLocaleString('fr-FR')} GNF. — SYL LOGISTIQUE`;
    return { link: this.messaging.buildWhatsAppLink(phone, message) };
  }

  // ---- Retours / avoirs et annulations ----

  @Post('returns')
  @Roles(RoleName.SUPER_ADMIN, RoleName.ADMIN_LOGISTIQUE, RoleName.RESPONSABLE_COMMERCIAL, RoleName.CAISSIER)
  createReturn(@Body() dto: CreateSalesReturnDto, @CurrentUser() actor: any) {
    return this.returns.create(dto, actor);
  }

  @Get('returns')
  @Roles(RoleName.SUPER_ADMIN, RoleName.ADMIN_LOGISTIQUE, RoleName.RESPONSABLE_COMMERCIAL, RoleName.CAISSIER, RoleName.LECTEUR)
  listReturns(@CurrentUser() actor: any, @Query('siteId') siteId?: string, @Query('status') status?: string) {
    return this.returns.list(actor, { siteId, status });
  }

  @Get('returns/:id')
  @Roles(RoleName.SUPER_ADMIN, RoleName.ADMIN_LOGISTIQUE, RoleName.RESPONSABLE_COMMERCIAL, RoleName.CAISSIER, RoleName.LECTEUR)
  getReturn(@Param('id') id: string, @CurrentUser() actor: any) {
    return this.returns.get(id, actor);
  }

  @Post('returns/:id/validate')
  @Roles(RoleName.SUPER_ADMIN, RoleName.ADMIN_LOGISTIQUE, RoleName.RESPONSABLE_COMMERCIAL)
  validateReturn(@Param('id') id: string, @CurrentUser() actor: any) {
    return this.returns.validate(id, actor);
  }

  @Post('returns/:id/reject')
  @Roles(RoleName.SUPER_ADMIN, RoleName.ADMIN_LOGISTIQUE, RoleName.RESPONSABLE_COMMERCIAL)
  rejectReturn(@Param('id') id: string, @Body() dto: RejectSalesReturnDto, @CurrentUser() actor: any) {
    return this.returns.reject(id, actor, dto.note);
  }

  @Post('invoices/:id/cancel')
  @Roles(RoleName.SUPER_ADMIN, RoleName.ADMIN_LOGISTIQUE, RoleName.RESPONSABLE_COMMERCIAL)
  cancelInvoice(@Param('id') id: string, @Body() dto: CancelInvoiceDto, @CurrentUser() actor: any) {
    return this.salesService.cancelInvoice(id, dto.reason, actor);
  }
}
