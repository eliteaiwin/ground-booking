import { describe, expect, it } from 'vitest';
import { normalizePhoneInput, isValidNational, toE164, parseSavedPhone, formatNational, invalidPhoneMessage } from './phoneNumber';

describe('phone input (F7)', () => {
  it('strips a leading trunk 0', () => {
    expect(normalizePhoneInput('07701960020', 'IN')).toEqual({ iso: 'IN', national: '7701960020' });
  });
  it('strips a pasted +91, 0091 and 91', () => {
    expect(normalizePhoneInput('+91 98765 43210', 'IN').national).toBe('9876543210');
    expect(normalizePhoneInput('0091-98765-43210', 'IN').national).toBe('9876543210');
    expect(normalizePhoneInput('919876543210', 'IN').national).toBe('9876543210');
  });
  it('keeps an Indian number that itself starts with 91', () => {
    expect(normalizePhoneInput('9123456789', 'IN').national).toBe('9123456789');
  });
  it('rejects 9 digits and too long numbers', () => {
    expect(isValidNational('987654321', 'IN')).toBe(false);
    const long = normalizePhoneInput('444444447701960020', 'IN').national;
    expect(isValidNational(long, 'IN')).toBe(false);
    expect(long.length).toBeLessThanOrEqual(15);
  });
  it('drops letters', () => {
    expect(normalizePhoneInput('98abc765-43 210', 'IN').national).toBe('9876543210');
  });
  it('accepts UK and UAE numbers', () => {
    expect(normalizePhoneInput('07400 123456', 'GB').national).toBe('7400123456');
    expect(toE164('7400123456', 'GB')).toBe('+447400123456');
    expect(normalizePhoneInput('050 123 4567', 'AE').national).toBe('501234567');
    expect(toE164('501234567', 'AE')).toBe('+971501234567');
  });
  it('switches country for a pasted international number', () => {
    expect(normalizePhoneInput('+44 7400 123456', 'IN')).toEqual({ iso: 'GB', national: '7400123456' });
  });
  it('keeps the digits when the country is switched', () => {
    const { national } = normalizePhoneInput('7400123456', 'IN');
    expect(national).toBe('7400123456');
    expect(normalizePhoneInput(national, 'GB').national).toBe('7400123456');
    expect(isValidNational(national, 'GB')).toBe(true);
  });
  it('sends E.164 only for valid numbers', () => {
    expect(toE164('9876543210', 'IN')).toBe('+919876543210');
    expect(toE164('987654321', 'IN')).toBe('');
  });
  it('preselects the country of a saved number', () => {
    expect(parseSavedPhone('+447400123456')).toEqual({ iso: 'GB', national: '7400123456' });
    expect(parseSavedPhone('7400123456', '44')).toEqual({ iso: 'GB', national: '7400123456' });
    expect(parseSavedPhone('07701960020')).toEqual({ iso: 'IN', national: '7701960020' });
  });
  it('formats as you type and names the country in the error', () => {
    expect(formatNational('9876543210', 'IN')).toBe('98765 43210');
    expect(invalidPhoneMessage('AE')).toBe('Enter a valid mobile number for United Arab Emirates');
  });
});
