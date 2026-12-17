import { describe, expect, it } from 'vitest'

import {
  logShowsStaffAlert,
  otherPhonesAlreadyAlerted,
  otherPhonesInMessage,
  phonesInText,
  shouldAlertAdvisor,
} from './advisor-alert'

describe('phonesInText', () => {
  it('reads a shared contact number and ignores short codes', () => {
    expect(
      phonesInText('Sara Ayay Mendoza. Teléfono. 973347057'),
    ).toEqual(['973347057'])
    expect(phonesInText('tour 20 dic')).toEqual([])
  })

  it('keeps spaces inside a mobile number', () => {
    expect(phonesInText('mi número es 973 347 057')).toEqual(['973347057'])
  })
})

describe('otherPhonesInMessage', () => {
  it('drops the WhatsApp chat number and keeps the shared contact', () => {
    expect(
      otherPhonesInMessage(
        'Sara Ayay Mendoza. Teléfono. 973347057',
        '51973547057',
      ),
    ).toEqual(['973347057'])
  })

  it('is empty when the message only repeats the chat number', () => {
    expect(
      otherPhonesInMessage('llámame al 51973547057', '51973547057'),
    ).toEqual([])
  })
})

describe('shouldAlertAdvisor', () => {
  it('sends the handoff when this lead was not alerted yet', () => {
    expect(
      shouldAlertAdvisor({
        reason: 'handoff',
        recentlyAlerted: false,
        otherPhones: [],
        otherPhonesAlreadySent: false,
      }),
    ).toBe(true)
  })

  it('does not send a second handoff right after the first-message alert', () => {
    expect(
      shouldAlertAdvisor({
        reason: 'handoff',
        recentlyAlerted: true,
        otherPhones: [],
        otherPhonesAlreadySent: false,
      }),
    ).toBe(false)
  })

  it('forwards a new phone even when the handoff alert just went out', () => {
    expect(
      shouldAlertAdvisor({
        reason: 'customer_phone',
        recentlyAlerted: true,
        otherPhones: ['973347057'],
        otherPhonesAlreadySent: false,
      }),
    ).toBe(true)
  })

  it('does not forward a chat that only says thanks after handoff', () => {
    expect(
      shouldAlertAdvisor({
        reason: 'customer_phone',
        recentlyAlerted: false,
        otherPhones: [],
        otherPhonesAlreadySent: false,
      }),
    ).toBe(false)
  })

  it('does not send the same shared number twice', () => {
    expect(
      shouldAlertAdvisor({
        reason: 'customer_phone',
        recentlyAlerted: true,
        otherPhones: ['973347057'],
        otherPhonesAlreadySent: true,
      }),
    ).toBe(false)
  })
})

describe('alert log matching', () => {
  const sent = [
    {
      steps_executed: [
        {
          step_type: 'notify_staff',
          status: 'success',
          detail: 'notified assigned_agent phones:973347057',
        },
      ],
    },
  ]

  it('treats a notified step as an alert and ignores a skip', () => {
    expect(logShowsStaffAlert(sent[0]?.steps_executed)).toBe(true)
    expect(
      logShowsStaffAlert([
        { step_type: 'notify_staff', status: 'success', detail: 'skipped: no staff WhatsApp numbers' },
      ]),
    ).toBe(false)
  })

  it('sees a phone that was already included in a recent alert', () => {
    expect(otherPhonesAlreadyAlerted(sent, ['973347057'])).toBe(true)
    expect(otherPhonesAlreadyAlerted(sent, ['51987654321'])).toBe(false)
  })
})
