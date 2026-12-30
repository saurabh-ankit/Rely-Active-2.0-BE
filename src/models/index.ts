import { InventoryCategory } from './inventoryCategory.model.js'
import { InventoryVendor } from './inventoryVendor.model.js'
import { InventoryItem } from './inventoryItem.model.js'
import { InventoryCategoryLocation } from './inventoryCategoryLocation.model.js'
import { InventoryVendorLocation } from './inventoryVendorLocation.model.js'
import { InventoryItemLocation } from './inventoryItemLocation.model.js'
import { InventoryItemVendor } from './inventoryItemVendor.model.js'
import { InventoryFieldDefinition } from './inventoryFieldDefinition.model.js'
import { InventoryFieldValue } from './inventoryFieldValue.model.js'
import { GuestMaster } from './guestMaster.model.js'
import { BaseModel, baseModelColumns, type BaseAttributes, type BaseCreationAttributes } from './base.model.js'
import { Company } from './company.model.js'
import { CompanyCustomField } from './companyCustomField.model.js'
import { Property } from './property.model.js'
import { Amenity } from './amenity.model.js'
import { PropertyAmenity } from './propertyAmenity.model.js'
import { AmenitySlotConfig } from './amenitySlotConfig.model.js'
import { AmenitySlotBooking } from './amenitySlotBooking.model.js'
import { AmenitySlotBlock } from './amenitySlotBlock.model.js'
import { StaffAmenityAssignment } from './staffAmenityAssignment.model.js'
import { AmenityArrivalLog } from './amenityArrivalLog.model.js'
import { PettyCash } from './pettyCash.model.js'
import { DepartmentBudget } from './departmentBudget.model.js'
import { ExpenseApprovalRequest } from './expenseApprovalRequest.model.js'
import { PettyCashCategory } from './pettyCashCategory.model.js'
import { PettyCashPoAllocation } from './pettyCashPoAllocation.model.js'
import { PoPayment } from './poPayment.model.js'
import { AssetServicePayment } from './assetServicePayment.model.js'
import { PettyCashServiceAllocation } from './pettyCashServiceAllocation.model.js'
import { ResidentPettyCash } from './residentPettyCash.model.js'
import { ServiceBillingRule } from './serviceBillingRule.model.js'
import { ServiceBillingAuditLog } from './serviceBillingAuditLog.model.js'
import { OutsourcedVendor } from './outsourcedVendor.model.js'
import { TicketBilling } from './ticketBilling.model.js'
import { TicketCharge } from './ticketCharge.model.js'
import { TicketVendorSettlement } from './ticketVendorSettlement.model.js'
import { TicketSettlementEntry } from './ticketSettlementEntry.model.js'
import { ExpenseRecoveryEntry } from './expenseRecoveryEntry.model.js'
import { VendorPayment } from './vendorPayment.model.js'
import { VendorPaymentLineItem } from './vendorPaymentLineItem.model.js'
import { VendorPaymentDocument } from './vendorPaymentDocument.model.js'
import { MedicalTicket } from './medicalTicket.model.js'
import { MedicalTicketLog } from './medicalTicketLog.model.js'
import { PropertyBlock } from './propertyBlock.model.js'
import { PropertyEntity } from './propertyEntity.model.js'
import { PropertyFloor } from './propertyFloor.model.js'
import { PropertyUnit } from './propertyUnit.model.js'
import { User } from './user.model.js'
import { PlatformSwitchToken } from './platformSwitchToken.model.js'
import { UserDetail } from './userDetail.model.js'
import { Department } from './department.model.js'
import { JobCategory } from './jobCategory.model.js'
import { Designation } from './designation.model.js'
import { Role } from './role.model.js'
import { UserLocation } from './userLocation.model.js'
import { Resource } from './resource.model.js'
import { UserLocationPermission } from './userLocationPermission.model.js'
import { Resident } from './resident.model.js'
import { ResidentFamilyMember } from './residentFamilyMember.model.js'
import { AssetCategory } from './assetCategory.model.js'
import { AssetCategoryLocation } from './assetCategoryLocation.model.js'
import { AssetVendor } from './assetVendor.model.js'
import { AssetVendorCustomField } from './assetVendorCustomField.model.js'
import { AssetVendorLocation } from './assetVendorLocation.model.js'
import { AssetItem } from './assetItem.model.js'
import { AssetItemLocation } from './assetItemLocation.model.js'
import { Asset } from './asset.model.js'
import { AssetAssignment } from './assetAssignment.model.js'
import { AssetServiceLog } from './assetServiceLog.model.js'
import { AssetWarranty } from './assetWarranty.model.js'
import { AssetCalibration } from './assetCalibration.model.js'
import { AssetComplianceInspection } from './assetComplianceInspection.model.js'
import { AssetComplianceCertification } from './assetComplianceCertification.model.js'
import { AssetComplianceTraining } from './assetComplianceTraining.model.js'
import { AssetItemRequest } from './assetItemRequest.model.js'
import { AssetItemRequestAsset } from './assetItemRequestAsset.model.js'
import { AssetServiceLogAsset } from './assetServiceLogAsset.model.js'
import { AssetStatusLog } from './assetStatusLog.model.js'
import { FnbGlobalPackage } from './fnbGlobalPackage.model.js'
import { FnbPropertyPackage } from './fnbPropertyPackage.model.js'
import { FnbResidentPackage } from './fnbResidentPackage.model.js'
import { FnbDish } from './fnbDish.model.js'
import { FnbPropertyDish } from './fnbPropertyDish.model.js'
import { FnbMenu } from './fnbMenu.model.js'
import { FnbMenuItem } from './fnbMenuItem.model.js'
import { FnbResidentOrder } from './fnbResidentOrder.model.js'
import { TicketCategory } from './ticketCategory.model.js'
import { TicketSubCategory } from './ticketSubCategory.model.js'
import { Ticket } from './ticket.model.js'
import { TicketActivityLog } from './ticketActivityLog.model.js'
import { TicketFeedback } from './ticketFeedback.model.js'
import { Advertisement } from './advertisement.model.js'
import { FeedbackForm } from './feedbackForm.model.js'
import { FeedbackQuestion } from './feedbackQuestion.model.js'
import { FeedbackFormRecipient } from './feedbackFormRecipient.model.js'
import { FeedbackAnswer } from './feedbackAnswer.model.js'
import { TicketTatHistory } from './ticketTatHistory.model.js'
import { TicketAutoAssignAttempt, TicketAutoAssignSetting } from './ticketAutoAssign.model.js'
import { NotificationEvent } from './notificationEvent.model.js'
import { NotificationInbox } from './notificationInbox.model.js'
import { NotificationDeviceToken } from './notificationDeviceToken.model.js'
import { Specialization } from './specialization.model.js'
import { DoctorSpecialization } from './doctorSpecialization.model.js'
import { GatePreapproved } from './gatePreapproved.model.js'
import { GateEntry } from './gateEntry.model.js'
import { GateEntryItem } from './gateEntryItem.model.js'
import { FnbGlobalMealSlot } from './fnbGlobalMealSlot.model.js'
import { FnbPropertyMealSlot } from './fnbPropertyMealSlot.model.js'
import { FnbGlobalSpecialSlot } from './fnbGlobalSpecialSlot.model.js'
import { FnbPropertySpecialSlot } from './fnbPropertySpecialSlot.model.js'
import { FnbPropertySpecialSlotDish } from './fnbPropertySpecialSlotDish.model.js'
import { FnbResidentOrderDetail } from './fnbResidentOrderDetail.model.js'
import { FnbFoodDelivery } from './fnbFoodDelivery.model.js'
import { EventVenue } from './eventVenue.model.js'
import { Event } from './event.model.js'
import { EventRegistration } from './eventRegistration.model.js'
import { EventAttendee } from './eventAttendee.model.js'
import { EventRequest } from './eventRequest.model.js'
import { EventGlobalService } from './eventGlobalService.model.js'
import { EventGlobalServiceProperty } from './eventGlobalServiceProperty.model.js'
import { Shift, ShiftV2 } from './shift.model.js'
import { ShiftAssignment, EmployeeShiftAssignmentV2 } from './shiftAssignment.model.js'
import { ShiftDate, ShiftEmployeeDate } from './shiftDate.model.js'
import { DoctorAppointment } from './doctorAppointment.model.js'
import { ShiftResidentPool } from './shiftResidentPool.model.js'
import { ShiftSetting, RosterSetting } from './shiftSetting.model.js'
import { ShiftRolePolicy, RosterRolePolicy } from './shiftRolePolicy.model.js'
import { ShiftArea, RosterArea } from './shiftArea.model.js'
import {
  HousekeepingTaskCompletion,
  type HousekeepingTaskCompletionAttributes,
  type HousekeepingTaskCompletionCreationAttributes,
  type HousekeepingTaskStatus,
  type HousekeepingTaskAttachments,
  type HousekeepingPhotoAttachment,
} from './housekeepingTaskCompletion.model.js'
import { FnbFoodAttendance } from './fnbFoodAttendance.model.js'
import { CompanyDashboardSetting } from './companyDashboardSetting.model.js'
import {
  CareTask,
  type CareTaskAttributes,
  type CareTaskCreationAttributes,
  type BillingType,
} from './careTasks.model.js'
import {
  Package,
  type PackageAttributes,
  type PackageCreationAttributes,
  type PackageDuration,
  type PackageTaskItem,
} from './package.model.js'
import {
  PackageSubscription,
  type PackageSubscriptionAttributes,
  type PackageSubscriptionCreationAttributes,
  SubscriptionStatus,
} from './packageSubscription.model.js'
import {
  PackageSubscriptionFeature,
  type PackageSubscriptionFeatureAttributes,
  type PackageSubscriptionFeatureCreationAttributes,
} from './packageSubscriptionFeature.model.js'
import {
  AdditionalTaskCharge,
  type AdditionalTaskChargeAttributes,
  type AdditionalTaskChargeCreationAttributes,
} from './additionalTaskCharge.model.js'
import {
  CarePackageFeaturesMap,
  type CarePackageFeaturesMapAttributes,
  type CarePackageFeaturesMapCreationAttributes,
} from './carePackageFeaturesMap.model.js'
import {
  CareTaskAssignment,
  type CareTaskAssignmentAttributes,
  type CareTaskAssignmentCreationAttributes,
  type AssignmentSource,
  type AssignmentStatus,
} from './careTaskAssignment.model.js'
import {
  ResidentCareTaskCompletion,
  type ResidentCareTaskCompletionAttributes,
  type ResidentCareTaskCompletionCreationAttributes,
  type CompletionStatus,
} from './residentCareTaskCompletion.model.js'
import {
  ResidentCareTeam,
  type ResidentCareTeamAttributes,
  type ResidentCareTeamCreationAttributes,
  type CareTeamRole,
} from './residentCareTeam.model.js'
import {
  ResidentAllergy,
  type ResidentAllergyAttributes,
  type ResidentAllergyCreationAttributes,
} from './residentAllergy.model.js'
import {
  ResidentVital,
  type ResidentVitalAttributes,
  type ResidentVitalCreationAttributes,
} from './residentVital.model.js'
import {
  Consultant,
  type ConsultantAttributes,
  type ConsultantCreationAttributes,
  type ConsultantAllergyEntry,
  type ConsultantVitalEntry,
  type ConsultantMedicationEntry,
  type ConsultantInsulinEntry,
} from './consultant.model.js'
import {
  ResidentMedication,
  type ResidentMedicationAttributes,
  type ResidentMedicationCreationAttributes,
  type MedicationTiming,
  type MedicationTimeOfDay,
} from './residentMedication.model.js'
import {
  ResidentInsulin,
  type ResidentInsulinAttributes,
  type ResidentInsulinCreationAttributes,
} from './residentInsulin.model.js'
import {
  VitalSetting,
  type VitalSettingAttributes,
  type VitalSettingCreationAttributes,
  type VitalInputType,
  VITAL_INPUT_TYPES,
} from './vitalSetting.model.js'
import {
  LabTestSetting,
  type LabTestSettingAttributes,
  type LabTestSettingCreationAttributes,
} from './labTestSetting.model.js'
import {
  ResidentLabReport,
  type ResidentLabReportAttributes,
  type ResidentLabReportCreationAttributes,
  type LabReportSeverity,
  LAB_REPORT_SEVERITIES,
} from './residentLabReport.model.js'
import {
  ResidentDocument,
  type ResidentDocumentAttributes,
  type ResidentDocumentCreationAttributes,
} from './residentDocument.model.js'
import {
  ResidentGuardian,
  type ResidentGuardianAttributes,
  type ResidentGuardianCreationAttributes,
} from './residentGuardian.model.js'
import {
  ResidentConditionLog,
  type ResidentConditionLogAttributes,
  type ResidentConditionLogCreationAttributes,
} from './residentConditionLog.model.js'
import {
  ResidentFluidBalance,
  type ResidentFluidBalanceAttributes,
  type ResidentFluidBalanceCreationAttributes,
} from './residentFluidBalance.model.js'
import {
  ResidentHandoffNote,
  type ResidentHandoffNoteAttributes,
  type ResidentHandoffNoteCreationAttributes,
} from './residentHandoffNote.model.js'
import {
  ResidentIncident,
  type ResidentIncidentAttributes,
  type ResidentIncidentCreationAttributes,
} from './residentIncident.model.js'
import {
  ResidentHospitalizationCaregiver,
  type ResidentHospitalizationCaregiverAttributes,
  type ResidentHospitalizationCaregiverCreationAttributes,
} from './residentHospitalizationCaregiver.model.js'
import { ResidentLifeRecord } from './residentLifeRecord.model.js'
import { assertSubjectAlive } from './deceasedGuard.js'
import {
  ResidentInOutLog,
  type ResidentInOutLogAttributes,
  type ResidentInOutLogCreationAttributes,
} from './residentInOutLog.model.js'
import {
  ResidentServicePause,
  type ResidentServicePauseAttributes,
  type ResidentServicePauseCreationAttributes,
} from './residentServicePause.model.js'
import {
  ResidentHospitalization,
  type ResidentHospitalizationAttributes,
  type ResidentHospitalizationCreationAttributes,
} from './residentHospitalization.model.js'
import {
  IncidentSopStep,
  type IncidentSopStepAttributes,
  type IncidentSopStepCreationAttributes,
} from './incidentSopStep.model.js'
import {
  ResidentIncidentSopStep,
  type ResidentIncidentSopStepAttributes,
  type ResidentIncidentSopStepCreationAttributes,
} from './residentIncidentSopStep.model.js'
import {
  ResidentMedicationAdministration,
  type ResidentMedicationAdministrationAttributes,
  type ResidentMedicationAdministrationCreationAttributes,
} from './residentMedicationAdministration.model.js'

