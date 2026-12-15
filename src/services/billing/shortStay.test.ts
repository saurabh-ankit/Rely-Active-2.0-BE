import { describe, expect, it } from 'vitest'
import { ResidentStatus, ResidentType } from '../../enums/resident.enum.js'
import type { Resident } from '../../models/index.js'
import { resolveBillTo } from './context.js'
import { recurringAmount } from './recurringAmount.js'
import { shortStaySource } from './sources/recurring.sources.js'
import type { UnitBillingContext } from './types.js'

const resident = (fields: Partial<Resident>): Resident =>
  ({
    id: 'r1',
    firstName: 'Asha',
    lastName: 'Rao',
    residentType: ResidentType.SHORT_STAY,
    ownershipType: 'PRIMARY',
    isResiding: true,
    status: ResidentStatus.ACTIVE,
    moveInDate: '2026-12-15',
    moveOutDate: '2026-12-20',
    dailyRate: 1000,
    createdAt: new Date('2026-12-01T00:00:00Z'),
    updatedAt: new Date('2026-12-16T00:00:00Z'),
    ...fields,
  }) as unknown as Resident

const ctxOf = (residents: Resident[]) => ({ unitNumber: 'A-22', residents }) as unknown as UnitBillingContext

describe('shortStaySource', () => {
  it('charges the daily rate from move-in to the planned end date, end day included', async () => {
    const [item] = await shortStaySource.load(ctxOf([resident({})]))
    expect(item).toMatchObject({ dailyPrice: 1000, activeFrom: '2026-12-15', activeTo: '2026-12-20' })
    expect(recurringAmount(item!, item!.activeFrom!, item!.activeTo!)).toBe(6000)
  })

  it('has no line for a complimentary stay, or for other resident types', async () => {
    expect(await shortStaySource.load(ctxOf([resident({ dailyRate: null })]))).toEqual([])
    expect(await shortStaySource.load(ctxOf([resident({ dailyRate: 0 })]))).toEqual([])
    expect(await shortStaySource.load(ctxOf([resident({ residentType: ResidentType.RENTAL })]))).toEqual([])
  })

  it('stops on the day they were marked moved out when that is before the planned end', async () => {
    const left = resident({ status: ResidentStatus.MOVED_OUT, updatedAt: new Date('2026-12-17T05:00:00Z') })
    const [item] = await shortStaySource.load(ctxOf([left]))
    expect(item!.activeTo).toBe('2026-12-17')
  })

  it('keeps the planned end when moved out after it', async () => {
    const left = resident({ status: ResidentStatus.MOVED_OUT, updatedAt: new Date('2026-12-28T05:00:00Z') })
    const [item] = await shortStaySource.load(ctxOf([left]))
    expect(item!.activeTo).toBe('2026-12-20')
  })
})

describe('resolveBillTo for a short stay', () => {
  it('addresses the invoice to the residing short-stay resident', () => {
    const bill = resolveBillTo(ctxOf([resident({ phone: '9876543210', email: 'a@x.in' })]))
    expect(bill).toMatchObject({ residentId: 'r1', name: 'Asha Rao', unitNumber: 'A-22' })
  })
})
