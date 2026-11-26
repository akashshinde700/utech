'use strict';

import { describe, it, expect } from 'vitest';
const { gstinChecksumChar, gstinHealth, deriveFromGstin } = require('../../src/utils/gstin');

describe('GSTIN Mod-36 check digit', () => {
  it('reproduces the check digit of a real public GSTIN', () => {
    expect(gstinChecksumChar('24AAACC4175D1Z')).toBe('4');
  });

  it('accepts correct GSTINs and detects a single wrong digit', () => {
    const valid = gstinHealth('27AAPFU0939F1ZV');
    expect(valid).toMatchObject({
      shapeValid: true, checksumValid: true, valid: true,
      stateCode: '27', state: 'Maharashtra', pan: 'AAPFU0939F', expectedCheckDigit: 'V',
    });
    const typo = gstinHealth('27AAPFU0939F1Z5');
    expect(typo.shapeValid).toBe(true);
    expect(typo.checksumValid).toBe(false);
    expect(typo.valid).toBe(false);
  });

  it('normalises whitespace and lowercase without changing derivation', () => {
    const health = gstinHealth('  24aaacc4175d1z4  ');
    expect(health).toMatchObject({ gstin: '24AAACC4175D1Z4', checksumValid: true, pan: 'AAACC4175D' });
  });

  it('never throws on malformed input and reports a bad shape', () => {
    for (const bad of ['', null, 'ABC', '27AAPFU0939F1Z!']) {
      expect(() => gstinHealth(bad)).not.toThrow();
      expect(gstinHealth(bad).shapeValid).toBe(false);
    }
    expect(Object.keys(deriveFromGstin('nonsense'))).toEqual([]);
  });
});