// ── Flat Billing (Rely Assist model) ─────────────────────────────────────────
import { Invoice } from './invoice.model.js'
import { ServicesInvoice } from './servicesInvoice.model.js'
import { MiscellaneousBilling } from './miscellaneousBilling.model.js'
import { UnitMiscellaneousItem } from './unitMiscellaneousItem.model.js'
import { ResidentUnitMove } from './residentUnitMove.model.js'
import { Receipt } from './receipt.model.js'
import { InvoiceDocument } from './invoiceDocument.model.js'
import { CarriedForwardInvoice } from './carriedForwardInvoice.model.js'
import { ReceiptAllocation } from './receiptAllocation.model.js'
import {
  InventoryStock,
  InventoryPurchaseOrder,
  InventoryPurchaseOrderLine,
  InventoryStockTransaction,
  InventoryStockTransactionLine,
} from './inventoryStock.model.js'
import {
  AiInteractionLog,
  type AiInteractionLogAttributes,
  type AiInteractionLogCreationAttributes,
} from './aiInteractionLog.model.js'

// ── F&B Meal Slot associations ──────────────────────────────────────────────
FnbGlobalMealSlot.hasMany(FnbPropertyMealSlot, { foreignKey: 'globalMealSlotId', as: 'propertyMealSlots' })
FnbPropertyMealSlot.belongsTo(FnbGlobalMealSlot, { foreignKey: 'globalMealSlotId', as: 'globalMealSlot' })

Property.hasMany(FnbPropertyMealSlot, { foreignKey: 'locId', as: 'propertyMealSlots' })
FnbPropertyMealSlot.belongsTo(Property, { foreignKey: 'locId', as: 'property' })

// ── Company associations ────────────────────────────────────────────────────
Company.hasMany(CompanyCustomField, { foreignKey: 'companyId', as: 'customFields' })
CompanyCustomField.belongsTo(Company, { foreignKey: 'companyId', as: 'company' })

Company.hasMany(Property, { foreignKey: 'companyId', as: 'properties' })
Property.belongsTo(Company, { foreignKey: 'companyId', as: 'company' })
Company.hasOne(CompanyDashboardSetting, { foreignKey: 'companyId', as: 'dashboardSetting' })
CompanyDashboardSetting.belongsTo(Company, { foreignKey: 'companyId', as: 'company' })

// ── Property amenities ───────────────────────────────────────────────────────
Property.hasMany(PropertyAmenity, { foreignKey: 'propertyId', as: 'propertyAmenities' })
PropertyAmenity.belongsTo(Property, { foreignKey: 'propertyId', as: 'property' })

Amenity.hasMany(PropertyAmenity, { foreignKey: 'amenityId', as: 'propertyAmenities' })
PropertyAmenity.belongsTo(Amenity, { foreignKey: 'amenityId', as: 'amenity' })

PropertyAmenity.hasOne(AmenitySlotConfig, { foreignKey: 'propertyAmenityId', as: 'slotConfig' })
AmenitySlotConfig.belongsTo(PropertyAmenity, { foreignKey: 'propertyAmenityId', as: 'propertyAmenity' })

AmenitySlotConfig.hasMany(AmenitySlotBooking, { foreignKey: 'slotConfigId', as: 'bookings' })
AmenitySlotBooking.belongsTo(AmenitySlotConfig, { foreignKey: 'slotConfigId', as: 'slotConfig' })

AmenitySlotConfig.hasMany(AmenitySlotBlock, { foreignKey: 'slotConfigId', as: 'blocks' })
AmenitySlotBlock.belongsTo(AmenitySlotConfig, { foreignKey: 'slotConfigId', as: 'slotConfig' })

Resident.hasMany(AmenitySlotBooking, { foreignKey: 'residentId', as: 'amenitySlotBookings' })
AmenitySlotBooking.belongsTo(Resident, { foreignKey: 'residentId', as: 'resident' })
ResidentFamilyMember.hasMany(AmenitySlotBooking, { foreignKey: 'familyMemberId', as: 'amenitySlotBookings' })
AmenitySlotBooking.belongsTo(ResidentFamilyMember, { foreignKey: 'familyMemberId', as: 'familyMember' })
AmenitySlotBooking.belongsTo(User, { foreignKey: 'arrivedBy', as: 'arrivedByUser', constraints: false })

// ── Amenities Staff: the amenities each role looks after, and arrival checks ──
PropertyAmenity.hasMany(StaffAmenityAssignment, { foreignKey: 'propertyAmenityId', as: 'staffAssignments' })
StaffAmenityAssignment.belongsTo(PropertyAmenity, { foreignKey: 'propertyAmenityId', as: 'propertyAmenity' })
StaffAmenityAssignment.belongsTo(User, { foreignKey: 'userId', as: 'user', constraints: false })
StaffAmenityAssignment.belongsTo(UserLocation, { foreignKey: 'userLocationId', as: 'userLocation', constraints: false })
UserLocation.hasMany(StaffAmenityAssignment, {
  foreignKey: 'userLocationId',
  as: 'amenityAssignments',
  constraints: false,
})
AmenityArrivalLog.belongsTo(AmenitySlotBooking, { foreignKey: 'bookingId', as: 'booking', constraints: false })
AmenityArrivalLog.belongsTo(PropertyAmenity, {
  foreignKey: 'propertyAmenityId',
  as: 'propertyAmenity',
  constraints: false,
})
AmenityArrivalLog.belongsTo(User, { foreignKey: 'staffUserId', as: 'staff', constraints: false })

// Medical emergency tickets
MedicalTicket.belongsTo(Resident, { foreignKey: 'residentId', as: 'resident', constraints: false })
MedicalTicket.belongsTo(ResidentFamilyMember, { foreignKey: 'familyMemberId', as: 'familyMember', constraints: false })
MedicalTicket.belongsTo(PropertyUnit, { foreignKey: 'unitId', as: 'unit', constraints: false })
MedicalTicket.belongsTo(User, { foreignKey: 'assignedToUserId', as: 'assignee', constraints: false })
MedicalTicket.hasMany(MedicalTicketLog, { foreignKey: 'ticketId', as: 'logs', constraints: false })
MedicalTicketLog.belongsTo(MedicalTicket, { foreignKey: 'ticketId', as: 'ticket', constraints: false })

// ── Property → Entity → Block → Floor → Unit ────────────────────────────────
Property.hasMany(PropertyEntity, { foreignKey: 'propertyId', as: 'entities' })
PropertyEntity.belongsTo(Property, { foreignKey: 'propertyId', as: 'property' })

PropertyEntity.hasMany(PropertyBlock, { foreignKey: 'entityId', as: 'blocks' })
PropertyBlock.belongsTo(PropertyEntity, { foreignKey: 'entityId', as: 'entity' })

Property.hasMany(PropertyBlock, { foreignKey: 'propertyId', as: 'blocks' })
PropertyBlock.belongsTo(Property, { foreignKey: 'propertyId', as: 'property' })

PropertyBlock.hasMany(PropertyFloor, { foreignKey: 'blockId', as: 'floors' })
PropertyFloor.belongsTo(PropertyBlock, { foreignKey: 'blockId', as: 'block' })

PropertyFloor.hasMany(PropertyUnit, { foreignKey: 'floorId', as: 'units' })
PropertyUnit.belongsTo(PropertyFloor, { foreignKey: 'floorId', as: 'floor' })

// ── Resident associations ───────────────────────────────────────────────────
PropertyUnit.hasMany(Resident, { foreignKey: 'unitId', as: 'residents' })
Resident.belongsTo(PropertyUnit, { foreignKey: 'unitId', as: 'unit' })

Property.hasMany(Resident, { foreignKey: 'locId', as: 'residents' })
Resident.belongsTo(Property, { foreignKey: 'locId', as: 'property' })

Resident.hasMany(ResidentFamilyMember, { foreignKey: 'residentId', as: 'familyMembers' })
ResidentFamilyMember.belongsTo(Resident, { foreignKey: 'residentId', as: 'resident' })

// ── AiInteractionLog associations ──────────────────────────────────────────
Resident.hasMany(AiInteractionLog, { foreignKey: 'residentId', as: 'aiInteractionLogs' })
AiInteractionLog.belongsTo(Resident, { foreignKey: 'residentId', as: 'resident' })
ResidentFamilyMember.hasMany(AiInteractionLog, { foreignKey: 'familyMemberId', as: 'aiInteractionLogs' })
AiInteractionLog.belongsTo(ResidentFamilyMember, { foreignKey: 'familyMemberId', as: 'familyMember' })

// ── ResidentCareTeam associations ───────────────────────────────────────────
Resident.hasMany(ResidentCareTeam, { foreignKey: 'residentId', as: 'careTeam' })
ResidentCareTeam.belongsTo(Resident, { foreignKey: 'residentId', as: 'resident' })
User.hasMany(ResidentCareTeam, { foreignKey: 'userId', as: 'careTeamAssignments' })
ResidentCareTeam.belongsTo(User, { foreignKey: 'userId', as: 'user' })
Property.hasMany(ResidentCareTeam, { foreignKey: 'locId', as: 'careTeamMembers' })
ResidentCareTeam.belongsTo(Property, { foreignKey: 'locId', as: 'property' })

// ── Resident Allergy / Vital associations ───────────────────────────────────
Resident.hasMany(ResidentAllergy, { foreignKey: 'residentId', as: 'allergies' })
ResidentAllergy.belongsTo(Resident, { foreignKey: 'residentId', as: 'resident' })
Property.hasMany(ResidentAllergy, { foreignKey: 'locationId', as: 'residentAllergies' })
ResidentAllergy.belongsTo(Property, { foreignKey: 'locationId', as: 'location' })
DoctorAppointment.hasMany(ResidentAllergy, { foreignKey: 'appointmentId', as: 'allergies' })
ResidentAllergy.belongsTo(DoctorAppointment, { foreignKey: 'appointmentId', as: 'appointment' })
ResidentAllergy.belongsTo(User, { foreignKey: 'createdBy', as: 'creator' })

Resident.hasMany(ResidentVital, { foreignKey: 'residentId', as: 'vitals' })
ResidentVital.belongsTo(Resident, { foreignKey: 'residentId', as: 'resident' })
Property.hasMany(ResidentVital, { foreignKey: 'locationId', as: 'residentVitals' })
ResidentVital.belongsTo(Property, { foreignKey: 'locationId', as: 'location' })
DoctorAppointment.hasMany(ResidentVital, { foreignKey: 'appointmentId', as: 'vitals' })
ResidentVital.belongsTo(DoctorAppointment, { foreignKey: 'appointmentId', as: 'appointment' })
ResidentVital.belongsTo(VitalSetting, { foreignKey: 'vitalSettingId', as: 'vitalSetting' })
VitalSetting.hasMany(ResidentVital, { foreignKey: 'vitalSettingId', as: 'residentVitals' })
ResidentVital.belongsTo(User, { foreignKey: 'createdBy', as: 'creator' })

// ── Resident Lab Report associations ────────────────────────────────────────
Resident.hasMany(ResidentLabReport, { foreignKey: 'residentId', as: 'labReports' })
ResidentLabReport.belongsTo(Resident, { foreignKey: 'residentId', as: 'resident' })
Property.hasMany(ResidentLabReport, { foreignKey: 'locationId', as: 'residentLabReports' })
ResidentLabReport.belongsTo(Property, { foreignKey: 'locationId', as: 'location' })
DoctorAppointment.hasMany(ResidentLabReport, { foreignKey: 'appointmentId', as: 'labReports' })
ResidentLabReport.belongsTo(DoctorAppointment, { foreignKey: 'appointmentId', as: 'appointment' })
ResidentLabReport.belongsTo(LabTestSetting, { foreignKey: 'labTestSettingId', as: 'labTestSetting' })
LabTestSetting.hasMany(ResidentLabReport, { foreignKey: 'labTestSettingId', as: 'residentLabReports' })
ResidentLabReport.belongsTo(User, { foreignKey: 'createdBy', as: 'creator' })

// ── Resident Document associations ──────────────────────────────────────────
Resident.hasMany(ResidentDocument, { foreignKey: 'residentId', as: 'documents' })
ResidentDocument.belongsTo(Resident, { foreignKey: 'residentId', as: 'resident' })
Property.hasMany(ResidentDocument, { foreignKey: 'locationId', as: 'residentDocuments' })
ResidentDocument.belongsTo(Property, { foreignKey: 'locationId', as: 'location' })

// ── Resident Guardian associations ──────────────────────────────────────────
Resident.hasMany(ResidentGuardian, { foreignKey: 'residentId', as: 'guardians' })
ResidentGuardian.belongsTo(Resident, { foreignKey: 'residentId', as: 'resident' })
ResidentGuardian.belongsTo(Property, { foreignKey: 'locationId', as: 'location' })

// ── Resident Condition Log associations ─────────────────────────────────────
Resident.hasMany(ResidentConditionLog, { foreignKey: 'residentId', as: 'conditionLogs' })
ResidentConditionLog.belongsTo(Resident, { foreignKey: 'residentId', as: 'resident' })
Property.hasMany(ResidentConditionLog, { foreignKey: 'locationId', as: 'residentConditionLogs' })
ResidentConditionLog.belongsTo(Property, { foreignKey: 'locationId', as: 'location' })
ResidentConditionLog.belongsTo(User, { foreignKey: 'createdBy', as: 'creator' })

// ── Resident Fluid Balance associations ─────────────────────────────────────
Resident.hasMany(ResidentFluidBalance, { foreignKey: 'residentId', as: 'fluidBalances' })
ResidentFluidBalance.belongsTo(Resident, { foreignKey: 'residentId', as: 'resident' })
Property.hasMany(ResidentFluidBalance, { foreignKey: 'locationId', as: 'residentFluidBalances' })
ResidentFluidBalance.belongsTo(Property, { foreignKey: 'locationId', as: 'location' })
ResidentFluidBalance.belongsTo(User, { foreignKey: 'createdBy', as: 'creator' })

