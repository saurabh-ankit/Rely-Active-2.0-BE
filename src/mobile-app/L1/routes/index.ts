import { Router } from 'express'
import residentAuthRouter from './residentAuth.routes.js'
import residentDetailsRouter from './residentDetails.routes.js'
import residentProfileRouter from './residentProfile.routes.js'
import fnbMobileRouter from './fnbMobile.routes.js'
import ticketMobileRouter from './ticketMobile.routes.js'
import gnsRouter from './gns.routes.js'
import eventMobileRouter, { eventVenueMobileRouter, eventRequestMobileRouter } from './eventMobile.routes.js'
import appointmentMobileRouter from './appointmentMobile.routes.js'
import medicalHistoryMobileRouter from './medicalHistoryMobile.routes.js'
import medicationMobileRouter from './medicationMobile.routes.js'
import careTeamMobileRouter from './careTeamMobile.routes.js'
import assistantMobileRouter from './assistantMobile.routes.js'
import feedbackMobileRouter, { advertisementMobileRouter } from './feedbackMobile.routes.js'
import billingMobileRouter from './billingMobile.routes.js'
import notificationRouter from '../../../web-app/routes/notification.routes.js'
import amenityMobileRouter from './amenityMobile.routes.js'
import guardianMobileRouter from './guardianMobile.routes.js'
import medicalTicketMobileRouter from './medicalTicketMobile.routes.js'
import { blockStoppedResidentWrites } from '../../../middlewares/blockStoppedResidentWrites.js'

export const l1MobileRouter = Router()

// After a recorded death the whole app is view-only.
l1MobileRouter.use(blockStoppedResidentWrites)

// Health check
l1MobileRouter.get('/health', (_req, res) => {
  res.json({ status: 'ok', service: 'rely-active-L1-mobile-app' })
})

// ── Voice Assistant Module (/api/v1/mobile/l1/assistant) ──
l1MobileRouter.use('/assistant', assistantMobileRouter)
l1MobileRouter.use('/voice-assistant', assistantMobileRouter)

// ── Auth & Resident Module (/api/v1/mobile/l1/auth, /api/v1/mobile/l1/resident) ──
l1MobileRouter.use('/resident/profile-photo', residentProfileRouter)
l1MobileRouter.use('/resident/auth', residentAuthRouter)
l1MobileRouter.use('/resident', residentDetailsRouter)
l1MobileRouter.use('/resident', residentAuthRouter)
l1MobileRouter.use('/residents', residentDetailsRouter)
l1MobileRouter.use('/auth', residentAuthRouter)

// ── Tickets Module (/api/v1/mobile/l1/tickets & /api/v1/mobile/l1/ticket) ──
l1MobileRouter.use('/tickets', ticketMobileRouter)
l1MobileRouter.use('/ticket', ticketMobileRouter)

// ── Food & Beverage Module (/api/v1/mobile/l1/fnb) ──
l1MobileRouter.use('/fnb', fnbMobileRouter)

// ── Gate & Security Module (/api/v1/mobile/l1/gns & /api/v1/mobile/l1/gate) ──
l1MobileRouter.use('/gns', gnsRouter)
l1MobileRouter.use('/gate', gnsRouter)

// ── Events Module (/api/v1/mobile/l1/events, /venues, /event-requests) ──
// Plural /events/* module paths
l1MobileRouter.use('/events/venues', eventVenueMobileRouter)
l1MobileRouter.use('/events/event-requests', eventRequestMobileRouter)
l1MobileRouter.use('/events/requests', eventRequestMobileRouter)
l1MobileRouter.use('/events', eventMobileRouter)

// Singular /event/* module paths
l1MobileRouter.use('/event/venues', eventVenueMobileRouter)
l1MobileRouter.use('/event/event-requests', eventRequestMobileRouter)
l1MobileRouter.use('/event/requests', eventRequestMobileRouter)
l1MobileRouter.use('/event', eventMobileRouter)

// Direct venue & request endpoints for backwards compatibility
l1MobileRouter.use('/venues', eventVenueMobileRouter)
l1MobileRouter.use('/event-requests', eventRequestMobileRouter)

// ── Medical Appointments (/api/v1/mobile/l1/medical/appointments) ──
l1MobileRouter.use('/medical/appointments', appointmentMobileRouter)
l1MobileRouter.use('/appointments', appointmentMobileRouter)

// ── Medical History (/api/v1/mobile/l1/medical/history) ──
l1MobileRouter.use('/medical/history', medicalHistoryMobileRouter)

// ── Medications (/api/v1/mobile/l1/medical/medications) ──
l1MobileRouter.use('/medical/medications', medicationMobileRouter)

// ── Care team (/api/v1/mobile/l1/medical/care-team) ──
l1MobileRouter.use('/medical/care-team', careTeamMobileRouter)

// ── Medical emergencies (/api/v1/mobile/l1/medical-tickets) ──
l1MobileRouter.use('/medical-tickets', medicalTicketMobileRouter)

// ── Amenities (/api/v1/mobile/l1/amenities) ──
l1MobileRouter.use('/amenities', amenityMobileRouter)

// ── Bills (/api/v1/mobile/l1/billing) ──
l1MobileRouter.use('/billing', billingMobileRouter)

// ── Feedback & Advertisements (/api/v1/mobile/l1/feedback-forms, /advertisements) ──
l1MobileRouter.use('/feedback-forms', feedbackMobileRouter)
l1MobileRouter.use('/advertisements', advertisementMobileRouter)

// ── Guardians: profile & residents, contact admin, attendance, documents (/api/v1/mobile/l1/guardian) ──
l1MobileRouter.use('/guardian', guardianMobileRouter)

// ── In-app notifications & push devices (/api/v1/mobile/l1/notifications), same API as the web ──
l1MobileRouter.use('/notifications', notificationRouter)

export default l1MobileRouter
