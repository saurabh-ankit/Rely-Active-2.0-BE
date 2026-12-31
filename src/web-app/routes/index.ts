import centerInventoryRouter from './center-inventory.routes.js'
import inventoryRouter from './inventory.routes.js'
import { Router } from 'express'
import authRouter from './auth.routes.js'
import crmRouter from './crm.routes.js'
import companyRouter from './company.routes.js'
import propertyRouter from './property.routes.js'
import userRouter from './user.routes.js'
import roleRouter from './role.routes.js'
import permissionRouter from './permission.routes.js'
import departmentRouter from './department.routes.js'
import specializationRouter from './specialization.routes.js'
import vitalSettingRouter from './vitalSetting.routes.js'
import labTestSettingRouter from './labTestSetting.routes.js'
import incidentSopStepRouter from './incidentSopStep.routes.js'
import resourceRouter from './resource.routes.js'
import residentRouter from './resident.routes.js'
import assetRouter from './asset.routes.js'
import publicRouter from './public.routes.js'
import fnbRouter from './fnb.routes.js'
import ticketRouter from './ticket.routes.js'
import gateRouter from './gate.routes.js'
import {
  shiftRouter,
  employeeShiftRouter,
  shiftEmployeeDateRouter,
  shiftResidentPoolRouter,
  shiftRosterRouter,
} from './roster.routes.js'
import billingRouter from './billing.routes.js'
import { eventRouter, venueRouter, globalServiceRouter, eventRequestRouter } from './event.routes.js'
import globalSettingsRouter from './globalSettings.js'
import medicalRouter from './medical.routes.js'
import dashboardRouter from './dashboard.routes.js'
import reportRouter from './report.routes.js'
import advertisementRouter from './advertisement.routes.js'
import feedbackFormRouter from './feedback.routes.js'
import notificationRouter from './notification.routes.js'
import amenityRouter from './amenity.routes.js'
import amenitySlotRouter from './amenitySlot.routes.js'
import medicalTicketRouter from './medicalTicket.routes.js'
import activityCalendarRouter from './activityCalendar.routes.js'
import pettyCashRouter from './pettyCash.routes.js'
import expenseApprovalRouter from './expenseApproval.routes.js'
import vendorPaymentRouter from './vendorPayment.routes.js'
import taskChecklistRouter from './taskChecklist.routes.js'
import serviceBillingRouter from './serviceBilling.routes.js'

export const apiRouter = Router()

apiRouter.get('/', (_request, response) =>
  response.json({ success: true, data: { name: 'Rely Active API', version: 'v1' } }),
)

apiRouter.use('/auth', authRouter)
apiRouter.use('/crm', crmRouter)
apiRouter.use('/users', userRouter)
apiRouter.use('/roles', roleRouter)
apiRouter.use('/permissions', permissionRouter)
apiRouter.use('/resources', resourceRouter)
apiRouter.use('/departments', departmentRouter)
apiRouter.use('/specializations', specializationRouter)
apiRouter.use('/vital-settings', vitalSettingRouter)
apiRouter.use('/lab-test-settings', labTestSettingRouter)
apiRouter.use('/incident-sop-steps', incidentSopStepRouter)
apiRouter.use('/amenities', amenityRouter)
apiRouter.use('/location/:locationId/amenities', amenitySlotRouter)
apiRouter.use('/location/:locationId/medical-tickets', medicalTicketRouter)
apiRouter.use('/company', companyRouter)
apiRouter.use('/property', propertyRouter)
apiRouter.use('/properties', propertyRouter)
apiRouter.use('/residents', residentRouter)
apiRouter.use('/inventory', inventoryRouter)
apiRouter.use('/center-inventory', centerInventoryRouter)
apiRouter.use('/public', publicRouter)
apiRouter.use('/assets', assetRouter)
apiRouter.use('/location/:locationId/assets', assetRouter)
apiRouter.use('/tickets', ticketRouter)
apiRouter.use('/location/:locationId/tickets', ticketRouter)
apiRouter.use('/fnb/attendance', fnbRouter)
apiRouter.use('/web/fnb/attendance', fnbRouter)
apiRouter.use('/fnb', fnbRouter)
apiRouter.use('/location/:locId/gate', gateRouter)
apiRouter.use('/web/fnb', fnbRouter)
apiRouter.use('/events', eventRouter)
apiRouter.use('/location/:locationId/events', eventRouter)
apiRouter.use('/venues', venueRouter)
apiRouter.use('/location/:locationId/venues', venueRouter)
apiRouter.use('/event-requests', eventRequestRouter)
apiRouter.use('/location/:locationId/event-requests', eventRequestRouter)
apiRouter.use('/global-services', globalServiceRouter)
apiRouter.use('/location/:locationId/global-services', globalServiceRouter)
apiRouter.use('/global-settings', globalSettingsRouter)

// Medical routes (Care Tasks, Care Packages, Subscriptions)
apiRouter.use('/medical', medicalRouter)
apiRouter.use('/location/:locationId/medical', medicalRouter)

apiRouter.use('/location/:locationId/shifts', shiftRouter)
apiRouter.use('/location/:locationId/employee-shifts', employeeShiftRouter)
apiRouter.use('/location/:locationId/shift-employee-dates', shiftEmployeeDateRouter)
apiRouter.use('/location/:locationId/shift-resident-pools', shiftResidentPoolRouter)
apiRouter.use('/location/:locationId/shift-roster', shiftRosterRouter)

apiRouter.use('/billing', billingRouter)
apiRouter.use('/location/:locationId/billing', billingRouter)

apiRouter.use('/dashboard', dashboardRouter)
apiRouter.use('/location/:locationId/dashboard', dashboardRouter)
apiRouter.use('/location/:locationId/activity-calendar', activityCalendarRouter)
apiRouter.use('/location/:locationId/reports', reportRouter)

// Department Budget & Expense: petty cash
apiRouter.use('/location/:locationId/petty-cash', pettyCashRouter)
apiRouter.use('/location/:locationId/expense-approvals', expenseApprovalRouter)
apiRouter.use('/location/:locationId/vendor-payments', vendorPaymentRouter)

// Task checklists: recurring checklists assigned to departments, admins, teams and staff
apiRouter.use('/location/:locationId/task-checklists', taskChecklistRouter)

// Repair & Maintenance and Concierge tickets: billing rules and their history
apiRouter.use('/location/:locationId/service-billing', serviceBillingRouter)

// Feedback & Advertisements
apiRouter.use('/location/:locationId/advertisements', advertisementRouter)
apiRouter.use('/location/:locationId/feedback-forms', feedbackFormRouter)

// In-app notifications (tickets first, module-agnostic design)
apiRouter.use('/notifications', notificationRouter)

export default apiRouter