// ── Resident Handoff Note associations ──────────────────────────────────────
Resident.hasMany(ResidentHandoffNote, { foreignKey: 'residentId', as: 'handoffNotes', constraints: false })
ResidentHandoffNote.belongsTo(Resident, { foreignKey: 'residentId', as: 'resident', constraints: false })
ResidentHandoffNote.belongsTo(User, { foreignKey: 'authorUserId', as: 'author', constraints: false })
ResidentHandoffNote.belongsTo(ResidentFamilyMember, {
  foreignKey: 'familyMemberId',
  as: 'familyMember',
  constraints: false,
})

// ── Resident Incident associations ──────────────────────────────────────────
Resident.hasMany(ResidentServicePause, { foreignKey: 'residentId', as: 'servicePauses' })
Resident.hasMany(ResidentHospitalization, { foreignKey: 'residentId', as: 'hospitalizations' })
ResidentServicePause.belongsTo(Resident, { foreignKey: 'residentId', as: 'resident' })
ResidentServicePause.belongsTo(User, { foreignKey: 'pausedBy', as: 'pausedByUser', constraints: false })
ResidentServicePause.belongsTo(User, { foreignKey: 'resumedBy', as: 'resumedByUser', constraints: false })
ResidentInOutLog.belongsTo(User, { foreignKey: 'outBy', as: 'outByUser', constraints: false })
ResidentInOutLog.belongsTo(User, { foreignKey: 'inBy', as: 'inByUser', constraints: false })
ResidentHospitalization.belongsTo(Resident, { foreignKey: 'residentId', as: 'resident' })
ResidentHospitalization.belongsTo(ResidentFamilyMember, {
  foreignKey: 'familyMemberId',
  as: 'familyMember',
  constraints: false,
})
ResidentHospitalization.belongsTo(User, { foreignKey: 'createdBy', as: 'creator' })
ResidentHospitalization.belongsTo(User, { foreignKey: 'acknowledgedBy', as: 'acknowledger' })
ResidentHospitalization.hasMany(ResidentHospitalizationCaregiver, { foreignKey: 'hospitalizationId', as: 'caregivers' })
ResidentHospitalizationCaregiver.belongsTo(ResidentHospitalization, {
  foreignKey: 'hospitalizationId',
  as: 'hospitalization',
})
ResidentHospitalizationCaregiver.belongsTo(User, { foreignKey: 'userId', as: 'user' })
Resident.hasMany(ResidentIncident, { foreignKey: 'residentId', as: 'incidents' })
ResidentIncident.belongsTo(Resident, { foreignKey: 'residentId', as: 'resident' })
Property.hasMany(ResidentIncident, { foreignKey: 'locationId', as: 'residentIncidents' })
ResidentIncident.belongsTo(Property, { foreignKey: 'locationId', as: 'location' })
ResidentIncident.belongsTo(User, { foreignKey: 'createdBy', as: 'creator' })
ResidentIncident.hasMany(ResidentIncidentSopStep, { foreignKey: 'incidentId', as: 'sopSteps' })
ResidentIncidentSopStep.belongsTo(ResidentIncident, { foreignKey: 'incidentId', as: 'incident' })
IncidentSopStep.hasMany(ResidentIncidentSopStep, { foreignKey: 'sopStepId', as: 'progress' })
ResidentIncidentSopStep.belongsTo(IncidentSopStep, { foreignKey: 'sopStepId', as: 'step' })
ResidentIncidentSopStep.belongsTo(User, { foreignKey: 'completedBy', as: 'completer' })

// ── Consultant (appointment diagnosis chart) ────────────────────────────────
Resident.hasMany(Consultant, { foreignKey: 'residentId', as: 'consultants' })
Consultant.belongsTo(Resident, { foreignKey: 'residentId', as: 'resident' })
Property.hasMany(Consultant, { foreignKey: 'locationId', as: 'consultants' })
Consultant.belongsTo(Property, { foreignKey: 'locationId', as: 'location' })
DoctorAppointment.hasOne(Consultant, { foreignKey: 'appointmentId', as: 'consultant' })
Consultant.belongsTo(DoctorAppointment, { foreignKey: 'appointmentId', as: 'appointment' })
User.hasMany(Consultant, { foreignKey: 'doctorId', as: 'consultants' })
Consultant.belongsTo(User, { foreignKey: 'doctorId', as: 'doctor' })

// ── Resident Medication associations ────────────────────────────────────────
Resident.hasMany(ResidentMedication, { foreignKey: 'residentId', as: 'medications' })
ResidentMedication.belongsTo(Resident, { foreignKey: 'residentId', as: 'resident' })
Property.hasMany(ResidentMedication, { foreignKey: 'locationId', as: 'residentMedications' })
ResidentMedication.belongsTo(Property, { foreignKey: 'locationId', as: 'location' })
ResidentMedication.belongsTo(InventoryItem, { foreignKey: 'inventoryItemId', as: 'inventoryItem' })
InventoryItem.hasMany(ResidentMedication, { foreignKey: 'inventoryItemId', as: 'residentMedications' })
DoctorAppointment.hasMany(ResidentMedication, { foreignKey: 'appointmentId', as: 'medications' })
ResidentMedication.belongsTo(DoctorAppointment, { foreignKey: 'appointmentId', as: 'appointment' })
ResidentMedication.belongsTo(User, { foreignKey: 'createdBy', as: 'creator' })

// ── Resident Insulin associations ───────────────────────────────────────────
Resident.hasMany(ResidentInsulin, { foreignKey: 'residentId', as: 'insulin' })
ResidentInsulin.belongsTo(Resident, { foreignKey: 'residentId', as: 'resident' })
Property.hasMany(ResidentInsulin, { foreignKey: 'locationId', as: 'residentInsulin' })
ResidentInsulin.belongsTo(Property, { foreignKey: 'locationId', as: 'location' })
ResidentInsulin.belongsTo(InventoryItem, { foreignKey: 'inventoryItemId', as: 'inventoryItem' })
InventoryItem.hasMany(ResidentInsulin, { foreignKey: 'inventoryItemId', as: 'residentInsulin' })
DoctorAppointment.hasMany(ResidentInsulin, { foreignKey: 'appointmentId', as: 'insulin' })
ResidentInsulin.belongsTo(DoctorAppointment, { foreignKey: 'appointmentId', as: 'appointment' })
ResidentInsulin.belongsTo(User, { foreignKey: 'createdBy', as: 'creator' })

// ── Resident Medication Administration associations ─────────────────────────
Resident.hasMany(ResidentMedicationAdministration, { foreignKey: 'residentId', as: 'medicationAdministrations' })
ResidentMedicationAdministration.belongsTo(Resident, { foreignKey: 'residentId', as: 'resident' })
ResidentMedicationAdministration.belongsTo(Property, { foreignKey: 'locationId', as: 'location' })
ResidentMedicationAdministration.belongsTo(User, { foreignKey: 'completedBy', as: 'completedByUser' })
ResidentMedicationAdministration.belongsTo(User, { foreignKey: 'cancelledBy', as: 'cancelledByUser' })
ResidentMedicationAdministration.belongsTo(InventoryItem, { foreignKey: 'inventoryItemId', as: 'inventoryItem' })

// ── User & Detail ───────────────────────────────────────────────────────────
User.hasOne(UserDetail, { foreignKey: 'userId', as: 'profile' })
UserDetail.belongsTo(User, { foreignKey: 'userId', as: 'user' })

// ── Department & JobCategory ────────────────────────────────────────────────
Department.hasMany(JobCategory, { foreignKey: 'departmentId', as: 'jobCategories' })
JobCategory.belongsTo(Department, { foreignKey: 'departmentId', as: 'department' })
Department.hasMany(Designation, { foreignKey: 'departmentId', as: 'designations' })
Designation.belongsTo(Department, { foreignKey: 'departmentId', as: 'department' })

// ── User <-> UserLocation <-> Property / Role ───────────────────────────────
User.hasMany(UserLocation, { foreignKey: 'userId', as: 'userLocations' })
UserLocation.belongsTo(User, { foreignKey: 'userId', as: 'user' })

Property.hasMany(UserLocation, { foreignKey: 'locId', as: 'userLocations' })
UserLocation.belongsTo(Property, { foreignKey: 'locId', as: 'property' })

Role.hasMany(UserLocation, { foreignKey: 'roleId', as: 'userLocations' })
UserLocation.belongsTo(Role, { foreignKey: 'roleId', as: 'role' })

Company.hasMany(UserLocation, { foreignKey: 'companyId', as: 'userLocations' })
UserLocation.belongsTo(Company, { foreignKey: 'companyId', as: 'company' })

Department.hasMany(UserLocation, { foreignKey: 'departmentId', as: 'userLocations' })
UserLocation.belongsTo(Department, { foreignKey: 'departmentId', as: 'department' })

JobCategory.hasMany(UserLocation, { foreignKey: 'jobCategoryId', as: 'userLocations' })
UserLocation.belongsTo(JobCategory, { foreignKey: 'jobCategoryId', as: 'jobCategory' })

Designation.hasMany(UserLocation, { foreignKey: 'designationId', as: 'userLocations' })
UserLocation.belongsTo(Designation, { foreignKey: 'designationId', as: 'designation' })

User.belongsToMany(Role, {
  through: { model: UserLocation, unique: false },
  foreignKey: 'userId',
  otherKey: 'roleId',
  as: 'roles',
})
Role.belongsToMany(User, {
  through: { model: UserLocation, unique: false },
  foreignKey: 'roleId',
  otherKey: 'userId',
  as: 'users',
})

User.belongsToMany(Property, {
  through: { model: UserLocation, unique: false },
  foreignKey: 'userId',
  otherKey: 'locId',
  as: 'assignedProperties',
})
Property.belongsToMany(User, {
  through: { model: UserLocation, unique: false },
  foreignKey: 'locId',
  otherKey: 'userId',
  as: 'assignedUsers',
})

// Reports to, per property: who the person reports to there.
UserLocation.belongsTo(User, { foreignKey: 'reportingToId', as: 'reportingTo', constraints: false })

User.hasMany(PlatformSwitchToken, { foreignKey: 'userId', as: 'platformSwitchTokens', onDelete: 'CASCADE' })
PlatformSwitchToken.belongsTo(User, { foreignKey: 'userId', as: 'user' })

// ── Asset Management associations ──────────────────────────────────────────
AssetCategory.hasMany(AssetCategoryLocation, { foreignKey: 'categoryId', as: 'categoryLocations' })
AssetCategoryLocation.belongsTo(AssetCategory, { foreignKey: 'categoryId', as: 'category' })
AssetCategoryLocation.belongsTo(Property, { foreignKey: 'locationId', as: 'location' })
AssetCategory.belongsToMany(Property, {
  through: AssetCategoryLocation,
  foreignKey: 'categoryId',
  otherKey: 'locationId',
  as: 'locations',
})

AssetCategory.hasMany(AssetItem, { foreignKey: 'categoryId', as: 'items' })
AssetItem.belongsTo(AssetCategory, { foreignKey: 'categoryId', as: 'category' })

AssetVendor.belongsTo(AssetCategory, { foreignKey: 'categoryId', as: 'category' })
AssetCategory.hasMany(AssetVendor, { foreignKey: 'categoryId', as: 'vendors' })

AssetVendor.hasMany(AssetVendorCustomField, { foreignKey: 'vendorId', as: 'customFields' })
AssetVendorCustomField.belongsTo(AssetVendor, { foreignKey: 'vendorId', as: 'vendor' })

AssetVendor.hasMany(AssetVendorLocation, { foreignKey: 'vendorId', as: 'vendorLocations' })
AssetVendorLocation.belongsTo(AssetVendor, { foreignKey: 'vendorId', as: 'vendor' })
AssetVendorLocation.belongsTo(Property, { foreignKey: 'locationId', as: 'location' })
AssetVendor.belongsToMany(Property, {
  through: AssetVendorLocation,
  foreignKey: 'vendorId',
  otherKey: 'locationId',
  as: 'locations',
})

AssetItem.belongsTo(AssetVendor, { foreignKey: 'vendorId', as: 'vendor' })
AssetVendor.hasMany(AssetItem, { foreignKey: 'vendorId', as: 'items' })

AssetItem.hasMany(AssetItemLocation, { foreignKey: 'itemId', as: 'itemLocations' })
AssetItemLocation.belongsTo(AssetItem, { foreignKey: 'itemId', as: 'item' })
AssetItemLocation.belongsTo(Property, { foreignKey: 'locationId', as: 'location' })
AssetItem.belongsToMany(Property, {
  through: AssetItemLocation,
  foreignKey: 'itemId',
  otherKey: 'locationId',
  as: 'locations',
})

AssetItem.hasMany(Asset, { foreignKey: 'itemId', as: 'assets' })
Asset.belongsTo(AssetItem, { foreignKey: 'itemId', as: 'item' })

Asset.belongsTo(Property, { foreignKey: 'locationId', as: 'location' })
Property.hasMany(Asset, { foreignKey: 'locationId', as: 'propertyAssets' })

Asset.belongsTo(AssetVendor, { foreignKey: 'vendorId', as: 'vendor' })
AssetVendor.hasMany(Asset, { foreignKey: 'vendorId', as: 'vendorAssets' })

Asset.hasMany(AssetAssignment, { foreignKey: 'assetId', as: 'assignments' })
AssetAssignment.belongsTo(Asset, { foreignKey: 'assetId', as: 'asset' })
// Assignees are polymorphic (`assigneeType` + `assigneeId`), resolved in the
// controller; the only real foreign keys are the location and the assigner.
AssetAssignment.belongsTo(Property, { foreignKey: 'locationId', as: 'location' })
Property.hasMany(AssetAssignment, { foreignKey: 'locationId', as: 'assetAssignments' })
AssetAssignment.belongsTo(User, { foreignKey: 'assignedBy', as: 'assigner' })

