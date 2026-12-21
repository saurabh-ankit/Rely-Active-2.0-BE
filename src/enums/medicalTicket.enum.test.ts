import { describe, expect, it } from 'vitest'
import { MedicalEmergencyType, medicalTicketTitle } from './medicalTicket.enum.js'

describe('medicalTicketTitle', () => {
  it('uses the emergency type when one was sent', () => {
    expect(medicalTicketTitle({ emergencyType: MedicalEmergencyType.FALL, description: 'in the bathroom' })).toBe(
      'Fall or injury',
    )
  })

  it('without a type: the start of the message, else what was attached', () => {
    const other = MedicalEmergencyType.OTHER
    expect(medicalTicketTitle({ emergencyType: other, description: '  Feeling   dizzy ' })).toBe('Feeling dizzy')
    expect(medicalTicketTitle({ emergencyType: other, description: 'x'.repeat(80) })).toHaveLength(58)
    expect(medicalTicketTitle({ emergencyType: other, attachments: { audio: 'a.webm' } })).toBe(
      'Voice note: medical help needed',
    )
    expect(medicalTicketTitle({ emergencyType: other, attachments: { photos: ['p.jpg'] } })).toBe(
      'Photo: medical help needed',
    )
    expect(medicalTicketTitle({ emergencyType: other })).toBe('Medical help needed')
  })
})
