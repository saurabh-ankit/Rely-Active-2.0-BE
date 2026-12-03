import { Router } from 'express'
import { authenticate } from '../../../middlewares/authenticate.js'
import {
  createMyInvoiceRazorpayOrder,
  getMyInvoice,
  getMyInvoicePdf,
  getMyInvoices,
  startMyInvoicePayment,
  verifyMyInvoicePayment,
  verifyMyInvoiceRazorpayPayment,
} from '../controllers/billingMobile.controller.js'

const billingMobileRouter = Router()

billingMobileRouter.use(authenticate)

/** GET /api/v1/mobile/l1/billing/invoices — the caller's flat's bills (resident or residing family member). */
billingMobileRouter.get('/invoices', getMyInvoices)
billingMobileRouter.get('/invoices/:invoiceId', getMyInvoice)
billingMobileRouter.get('/invoices/:invoiceId/pdf', getMyInvoicePdf)

/**
 * Online payment through the bill's gateway (Razorpay or Zoho Payments, per Global Settings): start it,
 * open that gateway's checkout in the app, then verify the result.
 */
billingMobileRouter.post('/invoices/:invoiceId/pay/start', startMyInvoicePayment)
billingMobileRouter.post('/invoices/:invoiceId/pay/verify', verifyMyInvoicePayment)
/** Razorpay-only endpoints used by older app builds. */
billingMobileRouter.post('/invoices/:invoiceId/razorpay/order', createMyInvoiceRazorpayOrder)
billingMobileRouter.post('/invoices/:invoiceId/razorpay/verify', verifyMyInvoiceRazorpayPayment)

export default billingMobileRouter