Asset.hasMany(AssetServiceLog, { foreignKey: 'assetId', as: 'serviceLogs' })
AssetServiceLog.belongsTo(Asset, { foreignKey: 'assetId', as: 'asset' })
AssetServiceLog.belongsTo(AssetVendor, { foreignKey: 'vendorId', as: 'vendor' })
// Note: performedByUserId column does not exist in DB; performedBy is a plain text field
AssetServiceLog.hasOne(AssetItemRequest, { foreignKey: 'serviceLogId', as: 'gatePass' })
AssetItemRequest.belongsTo(AssetServiceLog, { foreignKey: 'serviceLogId', as: 'serviceLog' })

AssetServiceLog.hasMany(AssetServiceLogAsset, { foreignKey: 'assetServiceLogId', as: 'logAssets' })
AssetServiceLogAsset.belongsTo(AssetServiceLog, { foreignKey: 'assetServiceLogId', as: 'serviceLog' })
AssetServiceLogAsset.belongsTo(Asset, { foreignKey: 'assetId', as: 'asset' })
Asset.hasMany(AssetServiceLogAsset, { foreignKey: 'assetId', as: 'serviceLogAssets' })

AssetItemRequest.hasMany(AssetItemRequestAsset, { foreignKey: 'assetItemRequestId', as: 'requestAssets' })
AssetItemRequestAsset.belongsTo(AssetItemRequest, { foreignKey: 'assetItemRequestId', as: 'itemRequest' })
AssetItemRequestAsset.belongsTo(Asset, { foreignKey: 'assetId', as: 'asset' })
Asset.hasMany(AssetItemRequestAsset, { foreignKey: 'assetId', as: 'itemRequestAssets' })

Asset.hasMany(AssetStatusLog, { foreignKey: 'assetId', as: 'statusLogs' })
AssetStatusLog.belongsTo(Asset, { foreignKey: 'assetId', as: 'asset' })

Asset.hasMany(AssetWarranty, { foreignKey: 'assetId', as: 'warranties' })
AssetWarranty.belongsTo(Asset, { foreignKey: 'assetId', as: 'asset' })
AssetWarranty.belongsTo(AssetVendor, { foreignKey: 'vendorId', as: 'vendor' })

Asset.hasMany(AssetCalibration, { foreignKey: 'assetId', as: 'calibrations' })
AssetCalibration.belongsTo(Asset, { foreignKey: 'assetId', as: 'asset' })
// Note: agencyVendorId column does not exist in asset_calibrations table

Asset.hasMany(AssetComplianceInspection, { foreignKey: 'assetId', as: 'complianceInspections' })
AssetComplianceInspection.belongsTo(Asset, { foreignKey: 'assetId', as: 'asset' })
// Note: agencyVendorId and inspectorUserId columns do not exist in asset_compliance_inspections table

Asset.hasMany(AssetComplianceCertification, { foreignKey: 'assetId', as: 'complianceCertifications' })
AssetComplianceCertification.belongsTo(Asset, { foreignKey: 'assetId', as: 'asset' })
// Note: agencyVendorId column does not exist in asset_compliance_certifications table

Asset.hasMany(AssetComplianceTraining, { foreignKey: 'assetId', as: 'complianceTrainings' })
AssetComplianceTraining.belongsTo(Asset, { foreignKey: 'assetId', as: 'asset' })
// Note: asset_compliance_trainings table does not exist in DB; trainerUserId removed

// ── F&B Package & Order associations ─────────────────────────────────────
FnbPropertyPackage.belongsTo(FnbGlobalPackage, { foreignKey: 'globalPackageId', as: 'globalPackage' })
FnbPropertyPackage.belongsTo(Property, { foreignKey: 'locId', as: 'property' })
FnbGlobalPackage.hasMany(FnbPropertyPackage, { foreignKey: 'globalPackageId', as: 'propertyPackages' })

FnbGlobalSpecialSlot.hasMany(FnbPropertySpecialSlot, { foreignKey: 'globalSpecialSlotId', as: 'propertySpecialSlots' })
FnbPropertySpecialSlot.belongsTo(FnbGlobalSpecialSlot, { foreignKey: 'globalSpecialSlotId', as: 'globalSpecialSlot' })
FnbPropertySpecialSlot.belongsTo(Property, { foreignKey: 'locId', as: 'property' })
Property.hasMany(FnbPropertySpecialSlot, { foreignKey: 'locId', as: 'propertySpecialSlots' })

FnbPropertySpecialSlot.hasMany(FnbPropertySpecialSlotDish, { foreignKey: 'propertySpecialSlotId', as: 'specialDishes' })
FnbPropertySpecialSlotDish.belongsTo(FnbPropertySpecialSlot, {
  foreignKey: 'propertySpecialSlotId',
  as: 'propertySpecialSlot',
})
FnbPropertySpecialSlotDish.belongsTo(FnbDish, { foreignKey: 'dishId', as: 'dish' })

FnbResidentPackage.belongsTo(Resident, { foreignKey: 'residentId', as: 'resident' })
FnbResidentPackage.belongsTo(ResidentFamilyMember, { foreignKey: 'familyMemberId', as: 'familyMember' })
FnbResidentPackage.belongsTo(FnbPropertyPackage, { foreignKey: 'propertyPackageId', as: 'propertyPackage' })
Resident.hasMany(FnbResidentPackage, { foreignKey: 'residentId', as: 'fnbPackages' })
ResidentFamilyMember.hasMany(FnbResidentPackage, { foreignKey: 'familyMemberId', as: 'fnbPackages' })

FnbPropertyDish.belongsTo(FnbDish, { foreignKey: 'dishId', as: 'dish' })
FnbPropertyDish.belongsTo(Property, { foreignKey: 'locId', as: 'property' })
FnbDish.hasMany(FnbPropertyDish, { foreignKey: 'dishId', as: 'propertyDishes' })

FnbMenu.belongsTo(Property, { foreignKey: 'locId', as: 'property' })
FnbMenu.hasMany(FnbMenuItem, { foreignKey: 'menuId', as: 'menuItems' })
FnbMenuItem.belongsTo(FnbMenu, { foreignKey: 'menuId', as: 'menu' })
FnbMenuItem.belongsTo(FnbDish, { foreignKey: 'dishId', as: 'dish' })

FnbResidentOrder.belongsTo(Resident, { foreignKey: 'residentId', as: 'resident' })
FnbResidentOrder.belongsTo(PropertyUnit, { foreignKey: 'unitId', as: 'deliveryUnit' })
FnbResidentOrder.belongsTo(ResidentFamilyMember, { foreignKey: 'familyMemberId', as: 'familyMember' })
FnbResidentOrder.belongsTo(FnbResidentPackage, { foreignKey: 'residentPackageId', as: 'residentPackage' })
FnbResidentOrder.belongsTo(FnbPropertySpecialSlot, { foreignKey: 'specialMealSlotId', as: 'specialMealSlot' })
FnbResidentOrder.belongsTo(FnbGlobalMealSlot, { foreignKey: 'mealSlotId', as: 'globalMealSlot' })
// Orders store the property meal slot id in mealSlotId (the global link above matches only legacy rows)
FnbResidentOrder.belongsTo(FnbPropertyMealSlot, {
  foreignKey: 'mealSlotId',
  as: 'propertyMealSlot',
  constraints: false,
})
FnbResidentOrder.hasMany(FnbResidentOrderDetail, { foreignKey: 'orderId', as: 'details' })

FnbResidentOrderDetail.belongsTo(FnbResidentOrder, { foreignKey: 'orderId', as: 'order' })
FnbResidentOrderDetail.belongsTo(FnbDish, { foreignKey: 'dishId', as: 'dish' })
FnbResidentOrderDetail.belongsTo(FnbGlobalMealSlot, { foreignKey: 'mealSlotId', as: 'globalMealSlot' })
FnbResidentOrderDetail.belongsTo(FnbPropertySpecialSlot, { foreignKey: 'specialMealSlotId', as: 'specialMealSlot' })
FnbResidentOrderDetail.belongsTo(FnbPropertySpecialSlotDish, {
  foreignKey: 'specialMealSlotDishId',
  as: 'specialMealSlotDish',
})

FnbResidentOrder.hasOne(FnbFoodDelivery, { foreignKey: 'orderId', as: 'delivery' })
FnbResidentOrder.belongsTo(User, { foreignKey: 'assignedEmployeeId', as: 'assignedEmployee' })
FnbFoodDelivery.belongsTo(FnbResidentOrder, { foreignKey: 'orderId', as: 'order' })
FnbFoodDelivery.belongsTo(User, { foreignKey: 'employeeId', as: 'employee' })
FnbFoodDelivery.belongsTo(UserDetail, { foreignKey: 'employeeId', targetKey: 'userId', as: 'employeeDetail' })

// ── Ticket Management associations ─────────────────────────────────────────
TicketCategory.hasMany(TicketSubCategory, { foreignKey: 'categoryId', as: 'subCategories' })
TicketSubCategory.belongsTo(TicketCategory, { foreignKey: 'categoryId', as: 'category' })

Property.hasMany(Ticket, { foreignKey: 'locId', as: 'tickets' })
Ticket.belongsTo(Property, { foreignKey: 'locId', as: 'property' })

PropertyUnit.hasMany(Ticket, { foreignKey: 'unitId', as: 'tickets' })
Ticket.belongsTo(PropertyUnit, { foreignKey: 'unitId', as: 'unit' })

Resident.hasMany(Ticket, { foreignKey: 'residentId', as: 'tickets' })
Ticket.belongsTo(Resident, { foreignKey: 'residentId', as: 'resident' })

ResidentFamilyMember.hasMany(Ticket, { foreignKey: 'familyMemberId', as: 'tickets' })
Ticket.belongsTo(ResidentFamilyMember, { foreignKey: 'familyMemberId', as: 'familyMember' })

User.hasMany(Ticket, { foreignKey: 'raisedByUserId', as: 'raisedTickets' })
Ticket.belongsTo(User, { foreignKey: 'raisedByUserId', as: 'raisedByUser' })

User.hasMany(Ticket, { foreignKey: 'assignedToUserId', as: 'assignedTickets' })
Ticket.belongsTo(User, { foreignKey: 'assignedToUserId', as: 'assignedToUser' })

User.hasMany(Ticket, { foreignKey: 'approvedByUserId', as: 'approvedTickets' })
Ticket.belongsTo(User, { foreignKey: 'approvedByUserId', as: 'approvedByUser' })

Department.hasMany(Ticket, { foreignKey: 'departmentId', as: 'tickets' })
Ticket.belongsTo(Department, { foreignKey: 'departmentId', as: 'department' })

JobCategory.hasMany(Ticket, { foreignKey: 'jobCategoryId', as: 'tickets' })
Ticket.belongsTo(JobCategory, { foreignKey: 'jobCategoryId', as: 'jobCategory' })

TicketCategory.hasMany(Ticket, { foreignKey: 'categoryId', as: 'tickets' })
Ticket.belongsTo(TicketCategory, { foreignKey: 'categoryId', as: 'categoryObj' })

TicketSubCategory.hasMany(Ticket, { foreignKey: 'subCategoryId', as: 'tickets' })
Ticket.belongsTo(TicketSubCategory, { foreignKey: 'subCategoryId', as: 'subCategoryObj' })

AssetVendor.hasMany(Ticket, { foreignKey: 'vendorId', as: 'tickets' })
Ticket.belongsTo(AssetVendor, { foreignKey: 'vendorId', as: 'vendor' })

Asset.hasMany(Ticket, { foreignKey: 'assetId', as: 'tickets' })
Ticket.belongsTo(Asset, { foreignKey: 'assetId', as: 'asset' })

Ticket.hasMany(TicketActivityLog, { foreignKey: 'ticketId', as: 'activityLogs' })

// Resident feedback left after the work is complete — one per ticket.
Ticket.hasOne(TicketFeedback, { foreignKey: 'ticketId', as: 'feedback' })
TicketFeedback.belongsTo(Ticket, { foreignKey: 'ticketId', as: 'ticket' })
TicketFeedback.belongsTo(Resident, { foreignKey: 'residentId', as: 'resident' })
TicketFeedback.belongsTo(ResidentFamilyMember, { foreignKey: 'familyMemberId', as: 'familyMember' })
TicketActivityLog.belongsTo(Ticket, { foreignKey: 'ticketId', as: 'ticket' })
TicketActivityLog.belongsTo(User, { foreignKey: 'performedByUserId', as: 'performedByUser' })

Ticket.hasMany(TicketTatHistory, { foreignKey: 'ticketId', as: 'tatHistories' })
TicketTatHistory.belongsTo(Ticket, { foreignKey: 'ticketId', as: 'ticket' })
TicketTatHistory.belongsTo(User, { foreignKey: 'changedByUserId', as: 'changedByUser' })

// Ticket auto-assign: the toggle per property + department, and the log of offers.
TicketAutoAssignSetting.belongsTo(Property, { foreignKey: 'locationId', as: 'property' })
TicketAutoAssignSetting.belongsTo(Department, { foreignKey: 'departmentId', as: 'department' })
Ticket.hasMany(TicketAutoAssignAttempt, { foreignKey: 'ticketId', as: 'autoAssignAttempts' })
TicketAutoAssignAttempt.belongsTo(Ticket, { foreignKey: 'ticketId', as: 'ticket' })
TicketAutoAssignAttempt.belongsTo(User, { foreignKey: 'userId', as: 'user' })
Ticket.belongsTo(User, { foreignKey: 'offeredToUserId', as: 'offeredToUser' })

Ticket.belongsTo(User, { foreignKey: 'workStartedByUserId', as: 'workStartedByUser' })
Ticket.belongsTo(User, { foreignKey: 'completedByUserId', as: 'completedByUser' })
Ticket.belongsTo(User, { foreignKey: 'verifiedByUserId', as: 'verifiedByUser' })
Ticket.belongsTo(User, { foreignKey: 'closedByUserId', as: 'closedByUser' })

// ── Notifications (module-agnostic, in-app inbox) ──────────────────────────
NotificationEvent.hasMany(NotificationInbox, { foreignKey: 'eventId', as: 'recipients' })
NotificationInbox.belongsTo(NotificationEvent, { foreignKey: 'eventId', as: 'event' })

NotificationEvent.belongsTo(User, { foreignKey: 'actorUserId', as: 'actorUser' })
NotificationEvent.belongsTo(Resident, { foreignKey: 'actorResidentId', as: 'actorResident' })
NotificationEvent.belongsTo(ResidentFamilyMember, { foreignKey: 'actorFamilyMemberId', as: 'actorFamilyMember' })
NotificationEvent.belongsTo(Property, { foreignKey: 'locationId', as: 'location' })

