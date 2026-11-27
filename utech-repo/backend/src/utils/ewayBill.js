'use strict';

// E-way bill (EWB-01) derivation for dispatch challans.
//
// Rules implemented from the Fortax GST/e-way skill knowledge (grade-A scanned
// skill, github.com/amit-voais/fortax-skills) adapted to what this ERP holds:
//
//  - An e-way bill is required when the consignment value crosses the notified
//    limit (Rs 50,000 generally; states may set intra-state limits — the
//    threshold here is configurable via EWB_THRESHOLD).
//  - Part A is filled by the person causing the movement: supplier and
//    recipient GSTIN, dispatch/delivery state + pincode, document number and
//    date, value, HSN, reason for transportation.
//  - Part B (vehicle/transport document) is captured on the challan itself
//    (vehicleNo) and echoed here; Part A alone does not authorise movement.
//  - The actual EWB number is issued by the NIC portal after login — this ERP
//    derives eligibility and prepares the Part-A data; the 12-digit EWB number
//    from the portal is typed back into the challan's ewayBillNo field.
//
// Nothing here calls the government portal: no credentials exist and the
// portal requires the client's own login.

const env = require('../config/env');

const DEFAULT_THRESHOLD = 50000;

function ewbThreshold() {
  const n = Number(process.env.EWB_THRESHOLD || DEFAULT_THRESHOLD);
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_THRESHOLD;
}

function stateCodeOfGstin(gstin) {
  const m = String(gstin || '').trim().match(/^(\d{2})/);
  return m ? m[1] : '';
}

function is12DigitEwb(value) {
  return /^\d{12}$/.test(String(value || '').trim());
}

/**
 * Derive e-way bill eligibility and the Part-A payload for a challan.
 * @param {object} challan DispatchChallan with party + lines(item) + invoice included
 */
function deriveEwayBill(challan) {
  const threshold = ewbThreshold();
  const party = challan.party || {};
  const invoice = challan.invoice || null;
  const lines = challan.lines || [];
  const warnings = [];

  // Consignment value: the invoice total when the challan fulfils one (it is
  // the tax document of record), otherwise the challan lines' own value —
  // dispatch lines carry no GST, so that is the best the ERP holds.
  let consignmentValue = 0;
  let taxableValue = 0;
  if (invoice) {
    taxableValue = Number(invoice.subtotal) || 0;
    consignmentValue = Number(invoice.total) || taxableValue;
  } else {
    for (const l of lines) {
      taxableValue += Number(l.qty) * Number(l.rate || 0);
    }
    consignmentValue = taxableValue;
  }

  const intraState =
    stateCodeOfGstin(party.gstin) === String(env.COMPANY_STATE_CODE || '') ||
    (party.stateCode || '') === String(env.COMPANY_STATE_CODE || '');

  const hsnCodes = [...new Set(lines
    .map((l) => (l.hsnCode || (l.item && l.item.hsnCode) || '').trim())
    .filter(Boolean))];

  const partA = {
    userGstin: env.COMPANY_GSTIN || '',
    supplyType: 'O', // outward supply
    subSupplyType: 'SUPPLY',
    docType: invoice ? 'INV' : 'CHL',
    docNo: challan.number,
    docDate: challan.date,
    fromGstin: env.COMPANY_GSTIN || '',
    fromTrdName: 'U-Tech Automation Industries',
    fromStateCode: String(env.COMPANY_STATE_CODE || ''),
    fromPincode: '',
    toGstin: party.gstin || 'URP',
    toTrdName: party.name || '',
    toStateCode: stateCodeOfGstin(party.gstin) || party.stateCode || '',
    toPincode: party.pincode || '',
    totalValue: Math.round(consignmentValue * 100) / 100,
    taxableValue: Math.round(taxableValue * 100) / 100,
    hsnCodes,
    reason: 'SUPPLY',
  };

  // Part-B echo: the challan records the vehicle that will actually move the
  // goods. Until Part B is filled the bill has no validity (portal side).
  const partB = {
    vehicleNo: challan.vehicleNo || '',
    mode: challan.vehicleNo ? 'ROAD' : '',
  };

  if (!env.COMPANY_GSTIN) warnings.push('COMPANY_GSTIN is not configured — Part A cannot be completed.');
  if (!party.gstin) warnings.push('Consignee has no GSTIN — Part A will use URP (unregistered person).');
  if (!party.pincode) warnings.push('Consignee pincode is missing — fill it on the party before generating the e-way bill.');
  if (!challan.vehicleNo) warnings.push('Vehicle number is missing — Part B must be filled before the e-way bill becomes valid.');
  if (hsnCodes.length === 0) warnings.push('No HSN code on any dispatched line — the portal requires at least one.');

  const required = consignmentValue > threshold;
  if (!required) {
    warnings.push(`Consignment value is below the notified Rs ${threshold.toLocaleString('en-IN')} limit — an e-way bill is not mandatory.`);
  }

  return {
    required,
    threshold,
    intraState,
    consignmentValue,
    ewayBillNo: challan.ewayBillNo || '',
    ewayBillNoValid: challan.ewayBillNo ? is12DigitEwb(challan.ewayBillNo) : null,
    partA,
    partB,
    warnings,
  };
}

module.exports = { deriveEwayBill, ewbThreshold, is12DigitEwb, DEFAULT_THRESHOLD };
