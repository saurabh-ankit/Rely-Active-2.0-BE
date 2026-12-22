import { DataTypes, Optional } from 'sequelize'
import sequelize from '../config/db/index.js'
import { BaseAttributes, BaseModel, baseModelColumns } from './base.model.js'

export enum VendorDocumentType {
  BILL = 'BILL',
  RECEIPT = 'RECEIPT',
  OTHER = 'OTHER',
}

export interface VendorPaymentDocumentAttributes extends BaseAttributes {
  vendorPaymentId: string
  documentType: VendorDocumentType
  documentName: string
  fileUrl: string | null
  mimeType: string | null
  fileSize: number | null
  uploadedBy: string | null
  isDeleted: boolean
}

export type VendorPaymentDocumentCreationAttributes = Optional<
  VendorPaymentDocumentAttributes,
  | 'id'
  | 'documentType'
  | 'fileUrl'
  | 'mimeType'
  | 'fileSize'
  | 'uploadedBy'
  | 'isDeleted'
  | 'createdBy'
  | 'updatedBy'
  | 'createdAt'
  | 'updatedAt'
>

/** A bill or receipt uploaded for a vendor payment. */
export class VendorPaymentDocument
  extends BaseModel<VendorPaymentDocumentAttributes, VendorPaymentDocumentCreationAttributes>
  implements VendorPaymentDocumentAttributes
{
  declare vendorPaymentId: string
  declare documentType: VendorDocumentType
  declare documentName: string
  declare fileUrl: string | null
  declare mimeType: string | null
  declare fileSize: number | null
  declare uploadedBy: string | null
  declare isDeleted: boolean
}

VendorPaymentDocument.init(
  {
    ...baseModelColumns,
    vendorPaymentId: { type: DataTypes.UUID, allowNull: false },
    documentType: {
      type: DataTypes.ENUM(...Object.values(VendorDocumentType)),
      allowNull: false,
      defaultValue: VendorDocumentType.BILL,
    },
    documentName: { type: DataTypes.STRING(255), allowNull: false },
    fileUrl: { type: DataTypes.STRING(500), allowNull: true },
    mimeType: { type: DataTypes.STRING(120), allowNull: true },
    fileSize: { type: DataTypes.INTEGER, allowNull: true },
    uploadedBy: { type: DataTypes.CHAR(36), allowNull: true },
    isDeleted: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
  },
  { sequelize, tableName: 'vendor_payment_documents', timestamps: true },
)

export default VendorPaymentDocument