NotificationInbox.belongsTo(User, { foreignKey: 'recipientUserId', as: 'recipientUser' })
NotificationInbox.belongsTo(Resident, { foreignKey: 'recipientResidentId', as: 'recipientResident' })
NotificationInbox.belongsTo(ResidentFamilyMember, {
  foreignKey: 'recipientFamilyMemberId',
  as: 'recipientFamilyMember',
})

User.hasMany(NotificationDeviceToken, { foreignKey: 'recipientUserId', as: 'notificationDeviceTokens' })
Resident.hasMany(NotificationDeviceToken, { foreignKey: 'recipientResidentId', as: 'notificationDeviceTokens' })
ResidentFamilyMember.hasMany(NotificationDeviceToken, {
  foreignKey: 'recipientFamilyMemberId',
  as: 'notificationDeviceTokens',
})

NotificationDeviceToken.belongsTo(User, { foreignKey: 'recipientUserId', as: 'recipientUser' })
NotificationDeviceToken.belongsTo(Resident, { foreignKey: 'recipientResidentId', as: 'recipientResident' })
NotificationDeviceToken.belongsTo(ResidentFamilyMember, {
  foreignKey: 'recipientFamilyMemberId',
  as: 'recipientFamilyMember',
})

// ── Doctor specializations ─────────────────────────────────────────────────
User.belongsToMany(Specialization, {
  through: DoctorSpecialization,
  foreignKey: 'userId',
  otherKey: 'specializationId',
  as: 'specializations',
})
Specialization.belongsToMany(User, {
  through: DoctorSpecialization,
  foreignKey: 'specializationId',
  otherKey: 'userId',
  as: 'doctors',
})
User.hasMany(DoctorSpecialization, { foreignKey: 'userId', as: 'doctorSpecializations' })
DoctorSpecialization.belongsTo(User, { foreignKey: 'userId', as: 'doctor' })
Specialization.hasMany(DoctorSpecialization, { foreignKey: 'specializationId', as: 'doctorLinks' })
DoctorSpecialization.belongsTo(Specialization, { foreignKey: 'specializationId', as: 'specialization' })

// ── Gate Management associations ───────────────────────────────────────────
Property.hasMany(GatePreapproved, { foreignKey: 'locId', as: 'gatePreapproveds' })
GatePreapproved.belongsTo(Property, { foreignKey: 'locId', as: 'property' })

PropertyUnit.hasMany(GatePreapproved, { foreignKey: 'unitId', as: 'gatePreapproveds' })
GatePreapproved.belongsTo(PropertyUnit, { foreignKey: 'unitId', as: 'unit' })

Resident.hasMany(GatePreapproved, { foreignKey: 'residentId', as: 'gatePreapproveds' })
GatePreapproved.belongsTo(Resident, { foreignKey: 'residentId', as: 'resident' })

Property.hasMany(GateEntry, { foreignKey: 'locId', as: 'gateEntries' })
GateEntry.belongsTo(Property, { foreignKey: 'locId', as: 'property' })

PropertyUnit.hasMany(GateEntry, { foreignKey: 'unitId', as: 'gateEntries' })
GateEntry.belongsTo(PropertyUnit, { foreignKey: 'unitId', as: 'unit' })

GatePreapproved.hasOne(GateEntry, { foreignKey: 'preapprovedId', as: 'entry' })
GateEntry.belongsTo(GatePreapproved, { foreignKey: 'preapprovedId', as: 'preapproved' })

GateEntry.belongsTo(User, { foreignKey: 'clockedInBy', as: 'clockedInByUser' })
GateEntry.belongsTo(User, { foreignKey: 'clockedOutBy', as: 'clockedOutByUser' })
GateEntry.belongsTo(User, { foreignKey: 'approvedBy', as: 'approvedByUser' })
// Who raised the entry: the guard for a walk-in (createdBy has no FK, hence constraints: false).
GateEntry.belongsTo(User, { foreignKey: 'createdBy', as: 'createdByUser', constraints: false })

GateEntry.hasMany(GateEntryItem, { foreignKey: 'entryId', as: 'items' })
GateEntryItem.belongsTo(GateEntry, { foreignKey: 'entryId', as: 'entry' })
// A pre-approval's createdBy is the resident or the family member who made it; this resolves the latter.
GatePreapproved.belongsTo(ResidentFamilyMember, {
  foreignKey: 'createdBy',
  as: 'createdByFamilyMember',
  constraints: false,
})
// ── Global Services associations ───────────────────────────────────────────
EventGlobalService.hasMany(EventGlobalServiceProperty, { foreignKey: 'globalServiceId', as: 'propertyServices' })
EventGlobalServiceProperty.belongsTo(EventGlobalService, { foreignKey: 'globalServiceId', as: 'globalService' })
EventGlobalServiceProperty.belongsTo(Property, { foreignKey: 'locId', as: 'property' })

// ── Events Management associations ─────────────────────────────────────────
Property.hasMany(EventVenue, { foreignKey: 'locationId', as: 'venues' })
EventVenue.belongsTo(Property, { foreignKey: 'locationId', as: 'location' })

EventVenue.hasMany(Event, { foreignKey: 'venueId', as: 'events' })
Event.belongsTo(EventVenue, { foreignKey: 'venueId', as: 'venue' })

Property.hasMany(Event, { foreignKey: 'locationId', as: 'events' })
Event.belongsTo(Property, { foreignKey: 'locationId', as: 'location' })

Event.hasMany(EventRegistration, { foreignKey: 'eventId', as: 'registrations' })
EventRegistration.belongsTo(Event, { foreignKey: 'eventId', as: 'event' })
EventRegistration.belongsTo(User, { foreignKey: 'attendanceMarkedBy', as: 'attendanceMarker' })

Resident.hasMany(EventRegistration, { foreignKey: 'residentId', as: 'eventRegistrations' })
EventRegistration.belongsTo(Resident, { foreignKey: 'residentId', as: 'resident' })
EventRegistration.belongsTo(ResidentFamilyMember, { foreignKey: 'familyMemberId', as: 'familyMember' })
EventRegistration.hasMany(EventAttendee, { foreignKey: 'registrationId', as: 'attendees' })
EventAttendee.belongsTo(EventRegistration, { foreignKey: 'registrationId', as: 'registration' })
EventAttendee.belongsTo(ResidentFamilyMember, { foreignKey: 'familyMemberId', as: 'familyMember' })
EventAttendee.belongsTo(User, { foreignKey: 'markedBy', as: 'marker' })

// ── F&B Food Attendance Associations ───────────────────────────────────────
FnbFoodAttendance.belongsTo(Property, { foreignKey: 'locId', as: 'property' })
FnbFoodAttendance.belongsTo(PropertyUnit, { foreignKey: 'unitId', as: 'unit' })
FnbFoodAttendance.belongsTo(Resident, { foreignKey: 'residentId', as: 'resident' })
FnbFoodAttendance.belongsTo(ResidentFamilyMember, { foreignKey: 'familyMemberId', as: 'familyMember' })
FnbFoodAttendance.belongsTo(FnbPropertyMealSlot, { foreignKey: 'mealSlotId', as: 'mealSlot' })
FnbFoodAttendance.belongsTo(User, { foreignKey: 'createdBy', as: 'creator' })

FnbPropertyMealSlot.hasMany(FnbFoodAttendance, { foreignKey: 'mealSlotId', as: 'foodAttendances' })
Resident.hasMany(FnbFoodAttendance, { foreignKey: 'residentId', as: 'foodAttendances' })
ResidentFamilyMember.hasMany(FnbFoodAttendance, { foreignKey: 'familyMemberId', as: 'foodAttendances' })

EventVenue.hasMany(EventRequest, { foreignKey: 'venueId', as: 'eventRequests' })
EventRequest.belongsTo(EventVenue, { foreignKey: 'venueId', as: 'venue' })

Resident.hasMany(EventRequest, { foreignKey: 'residentId', as: 'eventRequests' })
EventRequest.belongsTo(Resident, { foreignKey: 'residentId', as: 'resident' })

Property.hasMany(EventRequest, { foreignKey: 'locationId', as: 'eventRequests' })
EventRequest.belongsTo(Property, { foreignKey: 'locationId', as: 'location' })

Event.hasMany(EventRequest, { foreignKey: 'confirmedEventId', as: 'confirmedFromRequests' })
EventRequest.belongsTo(Event, { foreignKey: 'confirmedEventId', as: 'confirmedEvent' })

// ── Shift & Roster associations ────────────────────────────────────────────
Property.hasMany(Shift, { foreignKey: 'locationId', as: 'shifts' })
Shift.belongsTo(Property, { foreignKey: 'locationId', as: 'location' })

Shift.hasMany(ShiftAssignment, { foreignKey: 'shiftId', as: 'assignments' })
ShiftAssignment.belongsTo(Shift, { foreignKey: 'shiftId', as: 'shift' })
ShiftAssignment.belongsTo(User, { foreignKey: 'employeeId', as: 'employee' })
User.hasMany(ShiftAssignment, { foreignKey: 'employeeId', as: 'shiftAssignments' })
ShiftAssignment.belongsTo(Property, { foreignKey: 'locationId', as: 'location' })
ShiftAssignment.belongsTo(ShiftArea, { foreignKey: 'areaId', as: 'area' })
ShiftAssignment.belongsTo(PropertyUnit, { foreignKey: 'unitId', as: 'unit' })
ShiftAssignment.belongsTo(PropertyBlock, { foreignKey: 'blockId', as: 'block' })
ShiftAssignment.belongsTo(PropertyFloor, { foreignKey: 'floorId', as: 'floor' })
ShiftAssignment.belongsTo(Amenity, { foreignKey: 'amenityId', as: 'amenity' })
// The role a shift is for; null = all of the person's roles at that property.
ShiftAssignment.belongsTo(UserLocation, { foreignKey: 'userLocationId', as: 'userLocation' })
UserLocation.hasMany(ShiftAssignment, { foreignKey: 'userLocationId', as: 'shiftAssignments' })
PropertyUnit.hasMany(ShiftAssignment, { foreignKey: 'unitId', as: 'employeeShiftAssignments' })
PropertyBlock.hasMany(ShiftAssignment, { foreignKey: 'blockId', as: 'employeeShiftAssignments' })
PropertyFloor.hasMany(ShiftAssignment, { foreignKey: 'floorId', as: 'employeeShiftAssignments' })
Amenity.hasMany(ShiftAssignment, { foreignKey: 'amenityId', as: 'employeeShiftAssignments' })

ShiftAssignment.hasMany(ShiftDate, {
  foreignKey: 'employeeShiftAssignmentId',
  as: 'dates',
})
ShiftDate.belongsTo(ShiftAssignment, {
  foreignKey: 'employeeShiftAssignmentId',
  as: 'shiftAssignment',
})
ShiftDate.belongsTo(User, { foreignKey: 'coveredByEmployeeId', as: 'coveringEmployee' })
ShiftDate.belongsTo(User, { foreignKey: 'markedBy', as: 'markedByUser' })
ShiftDate.belongsTo(Property, { foreignKey: 'locationId', as: 'location' })
ShiftDate.belongsTo(ShiftArea, { foreignKey: 'areaId', as: 'area' })

ShiftDate.hasMany(ShiftResidentPool, { foreignKey: 'shiftEmployeeDateId', as: 'residentPool' })
ShiftResidentPool.belongsTo(ShiftDate, {
  foreignKey: 'shiftEmployeeDateId',
  as: 'shiftEmployeeDate',
})
ShiftResidentPool.belongsTo(PropertyUnit, { foreignKey: 'unitId', as: 'unit' })
PropertyUnit.hasMany(ShiftResidentPool, { foreignKey: 'unitId', as: 'shiftResidentPools' })
ShiftResidentPool.belongsTo(Property, { foreignKey: 'locationId', as: 'location' })

// Housekeeping task completions (L3 staff evidence against roster days)
ShiftDate.hasOne(HousekeepingTaskCompletion, { foreignKey: 'shiftDateId', as: 'housekeepingCompletion' })
HousekeepingTaskCompletion.belongsTo(ShiftDate, { foreignKey: 'shiftDateId', as: 'shiftDate' })
HousekeepingTaskCompletion.belongsTo(User, { foreignKey: 'employeeId', as: 'employee' })
HousekeepingTaskCompletion.belongsTo(Property, { foreignKey: 'locationId', as: 'location' })
User.hasMany(HousekeepingTaskCompletion, { foreignKey: 'employeeId', as: 'housekeepingCompletions' })

// Doctor appointments (visiting-doctor shift day bookings)
ShiftDate.hasMany(DoctorAppointment, { foreignKey: 'shiftEmployeeDateId', as: 'appointments' })
DoctorAppointment.belongsTo(ShiftDate, { foreignKey: 'shiftEmployeeDateId', as: 'shiftEmployeeDate' })
Resident.hasMany(DoctorAppointment, { foreignKey: 'residentId', as: 'doctorAppointments' })
DoctorAppointment.belongsTo(Resident, { foreignKey: 'residentId', as: 'resident' })
ResidentFamilyMember.hasMany(DoctorAppointment, { foreignKey: 'familyMemberId', as: 'doctorAppointments' })
DoctorAppointment.belongsTo(ResidentFamilyMember, { foreignKey: 'familyMemberId', as: 'familyMember' })
User.hasMany(DoctorAppointment, { foreignKey: 'doctorId', as: 'doctorAppointments' })
DoctorAppointment.belongsTo(User, { foreignKey: 'doctorId', as: 'doctor' })
Property.hasMany(DoctorAppointment, { foreignKey: 'locationId', as: 'doctorAppointments' })
DoctorAppointment.belongsTo(Property, { foreignKey: 'locationId', as: 'location' })

Property.hasMany(ShiftSetting, { foreignKey: 'locationId', as: 'shiftSettings' })
ShiftSetting.belongsTo(Property, { foreignKey: 'locationId', as: 'location' })
Property.hasMany(ShiftRolePolicy, { foreignKey: 'locationId', as: 'shiftRolePolicies' })
ShiftRolePolicy.belongsTo(Property, { foreignKey: 'locationId', as: 'location' })

