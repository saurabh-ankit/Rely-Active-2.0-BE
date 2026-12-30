import { DataTypes, Model, Optional } from 'sequelize'

export interface BaseAttributes {
  id: string
  createdBy?: string | null
  updatedBy?: string | null
  createdAt?: Date
  updatedAt?: Date
}

export type BaseCreationAttributes = Optional<
  BaseAttributes,
  'id' | 'createdBy' | 'updatedBy' | 'createdAt' | 'updatedAt'
>

export abstract class BaseModel<
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  TAttributes extends BaseAttributes = any,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  TCreationAttributes extends object = any,
> extends Model<TAttributes, TCreationAttributes> {
  declare id: string
  declare createdBy: string | null
  declare updatedBy: string | null
  declare readonly createdAt: Date
  declare readonly updatedAt: Date
}

export const baseModelColumns = {
  id: {
    type: DataTypes.UUID,
    defaultValue: DataTypes.UUIDV4,
    primaryKey: true,
  },
  createdBy: {
    type: DataTypes.UUID,
    allowNull: true,
  },
  updatedBy: {
    type: DataTypes.UUID,
    allowNull: true,
  },
}

/** What a new row must have; the rest is optional. */
export type Creation<A extends BaseAttributes, Required extends keyof A> = Pick<A, Required> & Partial<A>

// DECIMAL columns come back from MySQL as strings.
export const decimal = (field: string, allowNull: boolean, digits: number) => ({
  type: DataTypes.DECIMAL(digits, 2),
  allowNull,
  get(this: BaseModel) {
    const value = this.getDataValue(field)
    return value === null || value === undefined ? (allowNull ? null : 0) : Number(value)
  },
})
export const money = (field: string, digits = 12) => ({ ...decimal(field, false, digits), defaultValue: 0 })
export const optionalMoney = (field: string) => decimal(field, true, 12)

export const oneOf = <T extends string>(values: Record<string, T>, defaultValue: T) => ({
  type: DataTypes.ENUM(...Object.values(values)),
  allowNull: false,
  defaultValue,
})
