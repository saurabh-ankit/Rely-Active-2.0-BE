import { describe, expect, it } from 'vitest'
import { PettyCashPaymentMode } from '../models/pettyCash.model.js'
import { VendorPaymentMode } from '../models/vendorPayment.model.js'
import { isCashOrUpiMode, mapToPettyCashPaymentMode, normalizeVendorPaymentMode } from './vendorPayment.service.js'
import { sanitizeExcelCell } from './vendorPaymentExport.service.js'

describe('normalizeVendorPaymentMode', () => {
  it('maps bank transfer aliases to NET_BANKING', () => {
    for (const alias of ['neft', 'RTGS', 'imps', 'net banking', 'net-banking']) {
      expect(normalizeVendorPaymentMode(alias)).toBe(VendorPaymentMode.NET_BANKING)
    }
  })
  it('maps cheque, draft and card aliases', () => {
    expect(normalizeVendorPaymentMode('check')).toBe(VendorPaymentMode.CHEQUE)
    expect(normalizeVendorPaymentMode('demand draft')).toBe(VendorPaymentMode.DD)
    expect(normalizeVendorPaymentMode('debit_card')).toBe(VendorPaymentMode.CARD)
  })
  it('keeps known modes, falls back to OTHER, and passes empty through as null', () => {
    expect(normalizeVendorPaymentMode('upi')).toBe(VendorPaymentMode.UPI)
    expect(normalizeVendorPaymentMode('barter')).toBe(VendorPaymentMode.OTHER)
    expect(normalizeVendorPaymentMode('  ')).toBeNull()
    expect(normalizeVendorPaymentMode(undefined)).toBeNull()
  })
})

describe('petty cash mode mapping', () => {
  it('books cash and petty cash as CASH, online as NET_BANKING', () => {
    expect(mapToPettyCashPaymentMode('PETTY_CASH')).toBe(PettyCashPaymentMode.CASH)
    expect(mapToPettyCashPaymentMode('CASH')).toBe(PettyCashPaymentMode.CASH)
    expect(mapToPettyCashPaymentMode('ONLINE')).toBe(PettyCashPaymentMode.NET_BANKING)
    expect(mapToPettyCashPaymentMode('cheque')).toBe(PettyCashPaymentMode.CHEQUE)
    expect(mapToPettyCashPaymentMode(null)).toBe(PettyCashPaymentMode.OTHER)
  })
  it('treats only cash, UPI and petty cash as drawing on the balance', () => {
    expect(isCashOrUpiMode('cash')).toBe(true)
    expect(isCashOrUpiMode('UPI')).toBe(true)
    expect(isCashOrUpiMode('PETTY_CASH')).toBe(true)
    expect(isCashOrUpiMode('CHEQUE')).toBe(false)
    expect(isCashOrUpiMode(undefined)).toBe(false)
  })
})

describe('sanitizeExcelCell', () => {
  it('neutralises formula prefixes and leaves other values alone', () => {
    expect(sanitizeExcelCell('=SUM(A1)')).toBe("'=SUM(A1)")
    expect(sanitizeExcelCell('+91 98')).toBe("'+91 98")
    expect(sanitizeExcelCell('@cmd')).toBe("'@cmd")
    expect(sanitizeExcelCell('Plain')).toBe('Plain')
    expect(sanitizeExcelCell(12.5)).toBe(12.5)
    expect(sanitizeExcelCell(null)).toBe('')
  })
})