Property.hasMany(ShiftArea, { foreignKey: 'locationId', as: 'shiftAreas' })
ShiftArea.belongsTo(Property, { foreignKey: 'locationId', as: 'property' })
// ── Flat Billing Associations ──────────────────────────────────────────────────
PropertyUnit.hasMany(Invoice, { foreignKey: 'unitId', as: 'invoices' })
Invoice.belongsTo(PropertyUnit, { foreignKey: 'unitId', as: 'unit' })
Invoice.belongsTo(Resident, { foreignKey: 'billToResidentId', as: 'billToResident' })

Invoice.hasMany(ServicesInvoice, { foreignKey: 'invoiceId', as: 'services' })
ServicesInvoice.belongsTo(Invoice, { foreignKey: 'invoiceId', as: 'invoice' })
ServicesInvoice.belongsTo(Resident, { foreignKey: 'residentId', as: 'resident' })
ServicesInvoice.belongsTo(PropertyUnit, { foreignKey: 'fromUnitId', as: 'fromUnit' })

Invoice.hasMany(MiscellaneousBilling, { foreignKey: 'invoiceId', as: 'miscellaneousItems' })
MiscellaneousBilling.belongsTo(Invoice, { foreignKey: 'invoiceId', as: 'invoice' })

PropertyUnit.hasMany(UnitMiscellaneousItem, { foreignKey: 'unitId', as: 'miscellaneousItems' })
UnitMiscellaneousItem.belongsTo(PropertyUnit, { foreignKey: 'unitId', as: 'unit' })
UnitMiscellaneousItem.belongsTo(Resident, { foreignKey: 'residentId', as: 'resident' })
Resident.hasMany(ResidentUnitMove, { foreignKey: 'residentId', as: 'unitMoves' })
ResidentUnitMove.belongsTo(Resident, { foreignKey: 'residentId', as: 'resident' })
ResidentUnitMove.belongsTo(PropertyUnit, { foreignKey: 'fromUnitId', as: 'fromUnit' })
ResidentUnitMove.belongsTo(PropertyUnit, { foreignKey: 'toUnitId', as: 'toUnit' })

Invoice.hasMany(Receipt, { foreignKey: 'invoiceId', as: 'receipts' })
Receipt.belongsTo(Invoice, { foreignKey: 'invoiceId', as: 'invoice' })
Receipt.belongsTo(User, { foreignKey: 'handedOverTo', as: 'handedOverToUser' })

Invoice.hasMany(InvoiceDocument, { foreignKey: 'invoiceId', as: 'documents' })
InvoiceDocument.belongsTo(Invoice, { foreignKey: 'invoiceId', as: 'invoice' })

Invoice.hasMany(CarriedForwardInvoice, { foreignKey: 'targetInvoiceId', as: 'carriedForwardFrom' })
Invoice.hasOne(CarriedForwardInvoice, { foreignKey: 'sourceInvoiceId', as: 'carriedForwardTo' })
CarriedForwardInvoice.belongsTo(Invoice, { foreignKey: 'targetInvoiceId', as: 'targetInvoice' })
CarriedForwardInvoice.belongsTo(Invoice, { foreignKey: 'sourceInvoiceId', as: 'sourceInvoice' })

Receipt.hasMany(ReceiptAllocation, { foreignKey: 'receiptId', as: 'allocations' })
ReceiptAllocation.belongsTo(Receipt, { foreignKey: 'receiptId', as: 'receipt' })
Invoice.hasMany(ReceiptAllocation, { foreignKey: 'invoiceId', as: 'allocations' })
ReceiptAllocation.belongsTo(Invoice, { foreignKey: 'invoiceId', as: 'invoice' })

// ── Care Tasks associations ──────────────────────────────────────────────────
Property.hasMany(CareTask, { foreignKey: 'propertyId', as: 'careTasks' })
CareTask.belongsTo(Property, { foreignKey: 'propertyId', as: 'property' })

// ── Packages associations ────────────────────────────────────────────────────
Property.hasMany(Package, { foreignKey: 'propertyId', as: 'packages' })
Package.belongsTo(Property, { foreignKey: 'propertyId', as: 'property' })

// ── Care Package Features Map associations ──────────────────────────────────
Package.belongsToMany(CareTask, {
  through: CarePackageFeaturesMap,
  as: 'features',
  foreignKey: 'carePackageId',
  otherKey: 'featureId',
})
CareTask.belongsToMany(Package, {
  through: CarePackageFeaturesMap,
  as: 'packages',
  foreignKey: 'featureId',
  otherKey: 'carePackageId',
})

Package.hasMany(CarePackageFeaturesMap, {
  foreignKey: 'carePackageId',
  as: 'featureMaps',
})
Package.hasMany(CarePackageFeaturesMap, {
  foreignKey: 'carePackageId',
  as: 'featureMappings',
})
CarePackageFeaturesMap.belongsTo(Package, {
  foreignKey: 'carePackageId',
  as: 'carePackage',
})

CareTask.hasMany(CarePackageFeaturesMap, {
  foreignKey: 'featureId',
  as: 'packageMaps',
})
CarePackageFeaturesMap.belongsTo(CareTask, {
  foreignKey: 'featureId',
  as: 'feature',
})

// ── Package Subscription associations ─────────────────────────────────────────
Resident.belongsTo(Package, { foreignKey: 'carePackageId', as: 'carePackage' })
Package.hasMany(Resident, { foreignKey: 'carePackageId', as: 'residents' })

Resident.hasMany(PackageSubscription, { foreignKey: 'residentId', as: 'packageSubscriptions' })
PackageSubscription.belongsTo(Resident, { foreignKey: 'residentId', as: 'resident' })

Package.hasMany(PackageSubscription, { foreignKey: 'carePackageId', as: 'packageSubscriptions' })
PackageSubscription.belongsTo(Package, { foreignKey: 'carePackageId', as: 'carePackage' })

Property.hasMany(PackageSubscription, { foreignKey: 'propertyId', as: 'packageSubscriptions' })
PackageSubscription.belongsTo(Property, { foreignKey: 'propertyId', as: 'property' })

PackageSubscription.hasMany(PackageSubscriptionFeature, {
  foreignKey: 'packageSubscriptionId',
  as: 'packageSubscriptionFeatures',
})
PackageSubscription.hasMany(PackageSubscriptionFeature, {
  foreignKey: 'packageSubscriptionId',
  as: 'features',
})
PackageSubscriptionFeature.belongsTo(PackageSubscription, {
  foreignKey: 'packageSubscriptionId',
  as: 'subscription',
})

CareTask.hasMany(PackageSubscriptionFeature, {
  foreignKey: 'featureId',
  as: 'packageSubscriptionFeatures',
})
PackageSubscriptionFeature.belongsTo(CareTask, {
  foreignKey: 'featureId',
  as: 'feature',
})

// ── Additional Task Charges associations ──────────────────────────────────────
Resident.hasMany(AdditionalTaskCharge, { foreignKey: 'residentId', as: 'additionalTaskCharges' })
AdditionalTaskCharge.belongsTo(Resident, { foreignKey: 'residentId', as: 'resident' })

CareTask.hasMany(AdditionalTaskCharge, { foreignKey: 'featureId', as: 'additionalTaskCharges' })
AdditionalTaskCharge.belongsTo(CareTask, { foreignKey: 'featureId', as: 'feature' })

User.hasMany(AdditionalTaskCharge, { foreignKey: 'nurseId', as: 'nurseAdditionalTaskCharges' })
AdditionalTaskCharge.belongsTo(User, { foreignKey: 'nurseId', as: 'nurse' })

// ── Care Task Assignments associations ─────────────────────────────────────────
Resident.hasMany(CareTaskAssignment, { foreignKey: 'residentId', as: 'careTaskAssignments' })
CareTaskAssignment.belongsTo(Resident, { foreignKey: 'residentId', as: 'resident' })

CareTask.hasMany(CareTaskAssignment, { foreignKey: 'taskId', as: 'assignments' })
CareTaskAssignment.belongsTo(CareTask, { foreignKey: 'taskId', as: 'task' })

Property.hasMany(CareTaskAssignment, { foreignKey: 'propertyId', as: 'careTaskAssignments' })
CareTaskAssignment.belongsTo(Property, { foreignKey: 'propertyId', as: 'property' })

User.hasMany(CareTaskAssignment, { foreignKey: 'nurseId', as: 'assignedCareTasks' })
CareTaskAssignment.belongsTo(User, { foreignKey: 'nurseId', as: 'nurse' })

User.hasMany(CareTaskAssignment, { foreignKey: 'completedBy', as: 'completedCareTasks' })
CareTaskAssignment.belongsTo(User, { foreignKey: 'completedBy', as: 'completedByUser' })

User.hasMany(CareTaskAssignment, { foreignKey: 'stoppedBy', as: 'stoppedCareTasks' })
CareTaskAssignment.belongsTo(User, { foreignKey: 'stoppedBy', as: 'stoppedByUser' })

CareTaskAssignment.hasMany(AdditionalTaskCharge, { foreignKey: 'taskAssignmentId', as: 'charges' })
AdditionalTaskCharge.belongsTo(CareTaskAssignment, { foreignKey: 'taskAssignmentId', as: 'taskAssignment' })

// A care package (and the tasks / charges made from it) can belong to a family member.
PackageSubscription.belongsTo(ResidentFamilyMember, { foreignKey: 'familyMemberId', as: 'familyMember' })
CareTaskAssignment.belongsTo(ResidentFamilyMember, { foreignKey: 'familyMemberId', as: 'familyMember' })
AdditionalTaskCharge.belongsTo(ResidentFamilyMember, { foreignKey: 'familyMemberId', as: 'familyMember' })
ResidentCareTaskCompletion.belongsTo(ResidentFamilyMember, { foreignKey: 'familyMemberId', as: 'familyMember' })

// Clinical records are about the resident (familyMemberId null) or one family member of the household.
ResidentAllergy.belongsTo(ResidentFamilyMember, { foreignKey: 'familyMemberId', as: 'familyMember' })
ResidentCareTeam.belongsTo(ResidentFamilyMember, { foreignKey: 'familyMemberId', as: 'familyMember' })
ResidentConditionLog.belongsTo(ResidentFamilyMember, { foreignKey: 'familyMemberId', as: 'familyMember' })
ResidentDocument.belongsTo(ResidentFamilyMember, { foreignKey: 'familyMemberId', as: 'familyMember' })
ResidentFluidBalance.belongsTo(ResidentFamilyMember, { foreignKey: 'familyMemberId', as: 'familyMember' })
ResidentIncident.belongsTo(ResidentFamilyMember, { foreignKey: 'familyMemberId', as: 'familyMember' })
ResidentInsulin.belongsTo(ResidentFamilyMember, { foreignKey: 'familyMemberId', as: 'familyMember' })
ResidentLabReport.belongsTo(ResidentFamilyMember, { foreignKey: 'familyMemberId', as: 'familyMember' })
ResidentMedicationAdministration.belongsTo(ResidentFamilyMember, { foreignKey: 'familyMemberId', as: 'familyMember' })
ResidentMedication.belongsTo(ResidentFamilyMember, { foreignKey: 'familyMemberId', as: 'familyMember' })
ResidentVital.belongsTo(ResidentFamilyMember, { foreignKey: 'familyMemberId', as: 'familyMember' })

PackageSubscription.hasMany(CareTaskAssignment, { foreignKey: 'packageSubscriptionId', as: 'careTaskAssignments' })
CareTaskAssignment.belongsTo(PackageSubscription, { foreignKey: 'packageSubscriptionId', as: 'packageSubscription' })

Package.hasMany(CareTaskAssignment, { foreignKey: 'carePackageId', as: 'careTaskAssignments' })
CareTaskAssignment.belongsTo(Package, { foreignKey: 'carePackageId', as: 'carePackage' })

// ── Resident Care Task Completion associations ─────────────────────────────────
CareTaskAssignment.hasMany(ResidentCareTaskCompletion, {
  foreignKey: 'residentCareTaskAssignmentId',
  as: 'completions',
})
ResidentCareTaskCompletion.belongsTo(CareTaskAssignment, {
  foreignKey: 'residentCareTaskAssignmentId',
  as: 'assignment',
})

Resident.hasMany(ResidentCareTaskCompletion, { foreignKey: 'residentId', as: 'careTaskCompletions' })
ResidentCareTaskCompletion.belongsTo(Resident, { foreignKey: 'residentId', as: 'resident' })

CareTask.hasMany(ResidentCareTaskCompletion, { foreignKey: 'taskId', as: 'completions' })
ResidentCareTaskCompletion.belongsTo(CareTask, { foreignKey: 'taskId', as: 'task' })

Property.hasMany(ResidentCareTaskCompletion, { foreignKey: 'propertyId', as: 'careTaskCompletions' })
ResidentCareTaskCompletion.belongsTo(Property, { foreignKey: 'propertyId', as: 'property' })

User.hasMany(ResidentCareTaskCompletion, { foreignKey: 'completedBy', as: 'completedCareTaskRecords' })
ResidentCareTaskCompletion.belongsTo(User, { foreignKey: 'completedBy', as: 'completedByUser' })

// ── Inventory Stock Transactions & Billing ─────────────────────────────────────
InventoryStockTransaction.hasMany(InventoryStockTransactionLine, {
  foreignKey: 'transactionId',
  as: 'lines',
})
InventoryStockTransactionLine.belongsTo(InventoryStockTransaction, {
  foreignKey: 'transactionId',
  as: 'transaction',
})

Resident.hasMany(InventoryStockTransaction, {
  foreignKey: 'residentId',
  as: 'inventoryTransactions',
})
InventoryStockTransaction.belongsTo(Resident, {
  foreignKey: 'residentId',
  as: 'resident',
})

