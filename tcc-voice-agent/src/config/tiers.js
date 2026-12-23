// Reseller pricing tiers — the price list in the client offer. All amounts INR, ex-GST.
import { cfg } from './env.js';

export const TIERS = {
  reception: { key: 'reception', name: 'Reception', monthly: 6000,  includedMinutes: 500,  overagePerMin: 15, setup: 15000 },
  growth:    { key: 'growth',    name: 'Growth',    monthly: 16000, includedMinutes: 1500, overagePerMin: 12, setup: 30000 },
  scale:     { key: 'scale',     name: 'Scale',     monthly: 40000, includedMinutes: 4000, overagePerMin: 10, setup: 60000 },
};
export const GST_RATE = 0.18;
export const SAC_CODE = process.env.SAC_CODE || '998319'; // confirm classification with your CA before filing
export const TRIAL_MINUTES = Number(process.env.TRIAL_MINUTES || 100);
export const MIN_TERM_MONTHS = 3;
export const cogsPerMin = () => cfg.cogsPerMin;
export const tierFor = (key) => TIERS[String(key || '').toLowerCase()] || null;
