import { createLucideIcon, type IconNode } from 'lucide-react';

// A 24-unit grid keeps these interchangeable with other Lucide components.
// Tint only the broad surfaces so the shapes stay readable at sidebar sizes.
function surface(d: string): IconNode[number] {
  return ['path', { key: 'surface', d, fill: 'currentColor', fillOpacity: '0.2' }];
}

function line(d: string): IconNode[number] {
  return ['path', { key: 'line', d }];
}

function accent(d: string): IconNode[number] {
  return ['path', { key: 'accent', d, fill: 'currentColor', stroke: 'none' }];
}

export const CheckingIcon = createLucideIcon('AccountChecking', [
  surface('M2 8 11 3a2 2 0 0 1 2 0l9 5v1H2Z'),
  line('M5 12v5m7-5v5m7-5v5M2 21h20'),
]);

export const SavingsIcon = createLucideIcon('AccountSavings', [
  surface(
    'M4 12c0-4 3.4-7 8-7h1l4-2v4a7 7 0 0 1 2.5 3H22v5h-2.5L17 18v3h-3l-1-2H9l-1 2H5v-4a8 8 0 0 1-1-5Z'
  ),
  line('M4 12a2.5 2.5 0 0 1-2.5-2.5M9 8.5h3'),
  accent('M17 11a1.2 1.2 0 1 1-2.4 0 1.2 1.2 0 1 1 2.4 0'),
]);

export const CashIcon = createLucideIcon('AccountCash', [
  surface('M4 4h16q2 0 2 2v8q0 2-2 2H4q-2 0-2-2V6q0-2 2-2Z'),
  line('M5 20h14M6 10h.1m11.8 0h.1'),
  accent('M15 10a3 3 0 1 1-6 0 3 3 0 1 1 6 0'),
]);

export const CreditIcon = createLucideIcon('AccountCredit', [
  surface('M5 4h14q3 0 3 3v10q0 3-3 3H5q-3 0-3-3V7q0-3 3-3Z'),
  accent('M2 8h20v3H2z'),
  line('M6 15.5h4m6 0h2'),
]);

export const LoanIcon = createLucideIcon('AccountLoan', [
  surface('M4 21V5a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v16l-4-2-4 2-4-2Z'),
  line('m9 14 6-6'),
  accent(
    'M10 8a1.4 1.4 0 1 1-2.8 0A1.4 1.4 0 1 1 10 8m6.8 6a1.4 1.4 0 1 1-2.8 0 1.4 1.4 0 1 1 2.8 0'
  ),
]);

export const MortgageIcon = createLucideIcon('AccountMortgage', [
  surface('M4 10 12 3l8 7v9q0 2-2 2H6q-2 0-2-2Z'),
  line('m2 11.5 10-9 10 9'),
  accent('M14.5 12a2.5 2.5 0 1 0-4 2l-.7 3.5h4.4l-.7-3.5a2.5 2.5 0 0 0 1-2Z'),
]);

export const RealEstateIcon = createLucideIcon('AccountRealEstate', [
  surface('M3 21V6l11-3v18Z'),
  line('M14 9h5q2 0 2 2v10h-7M7.5 9h2m-2 4h2M8.5 21v-4'),
]);

export const OtherAssetIcon = createLucideIcon('AccountOtherAsset', [
  surface('M2 9 6 4h12l4 5-10 12Z'),
  line('M2 9h20M8 9l4 12 4-12-4-5Z'),
]);

export const InvestmentIcon = createLucideIcon('AccountInvestment', [
  line('m3 13 6-6 4 3 7-7m-5 0h5v5'),
  accent('M3 17h4v4H3zm7-3h4v7h-4zm7-3h4v10h-4z'),
]);

export const RetirementIcon = createLucideIcon('AccountRetirement', [
  surface('M6 15a6 6 0 0 1 12 0Z'),
  line('M2 15h20M5 19h14M12 3v2M4 6l1.5 1.5M20 6l-1.5 1.5'),
]);

export const CryptoAccountIcon = createLucideIcon('AccountCrypto', [
  surface('M12 2 21 7v10l-9 5-9-5V7Z'),
  line('m3 7 9 5 9-5m-9 5v10'),
  accent('M12 12 21 7v10l-9 5Z'),
]);