export {
  GuestMaster,
  BaseModel,
  baseModelColumns,
  type BaseAttributes,
  type BaseCreationAttributes,
  Company,
  CompanyCustomField,
  Property,
  Amenity,
  PropertyAmenity,
  AmenitySlotConfig,
  AmenitySlotBooking,
  AmenitySlotBlock,
  StaffAmenityAssignment,
  AmenityArrivalLog,
  MedicalTicket,
  MedicalTicketLog,
  PropertyBlock,
  PropertyEntity,
  PropertyFloor,
  PropertyUnit,
  User,
  PlatformSwitchToken,
  UserDetail,
  Department,
  JobCategory,
  Designation,
  Role,
  UserLocation,
  Resource,
  UserLocationPermission,
  Resident,
  ResidentFamilyMember,
  AssetCategory,
  AssetCategoryLocation,
  AssetVendor,
  AssetVendorCustomField,
  AssetVendorLocation,
  AssetItem,
  AssetItemLocation,
  Asset,
  AssetAssignment,
  AssetServiceLog,
  AssetWarranty,
  AssetCalibration,
  AssetComplianceInspection,
  AssetComplianceCertification,
  AssetComplianceTraining,
  AssetItemRequest,
  AssetItemRequestAsset,
  AssetServiceLogAsset,
  AssetStatusLog,
  FnbGlobalPackage,
  FnbPropertyPackage,
  FnbResidentPackage,
  FnbDish,
  FnbPropertyDish,
  FnbMenu,
  FnbMenuItem,
  FnbResidentOrder,
  TicketCategory,
  TicketSubCategory,
  Ticket,
  TicketActivityLog,
  TicketFeedback,
  TicketTatHistory,
  TicketAutoAssignSetting,
  TicketAutoAssignAttempt,
  NotificationEvent,
  NotificationInbox,
  NotificationDeviceToken,
  AiInteractionLog,
  type AiInteractionLogAttributes,
  type AiInteractionLogCreationAttributes,
  Specialization,
  DoctorSpecialization,
  GatePreapproved,
  GateEntry,
  GateEntryItem,
  FnbResidentOrderDetail,
  FnbFoodDelivery,
  FnbGlobalMealSlot,
  FnbPropertyMealSlot,
  FnbGlobalSpecialSlot,
  FnbPropertySpecialSlot,
  FnbPropertySpecialSlotDish,
  EventVenue,
  Event,
  EventRegistration,
  EventAttendee,
  EventRequest,
  EventGlobalService,
  EventGlobalServiceProperty,
  Shift,
  ShiftV2,
  ShiftAssignment,
  EmployeeShiftAssignmentV2,
  ShiftDate,
  ShiftEmployeeDate,
  HousekeepingTaskCompletion,
  type HousekeepingTaskCompletionAttributes,
  type HousekeepingTaskCompletionCreationAttributes,
  type HousekeepingTaskStatus,
  type HousekeepingTaskAttachments,
  type HousekeepingPhotoAttachment,
  DoctorAppointment,
  ShiftResidentPool,
  ShiftSetting,
  RosterSetting,
  CompanyDashboardSetting,
  ShiftRolePolicy,
  RosterRolePolicy,
  ShiftArea,
  RosterArea,
  FnbFoodAttendance,
  // ── Flat Billing ───────────────────────────────────────────────────────────
  Invoice,
  ServicesInvoice,
  MiscellaneousBilling,
  UnitMiscellaneousItem,
  ResidentUnitMove,
  Receipt,
  InvoiceDocument,
  CarriedForwardInvoice,
  ReceiptAllocation,
  // ── Care Tasks & Medical Module ───────────────────────────────────────────
  CareTask,
  type CareTaskAttributes,
  type CareTaskCreationAttributes,
  type BillingType,
  Package,
  type PackageAttributes,
  type PackageCreationAttributes,
  type PackageDuration,
  type PackageTaskItem,
  PackageSubscription,
  type PackageSubscriptionAttributes,
  type PackageSubscriptionCreationAttributes,
  SubscriptionStatus,
  PackageSubscriptionFeature,
  type PackageSubscriptionFeatureAttributes,
  type PackageSubscriptionFeatureCreationAttributes,
  AdditionalTaskCharge,
  type AdditionalTaskChargeAttributes,
  type AdditionalTaskChargeCreationAttributes,
  CarePackageFeaturesMap,
  type CarePackageFeaturesMapAttributes,
  type CarePackageFeaturesMapCreationAttributes,
  CareTaskAssignment,
  type CareTaskAssignmentAttributes,
  type CareTaskAssignmentCreationAttributes,
  type AssignmentSource,
  type AssignmentStatus,
  ResidentCareTaskCompletion,
  type ResidentCareTaskCompletionAttributes,
  type ResidentCareTaskCompletionCreationAttributes,
  type CompletionStatus,
  ResidentCareTeam,
  type ResidentCareTeamAttributes,
  type ResidentCareTeamCreationAttributes,
  type CareTeamRole,
  ResidentAllergy,
  type ResidentAllergyAttributes,
  type ResidentAllergyCreationAttributes,
  ResidentVital,
  type ResidentVitalAttributes,
  type ResidentVitalCreationAttributes,
  Consultant,
  type ConsultantAttributes,
  type ConsultantCreationAttributes,
  type ConsultantAllergyEntry,
  type ConsultantVitalEntry,
  type ConsultantMedicationEntry,
  type ConsultantInsulinEntry,
  ResidentMedication,
  type ResidentMedicationAttributes,
  type ResidentMedicationCreationAttributes,
  type MedicationTiming,
  type MedicationTimeOfDay,
  ResidentInsulin,
  type ResidentInsulinAttributes,
  type ResidentInsulinCreationAttributes,
  VitalSetting,
  type VitalSettingAttributes,
  type VitalSettingCreationAttributes,
  type VitalInputType,
  VITAL_INPUT_TYPES,
  LabTestSetting,
  type LabTestSettingAttributes,
  type LabTestSettingCreationAttributes,
  ResidentLabReport,
  type ResidentLabReportAttributes,
  type ResidentLabReportCreationAttributes,
  type LabReportSeverity,
  LAB_REPORT_SEVERITIES,
  ResidentDocument,
  type ResidentDocumentAttributes,
  type ResidentDocumentCreationAttributes,
  ResidentGuardian,
  type ResidentGuardianAttributes,
  type ResidentGuardianCreationAttributes,
  ResidentConditionLog,
  type ResidentConditionLogAttributes,
  type ResidentConditionLogCreationAttributes,
  ResidentFluidBalance,
  type ResidentFluidBalanceAttributes,
  type ResidentFluidBalanceCreationAttributes,
  ResidentHandoffNote,
  type ResidentHandoffNoteAttributes,
  type ResidentHandoffNoteCreationAttributes,
  ResidentInOutLog,
  type ResidentInOutLogAttributes,
  type ResidentInOutLogCreationAttributes,
  ResidentServicePause,
  type ResidentServicePauseAttributes,
  type ResidentServicePauseCreationAttributes,
  ResidentHospitalization,
  type ResidentHospitalizationAttributes,
  type ResidentHospitalizationCreationAttributes,
  ResidentHospitalizationCaregiver,
  type ResidentHospitalizationCaregiverAttributes,
  type ResidentHospitalizationCaregiverCreationAttributes,
  ResidentIncident,
  type ResidentIncidentAttributes,
  type ResidentIncidentCreationAttributes,
  IncidentSopStep,
  type IncidentSopStepAttributes,
  type IncidentSopStepCreationAttributes,
  ResidentIncidentSopStep,
  type ResidentIncidentSopStepAttributes,
  type ResidentIncidentSopStepCreationAttributes,
  ResidentMedicationAdministration,
  type ResidentMedicationAdministrationAttributes,
  type ResidentMedicationAdministrationCreationAttributes,
}

InventoryItem.belongsTo(InventoryCategory, { foreignKey: 'categoryId', as: 'category' })
InventoryCategoryLocation.belongsTo(InventoryCategory, { foreignKey: 'categoryId', as: 'category' })
InventoryCategoryLocation.belongsTo(Property, { foreignKey: 'locationId', as: 'location' })
InventoryVendorLocation.belongsTo(InventoryVendor, { foreignKey: 'vendorId', as: 'vendor' })
InventoryVendorLocation.belongsTo(Property, { foreignKey: 'locationId', as: 'location' })
InventoryItemLocation.belongsTo(InventoryItem, { foreignKey: 'itemId', as: 'item' })
InventoryItemLocation.belongsTo(Property, { foreignKey: 'locationId', as: 'location' })
InventoryItemVendor.belongsTo(InventoryItem, { foreignKey: 'itemId', as: 'item' })
InventoryItemVendor.belongsTo(InventoryVendor, { foreignKey: 'vendorId', as: 'vendor' })
InventoryItemVendor.belongsTo(Property, { foreignKey: 'locationId', as: 'location' })
InventoryFieldDefinition.belongsTo(InventoryCategory, { foreignKey: 'categoryId', as: 'category' })
InventoryFieldValue.belongsTo(InventoryItem, { foreignKey: 'itemId', as: 'item' })
InventoryFieldValue.belongsTo(InventoryFieldDefinition, { foreignKey: 'fieldDefinitionId', as: 'definition' })
export {
  InventoryCategory,
  InventoryVendor,
  InventoryItem,
  InventoryCategoryLocation,
  InventoryVendorLocation,
  InventoryItemLocation,
  InventoryItemVendor,
  InventoryFieldDefinition,
  InventoryFieldValue,
}

export {
  InventoryStock,
  InventoryPurchaseOrder,
  InventoryPurchaseOrderLine,
  InventoryStockTransaction,
  InventoryStockTransactionLine,
}

// ── Feedback & Advertisements ────────────────────────────────────────────────
Property.hasMany(Advertisement, { foreignKey: 'locationId', as: 'advertisements' })
Advertisement.belongsTo(Property, { foreignKey: 'locationId', as: 'location' })
Property.hasMany(FeedbackForm, { foreignKey: 'locationId', as: 'feedbackForms' })
FeedbackForm.belongsTo(Property, { foreignKey: 'locationId', as: 'location' })
FeedbackForm.hasMany(FeedbackQuestion, { foreignKey: 'formId', as: 'questions' })
FeedbackQuestion.belongsTo(FeedbackForm, { foreignKey: 'formId', as: 'form' })
FeedbackForm.hasMany(FeedbackFormRecipient, { foreignKey: 'formId', as: 'recipients' })
FeedbackFormRecipient.belongsTo(FeedbackForm, { foreignKey: 'formId', as: 'form' })
FeedbackFormRecipient.belongsTo(Resident, { foreignKey: 'residentId', as: 'resident' })
FeedbackFormRecipient.belongsTo(User, { foreignKey: 'userId', as: 'user' })
FeedbackFormRecipient.hasMany(FeedbackAnswer, { foreignKey: 'recipientId', as: 'answers' })
FeedbackAnswer.belongsTo(FeedbackFormRecipient, { foreignKey: 'recipientId', as: 'recipient' })
FeedbackAnswer.belongsTo(FeedbackQuestion, { foreignKey: 'questionId', as: 'question' })

export { Advertisement, FeedbackForm, FeedbackQuestion, FeedbackFormRecipient, FeedbackAnswer }

// ── Petty cash (Department Budget & Expense) ─────────────────────────────────
Property.hasMany(PettyCashCategory, { foreignKey: 'locationId', as: 'pettyCashCategories' })
PettyCashCategory.belongsTo(Property, { foreignKey: 'locationId', as: 'location' })
Property.hasMany(PettyCash, { foreignKey: 'locationId', as: 'pettyCashEntries' })
PettyCash.belongsTo(Property, { foreignKey: 'locationId', as: 'location' })
PettyCashCategory.hasMany(PettyCash, { foreignKey: 'categoryId', as: 'entries' })
PettyCash.belongsTo(PettyCashCategory, { foreignKey: 'categoryId', as: 'categoryMaster' })
Department.hasMany(PettyCashCategory, { foreignKey: 'departmentId', as: 'pettyCashCategories' })
PettyCashCategory.belongsTo(Department, { foreignKey: 'departmentId', as: 'department' })
Department.hasMany(PettyCash, { foreignKey: 'departmentId', as: 'pettyCashEntries' })
PettyCash.belongsTo(Department, { foreignKey: 'departmentId', as: 'department' })
PettyCash.belongsTo(InventoryVendor, { foreignKey: 'supplierId', as: 'supplier', constraints: false })
PettyCash.belongsTo(InventoryPurchaseOrder, { foreignKey: 'poId', as: 'purchaseOrder', constraints: false })
PettyCash.belongsTo(Resident, { foreignKey: 'residentId', as: 'resident', constraints: false })
PettyCash.belongsTo(User, { foreignKey: 'createdBy', as: 'createdByUser', constraints: false })
PettyCash.belongsTo(User, { foreignKey: 'deletedBy', as: 'deletedByUser', constraints: false })

export { PettyCash, PettyCashCategory }

// Department budgets and expense approvals
Department.hasMany(DepartmentBudget, { foreignKey: 'departmentId', as: 'budgets' })
DepartmentBudget.belongsTo(Department, { foreignKey: 'departmentId', as: 'department' })
Property.hasMany(DepartmentBudget, { foreignKey: 'locationId', as: 'departmentBudgets' })
DepartmentBudget.belongsTo(Property, { foreignKey: 'locationId', as: 'location' })
ExpenseApprovalRequest.belongsTo(Department, { foreignKey: 'departmentId', as: 'department' })
ExpenseApprovalRequest.belongsTo(Property, { foreignKey: 'locationId', as: 'location' })
ExpenseApprovalRequest.belongsTo(User, { foreignKey: 'requestedBy', as: 'requester', constraints: false })
ExpenseApprovalRequest.belongsTo(User, { foreignKey: 'approverId', as: 'approver', constraints: false })
ExpenseApprovalRequest.belongsTo(User, { foreignKey: 'decidedBy', as: 'decider', constraints: false })

export { DepartmentBudget, ExpenseApprovalRequest }

// Purchase order payments
PoPayment.belongsTo(Property, { foreignKey: 'locationId', as: 'location' })
PoPayment.belongsTo(InventoryPurchaseOrder, { foreignKey: 'poId', as: 'purchaseOrder', constraints: false })
InventoryPurchaseOrder.hasMany(PoPayment, { foreignKey: 'poId', as: 'payments', constraints: false })
PoPayment.belongsTo(PettyCash, { foreignKey: 'pettyCashId', as: 'pettyCashEntry', constraints: false })
PoPayment.belongsTo(User, { foreignKey: 'createdBy', as: 'createdByUser', constraints: false })
PoPayment.hasMany(PettyCashPoAllocation, { foreignKey: 'poPaymentId', as: 'allocations', constraints: false })
PettyCashPoAllocation.belongsTo(PoPayment, { foreignKey: 'poPaymentId', as: 'poPayment', constraints: false })
PettyCashPoAllocation.belongsTo(PettyCash, { foreignKey: 'pettyCashId', as: 'pettyCashEntry', constraints: false })
PettyCash.hasMany(PettyCashPoAllocation, { foreignKey: 'pettyCashId', as: 'poAllocations', constraints: false })
PettyCashPoAllocation.belongsTo(InventoryPurchaseOrder, { foreignKey: 'poId', as: 'purchaseOrder', constraints: false })
PettyCashPoAllocation.belongsTo(PettyCashCategory, { foreignKey: 'categoryId', as: 'category', constraints: false })
InventoryPurchaseOrder.hasMany(PettyCashPoAllocation, {
  foreignKey: 'poId',
  as: 'pettyCashAllocations',
  constraints: false,
})
export { PoPayment, PettyCashPoAllocation }

// Asset service payments
AssetServicePayment.belongsTo(Property, { foreignKey: 'locationId', as: 'location' })
AssetServicePayment.belongsTo(AssetServiceLog, { foreignKey: 'serviceLogId', as: 'serviceLog', constraints: false })
AssetServiceLog.hasMany(AssetServicePayment, { foreignKey: 'serviceLogId', as: 'payments', constraints: false })
AssetServicePayment.belongsTo(PettyCash, { foreignKey: 'pettyCashId', as: 'pettyCashEntry', constraints: false })
AssetServicePayment.belongsTo(User, { foreignKey: 'createdBy', as: 'createdByUser', constraints: false })
AssetServicePayment.hasMany(PettyCashServiceAllocation, {
  foreignKey: 'servicePaymentId',
  as: 'allocations',
  constraints: false,
})
PettyCashServiceAllocation.belongsTo(AssetServicePayment, {
  foreignKey: 'servicePaymentId',
  as: 'servicePayment',
  constraints: false,
})
PettyCashServiceAllocation.belongsTo(PettyCash, { foreignKey: 'pettyCashId', as: 'pettyCashEntry', constraints: false })
PettyCash.hasMany(PettyCashServiceAllocation, {
  foreignKey: 'pettyCashId',
  as: 'serviceAllocations',
  constraints: false,
})
PettyCashServiceAllocation.belongsTo(AssetServiceLog, {
  foreignKey: 'serviceLogId',
  as: 'serviceLog',
  constraints: false,
})
PettyCashServiceAllocation.belongsTo(PettyCashCategory, {
  foreignKey: 'categoryId',
  as: 'category',
  constraints: false,
})
export { AssetServicePayment, PettyCashServiceAllocation }

// Resident petty cash
ResidentPettyCash.belongsTo(Resident, { foreignKey: 'residentId', as: 'resident', constraints: false })
Resident.hasMany(ResidentPettyCash, { foreignKey: 'residentId', as: 'pettyCashEntries', constraints: false })
ResidentPettyCash.belongsTo(Property, { foreignKey: 'locationId', as: 'location' })
ResidentPettyCash.belongsTo(User, { foreignKey: 'createdBy', as: 'createdByUser', constraints: false })
ResidentPettyCash.belongsTo(User, { foreignKey: 'deletedBy', as: 'deletedByUser', constraints: false })
export { ResidentPettyCash }

// ── Vendor payments (Department Budget & Expense) ────────────────────────────
Property.hasMany(VendorPayment, { foreignKey: 'locationId', as: 'vendorPayments' })
VendorPayment.belongsTo(Property, { foreignKey: 'locationId', as: 'location' })
VendorPayment.belongsTo(PettyCashCategory, { foreignKey: 'categoryId', as: 'categoryMaster', constraints: false })
VendorPayment.belongsTo(InventoryVendor, { foreignKey: 'supplierId', as: 'supplier', constraints: false })
VendorPayment.belongsTo(InventoryPurchaseOrder, { foreignKey: 'poId', as: 'purchaseOrder', constraints: false })
VendorPayment.belongsTo(Resident, { foreignKey: 'residentId', as: 'resident', constraints: false })
VendorPayment.belongsTo(PettyCash, { foreignKey: 'pettyCashId', as: 'pettyCashEntry', constraints: false })
VendorPayment.belongsTo(PoPayment, { foreignKey: 'poPaymentId', as: 'poPayment', constraints: false })
VendorPayment.belongsTo(AssetVendor, { foreignKey: 'assetVendorId', as: 'assetVendor', constraints: false })
VendorPayment.belongsTo(AssetServiceLog, { foreignKey: 'serviceLogId', as: 'serviceLog', constraints: false })
VendorPayment.belongsTo(AssetServicePayment, {
  foreignKey: 'servicePaymentId',
  as: 'servicePayment',
  constraints: false,
})
VendorPayment.belongsTo(User, { foreignKey: 'createdBy', as: 'createdByUser', constraints: false })
VendorPayment.belongsTo(User, { foreignKey: 'deletedBy', as: 'deletedByUser', constraints: false })
VendorPayment.hasMany(VendorPaymentLineItem, { foreignKey: 'vendorPaymentId', as: 'lineItems' })
VendorPaymentLineItem.belongsTo(VendorPayment, { foreignKey: 'vendorPaymentId', as: 'vendorPayment' })
VendorPayment.hasMany(VendorPaymentDocument, { foreignKey: 'vendorPaymentId', as: 'documents' })
VendorPaymentDocument.belongsTo(VendorPayment, { foreignKey: 'vendorPaymentId', as: 'vendorPayment' })

export { VendorPayment, VendorPaymentLineItem, VendorPaymentDocument }

// Service billing and vendor settlement (Repair & Maintenance and Concierge tickets)
ServiceBillingRule.belongsTo(Property, { foreignKey: 'locationId', as: 'location' })
ServiceBillingRule.belongsTo(JobCategory, { foreignKey: 'jobCategoryId', as: 'jobCategory' })
ServiceBillingRule.belongsTo(PettyCashCategory, { foreignKey: 'pettyCashCategoryId', as: 'pettyCashCategory' })
Ticket.hasOne(TicketBilling, { foreignKey: 'ticketId', as: 'billing' })
TicketBilling.belongsTo(Ticket, { foreignKey: 'ticketId', as: 'ticket' })
Ticket.hasMany(TicketCharge, { foreignKey: 'ticketId', as: 'charges' })
TicketCharge.belongsTo(Ticket, { foreignKey: 'ticketId', as: 'ticket' })
Ticket.hasOne(TicketVendorSettlement, { foreignKey: 'ticketId', as: 'vendorSettlement' })
TicketVendorSettlement.belongsTo(Ticket, { foreignKey: 'ticketId', as: 'ticket' })
TicketVendorSettlement.belongsTo(User, { foreignKey: 'vendorUserId', as: 'vendorUser' })
TicketVendorSettlement.hasMany(TicketSettlementEntry, { foreignKey: 'settlementId', as: 'entries' })
TicketSettlementEntry.belongsTo(TicketVendorSettlement, { foreignKey: 'settlementId', as: 'settlement' })
User.hasMany(OutsourcedVendor, { foreignKey: 'userId', as: 'outsourcedRoles' })
OutsourcedVendor.belongsTo(User, { foreignKey: 'userId', as: 'user' })
OutsourcedVendor.belongsTo(Department, { foreignKey: 'departmentId', as: 'department' })

export {
  ServiceBillingRule,
  ServiceBillingAuditLog,
  TicketBilling,
  TicketCharge,
  TicketVendorSettlement,
  TicketSettlementEntry,
  ExpenseRecoveryEntry,
  OutsourcedVendor,
}

// ── Resident life record (MCCD) ────────────────────────────────────────────
ResidentLifeRecord.belongsTo(Resident, { foreignKey: 'residentId', as: 'resident' })
ResidentLifeRecord.belongsTo(ResidentFamilyMember, {
  foreignKey: 'familyMemberId',
  as: 'familyMember',
  constraints: false,
})
ResidentLifeRecord.belongsTo(User, { foreignKey: 'initiatedBy', as: 'initiator', constraints: false })
ResidentLifeRecord.belongsTo(User, { foreignKey: 'confirmedBy', as: 'confirmer', constraints: false })
ResidentLifeRecord.belongsTo(User, { foreignKey: 'rejectedBy', as: 'rejecter', constraints: false })
// Nothing new can be started for someone whose death is recorded.
for (const model of [
  PackageSubscription,
  FnbResidentPackage,
  CareTaskAssignment,
  ResidentMedication,
  ResidentInsulin,
  DoctorAppointment,
  AmenitySlotBooking,
  EventRegistration,
  FnbResidentOrder,
  ResidentServicePause,
  ResidentHospitalization,
  ResidentInOutLog,
]) {
  ;(model as unknown as typeof ResidentLifeRecord).addHook('beforeCreate', assertSubjectAlive)
}

export { ResidentLifeRecord }

// Their clinical records are read-only too, whichever app or route tries to add or change one.
for (const model of [
  ResidentVital,
  ResidentAllergy,
  ResidentFluidBalance,
  ResidentHandoffNote,
  ResidentIncident,
  ResidentLabReport,
  ResidentDocument,
  ResidentConditionLog,
  ResidentMedicationAdministration,
  ResidentCareTaskCompletion,
  ResidentCareTeam,
]) {
  ;(model as unknown as typeof ResidentLifeRecord).addHook('beforeCreate', assertSubjectAlive)
  ;(model as unknown as typeof ResidentLifeRecord).addHook('beforeUpdate', assertSubjectAlive)
}
for (const model of [ResidentMedication, ResidentInsulin, CareTaskAssignment]) {
  ;(model as unknown as typeof ResidentLifeRecord).addHook('beforeUpdate', assertSubjectAlive)
}

// ── Task Checklist ─────────────────────────────────────────────────────────
import { TaskChecklist } from './taskChecklist.model.js'
import { TaskChecklistItem } from './taskChecklistItem.model.js'
import { TaskChecklistAssignment } from './taskChecklistAssignment.model.js'
import { TaskOccurrence } from './taskOccurrence.model.js'
import { TaskOccurrenceItem } from './taskOccurrenceItem.model.js'
import { TaskOccurrenceLog } from './taskOccurrenceLog.model.js'
import { TaskChecklistDepartment } from './taskChecklistDepartment.model.js'
import { TaskOccurrenceDepartment } from './taskOccurrenceDepartment.model.js'

Property.hasMany(TaskChecklist, { foreignKey: 'locationId', as: 'taskChecklists' })
TaskChecklist.belongsTo(Property, { foreignKey: 'locationId', as: 'locId' })
TaskChecklist.belongsToMany(Department, {
  through: { model: TaskChecklistDepartment, unique: false },
  foreignKey: 'checklistId',
  otherKey: 'departmentId',
  as: 'departments',
})

TaskChecklist.hasMany(TaskChecklistItem, { foreignKey: 'checklistId', as: 'items' })
TaskChecklistItem.belongsTo(TaskChecklist, { foreignKey: 'checklistId', as: 'checklist' })

TaskChecklist.hasMany(TaskChecklistAssignment, { foreignKey: 'checklistId', as: 'assignments' })
TaskChecklistAssignment.belongsTo(TaskChecklist, { foreignKey: 'checklistId', as: 'checklist' })
TaskChecklistAssignment.belongsTo(Department, { foreignKey: 'departmentId', as: 'department', constraints: false })
TaskChecklistAssignment.belongsTo(User, { foreignKey: 'userId', as: 'user', constraints: false })
TaskChecklistAssignment.belongsTo(User, { foreignKey: 'managerUserId', as: 'manager', constraints: false })

TaskChecklist.hasMany(TaskOccurrence, { foreignKey: 'checklistId', as: 'occurrences' })
TaskOccurrence.belongsTo(TaskChecklist, { foreignKey: 'checklistId', as: 'checklist' })
TaskChecklistAssignment.hasMany(TaskOccurrence, { foreignKey: 'assignmentId', as: 'occurrences' })
TaskOccurrence.belongsTo(TaskChecklistAssignment, { foreignKey: 'assignmentId', as: 'assignment' })
TaskOccurrence.belongsTo(Property, { foreignKey: 'locationId', as: 'locId' })
TaskOccurrence.belongsToMany(Department, {
  through: { model: TaskOccurrenceDepartment, unique: false },
  foreignKey: 'occurrenceId',
  otherKey: 'departmentId',
  as: 'departments',
})
TaskOccurrence.belongsTo(User, { foreignKey: 'assigneeUserId', as: 'assignee', constraints: false })
TaskOccurrence.belongsTo(User, { foreignKey: 'handedOffToUserId', as: 'handedOffTo', constraints: false })
TaskOccurrence.belongsTo(User, { foreignKey: 'completedBy', as: 'completedByUser', constraints: false })

TaskOccurrence.hasMany(TaskOccurrenceItem, { foreignKey: 'occurrenceId', as: 'items' })
TaskOccurrenceItem.belongsTo(TaskOccurrence, { foreignKey: 'occurrenceId', as: 'occurrence' })
TaskOccurrenceItem.belongsTo(TaskChecklistItem, { foreignKey: 'checklistItemId', as: 'checklistItem' })
TaskOccurrenceItem.belongsTo(User, { foreignKey: 'completedBy', as: 'completedByUser', constraints: false })
TaskOccurrenceItem.belongsTo(User, { foreignKey: 'reviewedBy', as: 'reviewedByUser', constraints: false })
TaskChecklistItem.hasMany(TaskOccurrenceItem, { foreignKey: 'checklistItemId', as: 'occurrenceItems' })

TaskOccurrence.hasMany(TaskOccurrenceLog, { foreignKey: 'occurrenceId', as: 'logs' })
TaskOccurrenceLog.belongsTo(TaskOccurrence, { foreignKey: 'occurrenceId', as: 'occurrence' })
TaskOccurrenceLog.belongsTo(User, { foreignKey: 'performedByUserId', as: 'performedBy', constraints: false })

export {
  TaskChecklist,
  TaskChecklistItem,
  TaskChecklistAssignment,
  TaskOccurrence,
  TaskOccurrenceItem,
  TaskOccurrenceLog,
  TaskChecklistDepartment,
  TaskOccurrenceDepartment,
}
export type { TaskEvidencePhoto, TaskItemAttachments } from './taskOccurrenceItem.model.js'
